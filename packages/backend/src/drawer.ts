import { randomUUID } from "node:crypto";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import type { ServerResponse } from "node:http";
import path from "node:path";

import {
  type DrawerWork, type Expression, FRAMINGS, type Framing, isSha256, type StandingSource,
  type Trial, type TrialOrder, type TrialRequest, type TrialSubject,
} from "@penelope/contract";

import { HttpError } from "./http.ts";
import type { Wardrobe } from "./wardrobe.ts";
import { digest, expression, fields, OUTFIT_SAMPLE_POSE, outfitRef, poseDigest } from "./wardrobe-format.ts";
import { decodeWebp } from "./wardrobe-webp.ts";

const FINISHED_MS = 30 * 60 * 1000;
const DRAWER_MS = 2 * 60 * 1000;
type StoredTrial = { order: TrialOrder; view: Trial; expires?: number };

export class Drawer {
  private lastSeen = -Infinity;
  private rev = 0;
  private readonly listeners = new Set<() => void>();
  private trial: StoredTrial | undefined;
  private expiry: ReturnType<typeof setTimeout> | undefined;
  private readonly dir: string;
  private readonly wardrobe: Wardrobe;
  private readonly face: () => Expression | null;
  private readonly now: () => number;

  constructor(assetsDir: string, wardrobe: Wardrobe, face: () => Expression | null, now: () => number) {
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

  request(input: TrialRequest): Trial {
    if (!this.wardrobe.hasFigure()) throw new HttpError(409, "no-figure");
    const { worn, figure } = this.wardrobe.source();
    let subject: TrialSubject;
    let outfit_prompt: string;
    let face: Expression | null;
    const sketch = input.pose ?? OUTFIT_SAMPLE_POSE;
    if (input.pose) {
      if (!worn) throw new HttpError(409, "no-outfit");
      subject = { kind: "pose", outfit: outfitRef(worn) };
      outfit_prompt = worn.prompt;
      face = input.pose.faceless ? null : input.pose.moods?.[0] ?? this.face() ?? "neutral";
    } else {
      subject = { kind: "outfit" };
      outfit_prompt = input.outfit.prompt;
      face = "neutral";
    }
    if (!figure || this.now() - this.lastSeen >= DRAWER_MS) throw new HttpError(503, "drawer-unavailable");
    const id = randomUUID();
    const order: TrialOrder = { ...subject, id, sketch, outfit_prompt, source: { figure, outfit: digest(outfit_prompt), pose: poseDigest(sketch), face } };
    this.clear();
    const view = { ...subject, id, state: "queued" } as const;
    this.trial = { order, view };
    this.changed();
    return view;
  }

  view(id: string): Trial { return this.find(id).view; }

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
    const base = order.kind === "pose" ? { id, kind: "pose" as const, outfit: order.outfit } : { id, kind: "outfit" as const };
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
      if (!this.matches(order) || !sameSource(source, order.source) || full_only !== (order.sketch.full_only ?? false)) {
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
      if (status === "drawing" && !this.matches(order)) {
        trial.view = { ...base, state: "stale" };
        this.changed();
        throw new HttpError(409, "stale-source");
      }
      if (status === trial.view.state) return;
      trial.view = { ...base, state: status };
    } else throw new HttpError(400, "invalid-request");
    this.changed();
  }

  sample(id: string, input: TrialRequest): Buffer {
    const trial = this.trial;
    if (!trial || trial.order.id !== id || trial.view.state !== "done" || this.expired(trial) || !this.matches(trial.order)) {
      throw new HttpError(409, "stale-trial");
    }
    const { order } = trial;
    const matches = input.pose
      ? order.kind === "pose" && poseDigest(input.pose) === order.source.pose && input.pose.moods?.[0] === order.sketch.moods?.[0]
      : order.kind === "outfit" && input.outfit.prompt === order.outfit_prompt;
    if (!matches) throw new HttpError(409, "stale-trial");
    return readFileSync(path.join(this.dir, "sample.webp"));
  }

  adopted(id: string): void {
    if (this.trial?.order.id === id) {
      this.clear();
      this.changed();
    }
  }

  private find(id: string): StoredTrial {
    const trial = this.trial;
    if (!trial || trial.order.id !== id || this.expired(trial)) throw new HttpError(404, "not-found");
    return trial;
  }

  private expired(trial: StoredTrial): boolean { return trial.expires !== undefined && this.now() >= trial.expires; }

  private matches(order: TrialOrder): boolean {
    const { figure, worn } = this.wardrobe.source();
    return figure === order.source.figure && (order.kind === "outfit" ||
      (worn?.id === order.outfit.id && worn.prompt === order.outfit_prompt));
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
    [input.figure, input.outfit, input.pose].every(isSha256);
}

function sameSource(input: StandingSource, source: StandingSource): boolean {
  return input.figure === source.figure && input.outfit === source.outfit && input.pose === source.pose && input.face === source.face;
}
