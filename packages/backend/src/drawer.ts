import { randomUUID } from "node:crypto";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import type { ServerResponse } from "node:http";
import path from "node:path";

import { type DrawerWork, FRAMINGS, type Framing, type HouseExpression, type PoseSketch, type PoseTrial, type PoseTrialOrder, type StandingSource } from "@penelope/contract";

import { HttpError } from "./http.ts";
import type { Wardrobe } from "./wardrobe.ts";
import { expression, fields, poseDigest } from "./wardrobe-format.ts";
import { decodeWebp } from "./wardrobe-webp.ts";

const FINISHED_MS = 30 * 60 * 1000;
const DRAWER_MS = 2 * 60 * 1000;
type Trial = { order: PoseTrialOrder; view: PoseTrial; outfitId: string; expires?: number };

export class Drawer {
  private lastSeen = -Infinity;
  private rev = 0;
  private readonly listeners = new Set<() => void>();
  private trial: Trial | undefined;
  private expiry: ReturnType<typeof setTimeout> | undefined;
  private readonly dir: string;
  private readonly wardrobe: Wardrobe;
  private readonly face: () => HouseExpression | null;
  private readonly now: () => number;

  constructor(assetsDir: string, wardrobe: Wardrobe, face: () => HouseExpression | null, now: () => number) {
    this.wardrobe = wardrobe;
    this.face = face;
    this.now = now;
    this.dir = path.join(assetsDir, "trials");
    rmSync(this.dir, { force: true, recursive: true });
  }

  close(): void {
    clearTimeout(this.expiry);
    for (const finish of this.listeners) finish();
  }

  changed(): void {
    this.rev++;
    for (const finish of this.listeners) finish();
  }

  async work(after: number | undefined, wait: number, response?: ServerResponse): Promise<DrawerWork> {
    this.lastSeen = this.now();
    if (after === this.rev && wait > 0) await new Promise<void>((resolve) => {
      const finish = () => {
        clearTimeout(timer);
        response?.off("close", finish);
        this.listeners.delete(finish);
        resolve();
      };
      const timer = setTimeout(finish, wait * 1000);
      this.listeners.add(finish);
      response?.once("close", finish);
    });
    const pending = this.trial && (this.trial.view.state === "queued" || this.trial.view.state === "drawing") ? [this.trial.order] : [];
    return { rev: this.rev, avatar_revision: this.wardrobe.status().avatar_revision, mood_face: this.face(), trials: pending };
  }

  request(sketch: PoseSketch): PoseTrial {
    const outfit = this.wardrobe.status().outfit;
    if (!outfit) throw new HttpError(409, "no-outfit");
    const source = this.wardrobe.source();
    if (!source || this.now() - this.lastSeen >= DRAWER_MS) throw new HttpError(503, "drawer-unavailable");
    const id = randomUUID();
    const face = sketch.faceless ? null : sketch.moods?.[0] ?? this.face() ?? "neutral";
    const order = { id, sketch, outfit, source: { figure: source.figure, outfit: source.outfit, pose: poseDigest(sketch), face } };
    this.clear();
    const view = { id, outfit, state: "queued" } as const;
    this.trial = { order, view, outfitId: source.outfitId };
    this.changed();
    return view;
  }

  view(id: string): PoseTrial { return this.find(id).view; }

  image(id: string, frame: Framing): Buffer {
    const { view } = this.find(id);
    if (view.state !== "done" || (view.full_only && frame !== "full")) throw new HttpError(404, "not-found");
    return readFileSync(path.join(this.dir, `${frame}.webp`));
  }

  report(id: string, input: Record<string, unknown>): void {
    const trial = this.find(id);
    const status = input.state;
    if (status === trial.view.state && (status === "failed" || status === "unavailable" || status === "stale")) return;
    if (trial.view.state !== "queued" && trial.view.state !== "drawing" && trial.view.state !== "done") throw new HttpError(404, "not-found");
    const { order } = trial;
    const base = { id, outfit: order.outfit };
    if (status === "done") {
      const { seconds, full_only } = input;
      const source = fields(input.source);
      const images = fields(input.images);
      const sample = decodeWebp(input.sample, "sample");
      if (typeof seconds !== "number" || !Number.isFinite(seconds) || seconds < 0 || typeof full_only !== "boolean" || !images || !sample || !standingSource(source)) {
        throw new HttpError(400, "invalid-request");
      }
      const frames = full_only ? ["full"] as const : FRAMINGS;
      if (Object.keys(images).length !== frames.length) throw new HttpError(400, "invalid-request");
      const buffers = frames.map((frame) => {
        const image = decodeWebp(images[frame], "trial");
        if (!image) throw new HttpError(400, "invalid-request");
        return [frame, image] as const;
      });
      if (!this.matches(trial, this.wardrobe.source()) || !sameSource(source, order.source) || full_only !== (order.sketch.full_only ?? false)) {
        this.clearImages();
        trial.view = { ...base, state: "stale" };
        this.changed();
        throw new HttpError(409, "stale-source");
      }
      if (trial.view.state === "done") return;
      try {
        mkdirSync(this.dir, { mode: 0o700 });
        writeFileSync(path.join(this.dir, "sample.webp"), sample, { mode: 0o600 });
        for (const [frame, image] of buffers) writeFileSync(path.join(this.dir, `${frame}.webp`), image, { mode: 0o600 });
      } catch (error) {
        this.clearImages();
        throw error;
      }
      trial.view = { ...base, state: "done", seconds, full_only, face: order.source.face };
      trial.expires = this.now() + FINISHED_MS;
      this.expiry = setTimeout(() => { this.clear(); this.changed(); }, FINISHED_MS).unref();
    } else if (status === "drawing" || status === "failed" || status === "unavailable" || status === "stale") {
      if (trial.view.state === "done") return;
      if (status === "drawing" && !this.matches(trial, this.wardrobe.source())) {
        trial.view = { ...base, state: "stale" };
        this.changed();
        throw new HttpError(409, "stale-source");
      }
      if (status === trial.view.state) return;
      trial.view = { ...base, state: status };
    } else throw new HttpError(400, "invalid-request");
    this.changed();
  }

  sample(id: string, sketch: PoseSketch, source: ReturnType<Wardrobe["source"]>): Buffer {
    const trial = this.trial;
    if (!trial || trial.order.id !== id || trial.view.state !== "done" || this.expired(trial) || !this.matches(trial, source) ||
        poseDigest(sketch) !== trial.order.source.pose || sketch.moods?.[0] !== trial.order.sketch.moods?.[0]) {
      throw new HttpError(409, "stale-trial");
    }
    return readFileSync(path.join(this.dir, "sample.webp"));
  }

  adopted(id: string): void {
    if (this.trial?.order.id === id) {
      this.clear();
      this.changed();
    }
  }

  private find(id: string): Trial {
    const trial = this.trial;
    if (!trial || trial.order.id !== id || this.expired(trial)) throw new HttpError(404, "not-found");
    return trial;
  }

  private expired(trial: Trial): boolean { return trial.expires !== undefined && this.now() >= trial.expires; }

  private matches(trial: Trial, source: ReturnType<Wardrobe["source"]>): boolean {
    return source !== undefined && source.outfitId === trial.outfitId && source.figure === trial.order.source.figure && source.outfit === trial.order.source.outfit;
  }

  private clearImages(): void {
    clearTimeout(this.expiry);
    rmSync(this.dir, { force: true, recursive: true });
  }

  private clear(): void {
    this.clearImages();
    this.trial = undefined;
  }
}

function standingSource(input: Record<string, unknown> | undefined): input is StandingSource {
  return input !== undefined && (input.face === null || expression(input.face)) &&
    [input.figure, input.outfit, input.pose].every((value) => typeof value === "string" && /^[a-f0-9]{64}$/.test(value));
}

function sameSource(input: StandingSource, source: StandingSource): boolean {
  return input.figure === source.figure && input.outfit === source.outfit && input.pose === source.pose && input.face === source.face;
}
