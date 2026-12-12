import { mkdirSync, readdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import type { DatabaseSync } from "node:sqlite";

import { type Outfit, type OutfitAuthor, type Pose } from "@penelope/contract";

import { transaction } from "./db.ts";
import { recordOutfitChange } from "./outfit-changes.ts";
import { iso } from "./time.ts";
import { outfitRef, sha } from "./wardrobe-format.ts";

export type Stored<T> = { item: T; sample: string | null };
export type WardrobeState = { wearing: string | null; outfits: Stored<Outfit>[]; poses: Stored<Pose>[] };
export type WardrobeKind = "outfits" | "poses";
export type MigrationState = { wearing: string | null; moved_from: string | null; memory_cleared_at: string | null };

type OutfitRow = Pick<Outfit, "id" | "name" | "prompt"> & { added_by: OutfitAuthor["by"]; sender: string | null; sample: string | null };
type PoseRow = Pick<Pose, "id" | "name" | "prompt" | "shape"> & {
  added_by: Pose["by"]; sample: string | null; moods: string | null; faceless: number; full_only: number; named: number;
};

export class WardrobeStore {
  private readonly sampleDir: string;
  readonly db: DatabaseSync;
  private readonly now: () => number;
  private readonly log: (line: string) => void;

  constructor(db: DatabaseSync, assets: string, now: () => number, log: (line: string) => void) {
    this.db = db;
    this.now = now;
    this.log = log;
    this.sampleDir = join(assets, "wardrobe");
  }

  migration(): MigrationState | undefined {
    return this.db.prepare("SELECT wearing, moved_from, memory_cleared_at FROM wardrobe").get() as MigrationState | undefined;
  }

  state(): WardrobeState | undefined {
    const state = this.migration();
    if (!state) return;
    const outfits = (this.db.prepare("SELECT * FROM wardrobe_outfits ORDER BY position").all() as OutfitRow[]).map(
      ({ id, name, prompt, added_by: by, sender, sample }): Stored<Outfit> => ({
        item: by === "gift" ? { id, name, prompt, by, from: sender! } : { id, name, prompt, by }, sample,
      }),
    );
    const poses = (this.db.prepare("SELECT * FROM wardrobe_poses ORDER BY position").all() as PoseRow[]).map(
      ({ id, name, prompt, moods, faceless, full_only, named, shape, added_by: by, sample }): Stored<Pose> => ({
        item: { id, name, prompt, ...(faceless ? { faceless: true } : moods ? { moods: JSON.parse(moods) as NonNullable<Pose["moods"]> } : {}),
          named: Boolean(named), full_only: Boolean(full_only), shape, by }, sample,
      }),
    );
    return { wearing: state.wearing, outfits, poses };
  }

  import(state: WardrobeState, movedFrom: string | null): void {
    transaction(this.db, () => {
      const at = iso(this.now());
      for (const { item, sample } of state.outfits) this.insertOutfit(item, sample, at);
      for (const { item, sample } of state.poses) this.insertPose(item, sample, at);
      this.db.prepare("INSERT INTO wardrobe (singleton, wearing, created_at, moved_from) VALUES (1, ?, ?, ?)").run(state.wearing, at, movedFrom);
    });
  }

  cleared(): void {
    this.db.prepare("UPDATE wardrobe SET memory_cleared_at = ?").run(iso(this.now()));
  }

  insertOutfit(item: Outfit, sample: string | null = null, at = iso(this.now())): string {
    this.db.prepare(`INSERT INTO wardrobe_outfits (position, id, name, prompt, added_by, sender, sample, added_at)
      VALUES ((SELECT coalesce(max(position), 0) + 1 FROM wardrobe_outfits), ?, ?, ?, ?, ?, ?, ?)`)
      .run(item.id, item.name, item.prompt, item.by, item.from ?? null, sample, at);
    return at;
  }

  insertPose(item: Pose, sample: string | null, at = iso(this.now())): void {
    this.db.prepare(`INSERT INTO wardrobe_poses (position, id, name, prompt, moods, faceless, full_only, named, shape, added_by, sample, added_at)
      VALUES ((SELECT coalesce(max(position), 0) + 1 FROM wardrobe_poses), ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
      .run(item.id, item.name, item.prompt, item.moods ? JSON.stringify(item.moods) : null, +Boolean(item.faceless), +item.full_only, +item.named,
        item.shape, item.by, sample, at);
  }

  updateOutfit(item: Outfit, sample: string | null): void {
    this.db.prepare("UPDATE wardrobe_outfits SET name = ?, prompt = ?, sample = ? WHERE id = ?")
      .run(item.name, item.prompt, sample, item.id);
  }

  updatePose(item: Pose, sample: string | null): void {
    this.db.prepare(`UPDATE wardrobe_poses SET name = ?, prompt = ?, moods = ?, faceless = ?, full_only = ?, named = ?, shape = ?, sample = ? WHERE id = ?`)
      .run(item.name, item.prompt, item.moods ? JSON.stringify(item.moods) : null, +Boolean(item.faceless), +item.full_only, +item.named,
        item.shape, sample, item.id);
  }

  wear(item: Outfit): void {
    this.db.prepare("UPDATE wardrobe SET wearing = ?").run(item.id);
    recordOutfitChange(this.db, outfitRef(item), iso(this.now()));
  }

  remove(kind: WardrobeKind, id: string): void {
    this.db.prepare(`DELETE FROM wardrobe_${kind} WHERE id = ?`).run(id);
  }

  setSample(kind: WardrobeKind, id: string, hash: string): void {
    this.db.prepare(`UPDATE wardrobe_${kind} SET sample = ? WHERE id = ?`).run(hash, id);
  }

  putFile(bytes: Buffer): string {
    const hash = sha(bytes);
    mkdirSync(this.sampleDir, { recursive: true });
    const file = join(this.sampleDir, `${hash}.webp`);
    const part = `${file}.part`;
    try {
      writeFileSync(part, bytes);
      renameSync(part, file);
    } catch (error) {
      rmSync(part, { force: true });
      throw error;
    }
    return hash;
  }

  async sample(hash: string): Promise<Buffer | undefined> {
    try {
      const content = await readFile(join(this.sampleDir, `${hash}.webp`));
      if (sha(content) === hash) return content;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    }
  }

  forget(hash: string): void {
    if (this.db.prepare("SELECT 1 FROM wardrobe_outfits WHERE sample = ? UNION ALL SELECT 1 FROM wardrobe_poses WHERE sample = ? LIMIT 1").get(hash, hash)) return;
    try { rmSync(join(this.sampleDir, `${hash}.webp`), { force: true }); }
    catch { this.log("wardrobe: could not remove an unreferenced sample"); }
  }

  collect(): void {
    let files: string[];
    try { files = readdirSync(this.sampleDir); }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") this.log("wardrobe: could not list samples for cleanup");
      return;
    }
    for (const file of files) {
      const sample = /^([0-9a-f]{64})\.webp$/.exec(file)?.[1];
      if (sample) this.forget(sample);
      else if (file.endsWith(".part")) {
        try { rmSync(join(this.sampleDir, file), { force: true }); }
        catch { this.log("wardrobe: could not remove an incomplete sample"); }
      }
    }
  }
}
