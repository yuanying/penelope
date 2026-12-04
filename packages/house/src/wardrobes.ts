import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { DatabaseSync } from "node:sqlite";

import type { HouseOutfit, HouseOwnerStockCatalog, HousePhotoStatus, HouseWardrobeCatalog, HouseWardrobeView, OutfitRef } from "@penelope/contract";

import { InvalidInput } from "./input.ts";

export const WARDROBE_SCHEMA = `
  ALTER TABLE agent_status ADD COLUMN mood_face TEXT;
  ALTER TABLE agent_status ADD COLUMN outfit_id TEXT;
  ALTER TABLE agent_status ADD COLUMN outfit_name TEXT;
  ALTER TABLE agent_status ADD COLUMN outfit_changed_ms INTEGER;
  ALTER TABLE agent_status ADD COLUMN avatar_revision TEXT;
  CREATE TABLE agent_wardrobes (
    subject TEXT PRIMARY KEY REFERENCES agent_status(subject) ON DELETE CASCADE,
    outfit_id TEXT,
    outfit_sample TEXT,
    named_poses TEXT NOT NULL,
    avatar_revision TEXT NOT NULL,
    source TEXT NOT NULL,
    updated_ms INTEGER NOT NULL
  );
  CREATE TABLE wardrobe_samples (
    subject TEXT NOT NULL REFERENCES agent_status(subject) ON DELETE CASCADE,
    sha256 TEXT NOT NULL,
    size INTEGER NOT NULL,
    created_ms INTEGER NOT NULL,
    PRIMARY KEY (subject, sha256)
  );
  CREATE TABLE outfit_change_receipts (
    subject TEXT NOT NULL REFERENCES agent_status(subject) ON DELETE CASCADE,
    change_id TEXT NOT NULL,
    expires_ms INTEGER NOT NULL,
    PRIMARY KEY (subject, change_id)
  );
  CREATE INDEX outfit_receipts_by_expiry ON outfit_change_receipts (expires_ms);
  PRAGMA user_version = 13;
`;

export const CATALOG_SCHEMA = `
  CREATE TABLE wardrobe_catalogs (
    subject TEXT PRIMARY KEY NOT NULL REFERENCES agent_status(subject) ON DELETE CASCADE,
    avatar_revision TEXT NOT NULL,
    outfits TEXT NOT NULL,
    poses TEXT NOT NULL
  );
`;

function samples(view: HouseWardrobeView, catalog?: Pick<HouseWardrobeCatalog, "outfits">): string[] {
  return [...new Set([view.outfit_sample, ...view.named_poses.map(({ sample }) => sample),
    ...(catalog?.outfits ?? []).map(({ sample }) => sample)].filter((hash) => hash !== undefined))];
}

function sameIds(refs: OutfitRef[], sources: Record<string, unknown>): boolean {
  return refs.length === Object.keys(sources).length && refs.every(({ id }) => Object.hasOwn(sources, id));
}

type SampleRow = { subject: string; sha256: string };
const SAMPLE_FILE = /^[a-f0-9]{64}-[a-f0-9]{64}\.webp(?:\.tmp)?$/;

export class Wardrobes {
  private readonly dir: string;
  private readonly db: DatabaseSync;

  constructor(db: DatabaseSync, stockDir: string) {
    this.db = db;
    this.dir = join(stockDir, "samples");
  }

  replace(subject: string, status: HousePhotoStatus | undefined, now: number): string[] {
    const view = status?.wardrobe_view;
    if (!view) {
      this.db.prepare("DELETE FROM agent_wardrobes WHERE subject = ?").run(subject);
      return [];
    }
    this.db.prepare(`
      INSERT INTO agent_wardrobes (subject, outfit_id, outfit_sample, named_poses, avatar_revision, source, updated_ms)
      VALUES (?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT (subject) DO UPDATE SET outfit_id = excluded.outfit_id, outfit_sample = excluded.outfit_sample,
        named_poses = excluded.named_poses, avatar_revision = excluded.avatar_revision, source = excluded.source, updated_ms = excluded.updated_ms
      WHERE agent_wardrobes.avatar_revision != excluded.avatar_revision OR agent_wardrobes.outfit_id IS NOT excluded.outfit_id
        OR agent_wardrobes.outfit_sample IS NOT excluded.outfit_sample OR agent_wardrobes.named_poses != excluded.named_poses
        OR agent_wardrobes.source != excluded.source
    `).run(subject, status.outfit?.id ?? null, view.outfit_sample ?? null, JSON.stringify(view.named_poses),
      status.avatar_revision, JSON.stringify(view.source), now);
    const previousCatalog = this.db.prepare("SELECT outfits FROM wardrobe_catalogs WHERE subject = ?").get(subject);
    const keep = previousCatalog && { outfits: JSON.parse(previousCatalog.outfits as string) as HouseWardrobeCatalog["outfits"] };
    return this.pruneSamples(subject, samples(view, keep));
  }

  current(subject: string): HouseWardrobeView | undefined {
    const row = this.db.prepare(`
      SELECT w.outfit_sample, w.named_poses, w.source FROM agent_wardrobes w JOIN agent_status s USING (subject)
      WHERE w.subject = ? AND w.avatar_revision = s.avatar_revision AND w.outfit_id IS s.outfit_id
    `).get(subject) as { outfit_sample: string | null; named_poses: string; source: string } | undefined;
    if (!row) return;
    return { named_poses: JSON.parse(row.named_poses) as HouseWardrobeView["named_poses"],
      source: JSON.parse(row.source) as HouseWardrobeView["source"], ...(row.outfit_sample === null ? {} : { outfit_sample: row.outfit_sample }) };
  }

  hasSample(subject: string, hash: string): boolean {
    return this.db.prepare("SELECT 1 FROM wardrobe_samples WHERE subject = ? AND sha256 = ?").get(subject, hash) !== undefined;
  }

  catalog(subject: string): HouseWardrobeCatalog | undefined {
    const row = this.db.prepare(`
      SELECT c.avatar_revision, c.outfits, c.poses FROM wardrobe_catalogs c JOIN agent_wardrobes w USING (subject, avatar_revision)
      WHERE c.subject = ?
    `).get(subject) as { avatar_revision: string; outfits: string; poses: string } | undefined;
    return row && { avatar_revision: row.avatar_revision, outfits: JSON.parse(row.outfits) as HouseWardrobeCatalog["outfits"],
      poses: JSON.parse(row.poses) as HouseWardrobeCatalog["poses"] };
  }

  putCatalog(subject: string, catalog: HouseWardrobeCatalog, view: HouseWardrobeView, outfit: OutfitRef | null): string[] {
    const current = outfit && catalog.outfits.find(({ id }) => id === outfit.id);
    if (!sameIds(catalog.outfits, view.source.outfits) || !sameIds(catalog.poses, view.source.poses) ||
        (outfit && (current?.name !== outfit.name || current?.sample !== view.outfit_sample)) ||
        view.named_poses.some(({ id, name }) => catalog.poses.find((pose) => pose.id === id)?.name !== name)) {
      throw new InvalidInput("catalog disagrees with photo status");
    }
    this.db.prepare(`
      INSERT INTO wardrobe_catalogs (subject, avatar_revision, outfits, poses) VALUES (?, ?, ?, ?)
      ON CONFLICT (subject) DO UPDATE SET avatar_revision = excluded.avatar_revision, outfits = excluded.outfits, poses = excluded.poses
    `).run(subject, catalog.avatar_revision, JSON.stringify(catalog.outfits), JSON.stringify(catalog.poses));
    return this.pruneSamples(subject, samples(view, catalog));
  }

  ownerCatalog(subject: string, view: HouseWardrobeView | undefined): HouseOwnerStockCatalog | null {
    const catalog = view && this.catalog(subject);
    if (!view || !catalog || !sameIds(catalog.outfits, view.source.outfits) || !sameIds(catalog.poses, view.source.poses)) return null;
    const stored = new Set(this.hashes(subject));
    const sampleField = (sample: string | undefined) => sample && stored.has(sample) && existsSync(this.file(subject, sample)) ? { sample } : {};
    return {
      avatar_revision: catalog.avatar_revision,
      outfits: catalog.outfits.map(({ id, name, sample }) => ({ id, name, ...sampleField(sample) })),
      poses: catalog.poses.map(({ id, name }) => {
        const { named, full_only, faceless, moods } = view.source.poses[id]!;
        return { id, name, named, full_only, ...(faceless ? { faceless } : moods ? { moods } : {}),
          ...sampleField(view.named_poses.find((pose) => pose.id === id)?.sample) };
      }),
    };
  }

  outfit(subject: string): HouseOutfit | undefined {
    const row = this.db.prepare(`
      SELECT s.outfit_id, s.outfit_name, s.outfit_changed_ms, sample.sha256
      FROM agent_status s LEFT JOIN agent_wardrobes w ON w.subject = s.subject AND w.outfit_id = s.outfit_id
      LEFT JOIN wardrobe_samples sample ON sample.subject = w.subject AND sample.sha256 = w.outfit_sample
      WHERE s.subject = ? AND s.outfit_id IS NOT NULL
    `).get(subject) as { outfit_id: string; outfit_name: string; outfit_changed_ms: number; sha256: string | null } | undefined;
    if (!row) return;
    return { id: row.outfit_id, name: row.outfit_name, changed_at: new Date(row.outfit_changed_ms).toISOString(), ...(row.sha256 === null ? {} : { sample: row.sha256 }) };
  }

  missing(subject: string, view: HouseWardrobeView, catalog: HouseWardrobeCatalog | undefined): string[] {
    const stored = new Set(this.hashes(subject));
    return samples(view, catalog).filter((hash) => !stored.has(hash));
  }

  references(subject: string): string[] {
    const view = this.current(subject);
    return view ? samples(view, this.catalog(subject)) : [];
  }

  put(subject: string, hash: string, bytes: Buffer, now: number): void {
    const file = this.file(subject, hash);
    if (this.hashes(subject).includes(hash) && existsSync(file)) return;
    mkdirSync(this.dir, { recursive: true, mode: 0o700 });
    const temporary = `${file}.tmp`;
    writeFileSync(temporary, bytes, { mode: 0o600 });
    renameSync(temporary, file);
    this.db.prepare(`
      INSERT INTO wardrobe_samples (subject, sha256, size, created_ms) VALUES (?, ?, ?, ?) ON CONFLICT DO NOTHING
    `).run(subject, hash, bytes.byteLength, now);
  }

  bytes(subject: string, hash: string): Buffer | undefined {
    if (!this.hashes(subject).includes(hash)) return;
    try {
      return readFileSync(this.file(subject, hash));
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    }
  }

  removeFiles(subject: string, hashes: string[]): void {
    for (const hash of hashes) rmSync(this.file(subject, hash), { force: true });
  }

  reconcile(owned: ReadonlySet<string>): void {
    for (const table of ["agent_wardrobes", "wardrobe_catalogs"]) {
      const remove = this.db.prepare(`DELETE FROM ${table} WHERE subject = ?`);
      for (const { subject } of this.db.prepare(`SELECT subject FROM ${table}`).all() as { subject: string }[]) {
        if (!owned.has(subject)) remove.run(subject);
      }
    }
    const rows = this.db.prepare("SELECT subject, sha256 FROM wardrobe_samples").all() as SampleRow[];
    const remove = this.db.prepare("DELETE FROM wardrobe_samples WHERE subject = ? AND sha256 = ?");
    const kept = new Set<string>();
    for (const { subject, sha256 } of rows) {
      const file = this.file(subject, sha256);
      if (owned.has(subject) && existsSync(file)) kept.add(file);
      else remove.run(subject, sha256);
    }
    if (!existsSync(this.dir)) return;
    for (const entry of readdirSync(this.dir, { withFileTypes: true })) {
      const file = join(this.dir, entry.name);
      if (entry.isFile() && SAMPLE_FILE.test(entry.name) && !kept.has(file)) rmSync(file);
    }
  }

  private pruneSamples(subject: string, references: string[]): string[] {
    const keep = new Set(references);
    const removed = this.hashes(subject).filter((hash) => !keep.has(hash));
    const remove = this.db.prepare("DELETE FROM wardrobe_samples WHERE subject = ? AND sha256 = ?");
    for (const hash of removed) remove.run(subject, hash);
    return removed;
  }

  private hashes(subject: string): string[] {
    return (this.db.prepare("SELECT sha256 FROM wardrobe_samples WHERE subject = ?").all(subject) as Pick<SampleRow, "sha256">[])
      .map(({ sha256 }) => sha256);
  }

  private file(subject: string, hash: string): string {
    return join(this.dir, `${createHash("sha256").update(subject).digest("hex")}-${hash}.webp`);
  }
}
