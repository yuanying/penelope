import { createHash, randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { DatabaseSync } from "node:sqlite";

import type {
  Framing, HouseCameraStand, HouseDrawing, HouseExpression, HouseOutfit, HouseStandingImage, HouseStandingPicture,
  HouseStock, HouseStockLabel, HouseStockPicture, HouseStockProgress, HouseStockSlot, HouseStockTarget, HouseWardrobeView, PoseMoods, StandingSource,
} from "@penelope/contract";

import type { HouseConfig } from "./config.ts";
import { InvalidInput, type StockUpload } from "./input.ts";

export const STOCK_SCHEMA = `
  CREATE TABLE standing_pictures (
    id TEXT PRIMARY KEY NOT NULL,
    subject TEXT NOT NULL,
    outfit_id TEXT NOT NULL,
    face TEXT,
    pose_id TEXT NOT NULL,
    pose_name TEXT NOT NULL,
    slot TEXT NOT NULL,
    full_only INTEGER NOT NULL,
    source TEXT NOT NULL,
    upload_hash TEXT NOT NULL,
    size INTEGER NOT NULL,
    created_ms INTEGER NOT NULL,
    used_ms INTEGER
  );
  CREATE INDEX standing_pictures_by_subject ON standing_pictures (subject);
  CREATE TABLE standing_retired (
    id TEXT PRIMARY KEY NOT NULL,
    subject TEXT NOT NULL,
    expires_ms INTEGER NOT NULL
  );
  CREATE INDEX standing_retired_by_expiry ON standing_retired (expires_ms);
  CREATE TABLE standing_images (
    id TEXT PRIMARY KEY NOT NULL,
    picture_id TEXT NOT NULL REFERENCES standing_pictures(id) ON DELETE CASCADE,
    framing TEXT NOT NULL,
    width INTEGER NOT NULL,
    height INTEGER NOT NULL,
    size INTEGER NOT NULL,
    UNIQUE (picture_id, framing)
  );
  CREATE TABLE standing_discards (
    subject TEXT NOT NULL,
    pose_id TEXT NOT NULL,
    framing TEXT NOT NULL,
    face TEXT NOT NULL,
    count INTEGER NOT NULL,
    PRIMARY KEY (subject, pose_id, framing, face)
  );
  CREATE TABLE stock_state (
    subject TEXT PRIMARY KEY NOT NULL,
    rev INTEGER NOT NULL DEFAULT 0,
    retries INTEGER NOT NULL DEFAULT 0,
    stock_full INTEGER
  );
  CREATE TABLE stock_restore (min_issued_ms INTEGER NOT NULL);
  INSERT INTO stock_restore VALUES (0);
  PRAGMA user_version = 14;
`;

const ID_TTL_MS = 86_400_000;
const ID_FUTURE_MS = 60_000;
const PROGRESS_TTL_MS = 60_000;
const IMAGE_FILE = /^[0-9a-f-]{36}\.webp(?:\.tmp)?$/;

type PictureRow = {
  id: string; subject: string; outfit_id: string; face: HouseExpression | null; pose_id: string; pose_name: string;
  slot: HouseStockSlot; full_only: 0 | 1; source: string; upload_hash: string; size: number; created_ms: number; used_ms: number | null;
};
type State = { rev: number; retries: number; stock_full: number | null };
export type CameraDemand = Map<string, Set<string>>;

export class StockError extends Error {
  readonly status: 404 | 409 | 410 | 507;

  constructor(status: StockError["status"], code: string) {
    super(code);
    this.status = status;
  }
}

function issuedAt(id: string): number {
  return Number.parseInt(id.slice(0, 8) + id.slice(9, 13), 16);
}

function fitsMood(pose: PoseMoods, face: HouseExpression | null): boolean {
  return pose.faceless ? face === null : face !== null && (!pose.moods || pose.moods.includes(face));
}

function matchesSource(view: HouseWardrobeView, picture: HouseStockLabel & { full_only: boolean }): boolean {
  const { source, slot, outfit_id, face } = picture;
  const pose = view.source.poses[picture.pose.id];
  return pose !== undefined && source.figure === view.source.figure && source.outfit === view.source.outfits[outfit_id] &&
    source.pose === pose.digest && source.face === face && pose.named === (slot === "named") &&
    pose.full_only === picture.full_only && fitsMood(pose, face);
}

function pictureOf(row: PictureRow): HouseStockPicture {
  return {
    id: row.id, outfit_id: row.outfit_id, pose: { id: row.pose_id, name: row.pose_name }, face: row.face,
    slot: row.slot, source: JSON.parse(row.source) as StandingSource, full_only: row.full_only === 1, used: row.used_ms !== null,
    created_at: new Date(row.created_ms).toISOString(), size: row.size,
  };
}

function exactReplacement(old: PictureRow, next: StockUpload): boolean {
  return old.used_ms !== null && old.outfit_id === next.outfit_id && old.face === next.face && old.slot === next.slot &&
    Boolean(old.full_only) === next.full_only && (next.slot === "pool" || old.pose_id === next.pose.id);
}

function poolReplacement(old: PictureRow, next: StockUpload, mood: HouseExpression): boolean {
  return old.used_ms !== null && old.slot === "pool" && next.slot === "pool" && old.outfit_id === next.outfit_id &&
    (old.face === next.face || (old.face === null && next.face === mood) || (next.face === null && old.face === mood));
}

export class Stock {
  private readonly dir: string;
  private readonly maxSize: number;
  private readonly progress = new Map<string, { report: HouseStockProgress; until: number }>();
  private demand: CameraDemand = new Map();
  private readonly waiters = new Map<string, Set<() => void>>();

  private readonly db: DatabaseSync;
  private readonly transaction: <T>(run: () => T) => T;

  constructor(db: DatabaseSync, config: HouseConfig["stock"], transaction: <T>(run: () => T) => T) {
    this.db = db;
    this.transaction = transaction;
    this.dir = join(config.dir, "pictures");
    this.maxSize = config.maxBytesPerAgent;
  }

  view(subject: string): HouseStock {
    const { rev, retries } = this.state(subject);
    const pictures = this.pictures(subject).map(pictureOf);
    const waiting = this.demand.get(subject);
    return { rev, retries, pictures, camera: { open: waiting !== undefined, waiting_poses: [...(waiting ?? [])].sort() },
      size: pictures.reduce((sum, picture) => sum + picture.size, 0), max_size: this.maxSize };
  }

  wait(subject: string, after: number, waitMs: number, signal: AbortSignal): Promise<void> | undefined {
    if (waitMs === 0 || signal.aborted || this.state(subject).rev > after) return;
    return new Promise<void>((resolve) => {
      const listeners = this.waiters.get(subject) ?? new Set();
      this.waiters.set(subject, listeners);
      const done = () => {
        clearTimeout(timer);
        signal.removeEventListener("abort", done);
        listeners.delete(changed);
        if (listeners.size === 0) this.waiters.delete(subject);
        resolve();
      };
      const changed = () => { if (this.state(subject).rev > after) done(); };
      const timer = setTimeout(done, waitMs).unref();
      listeners.add(changed);
      signal.addEventListener("abort", done, { once: true });
    });
  }

  bump(subject: string): void {
    this.db.prepare(`INSERT INTO stock_state (subject, rev) VALUES (?, 1)
      ON CONFLICT (subject) DO UPDATE SET rev = rev + 1`).run(subject);
    if (this.waiters.has(subject)) queueMicrotask(() => {
      for (const changed of this.waiters.get(subject) ?? []) changed();
    });
  }

  setDemand(demand: CameraDemand): void {
    for (const subject of new Set([...this.demand.keys(), ...demand.keys()])) {
      const old = this.demand.get(subject);
      const next = demand.get(subject);
      if (!old || !next || old.size !== next.size || [...old].some((pose) => !next.has(pose))) this.bump(subject);
    }
    this.demand = demand;
  }

  setProgress(subject: string, report: HouseStockProgress, now: number): void {
    this.progress.set(subject, { report, until: now + PROGRESS_TTL_MS });
  }

  expire(now: number): void {
    for (const [subject, { until }] of this.progress) if (until <= now) this.progress.delete(subject);
    this.db.prepare("DELETE FROM standing_retired WHERE expires_ms <= ?").run(now);
  }

  upload(subject: string, id: string, upload: StockUpload, now: number,
    current: { view: HouseWardrobeView | undefined; outfit: string | undefined; fresh: boolean; face: HouseExpression }): 200 | 201 {
    const { images, replaces, ...label } = upload;
    const frames = Object.entries(images);
    const size = frames.reduce((sum, [, { bytes }]) => sum + bytes.length, 0);
    const hash = createHash("sha256").update(JSON.stringify([label, replaces]));
    for (const [framing, { bytes }] of frames) hash.update(framing).update(createHash("sha256").update(bytes).digest());
    const receipt = hash.digest("hex");
    const existing = this.picture(id);
    if (existing) {
      if (existing.subject !== subject) throw new StockError(404, "picture not found");
      if (existing.upload_hash !== receipt) throw new StockError(409, "picture-id-conflict");
      return 200;
    }
    const retired = this.db.prepare("SELECT subject FROM standing_retired WHERE id = ? AND expires_ms > ?").get(id, now);
    if (retired) {
      if (retired.subject !== subject) throw new StockError(404, "picture not found");
      throw new StockError(410, "picture-retired");
    }
    const issued = issuedAt(id);
    const minIssued = this.db.prepare("SELECT MAX(min_issued_ms) AS min FROM stock_restore").get()?.min as number | null;
    if (now - issued >= ID_TTL_MS || issued - now > ID_FUTURE_MS || (minIssued !== null && issued <= minIssued)) {
      throw new StockError(410, "picture-expired");
    }
    if (!current.view || !matchesSource(current.view, label)) throw new StockError(409, "stale-source");
    if (!current.fresh || current.outfit !== label.outfit_id) throw new StockError(409, "stale-outfit");

    const pictures = this.pictures(subject);
    const retiredById = new Map(pictures.filter((row) => poolReplacement(row, upload, current.face)).map((row) => [row.id, row]));
    if (replaces) {
      const old = this.picture(replaces);
      const owner = old?.subject ?? this.db.prepare("SELECT subject FROM standing_retired WHERE id = ? AND expires_ms > ?").get(replaces, now)?.subject;
      if (owner !== undefined && owner !== subject) throw new StockError(404, "picture not found");
      if (old) {
        if (!exactReplacement(old, upload)) throw new StockError(409, "invalid-replacement");
        retiredById.set(old.id, old);
      }
    }
    const remaining = pictures.reduce((sum, row) => sum + (retiredById.has(row.id) ? 0 : row.size), 0);
    if (remaining + size > this.maxSize) {
      this.db.prepare(`INSERT INTO stock_state (subject, stock_full) VALUES (?, ?)
        ON CONFLICT (subject) DO UPDATE SET stock_full = excluded.stock_full`).run(subject, this.maxSize);
      throw new StockError(507, "stock-full");
    }
    const files = frames.map(([framing, image]) => ({ ...image, framing, id: randomUUID() }));
    mkdirSync(this.dir, { recursive: true });
    let removed: string[];
    try {
      for (const image of files) {
        const path = this.path(image.id);
        writeFileSync(`${path}.tmp`, image.bytes, { mode: 0o600 });
        renameSync(`${path}.tmp`, path);
      }
      removed = this.transaction(() => {
        const removed = this.retire([...retiredById.values()], now);
        this.db.prepare(`INSERT INTO standing_pictures
          (id, subject, outfit_id, face, pose_id, pose_name, slot, full_only, source, upload_hash, size, created_ms)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(id, subject, label.outfit_id, label.face,
          label.pose.id, label.pose.name, label.slot, Number(label.full_only), JSON.stringify(label.source), receipt, size, now);
        const insert = this.db.prepare("INSERT INTO standing_images (id, picture_id, framing, width, height, size) VALUES (?, ?, ?, ?, ?, ?)");
        for (const image of files) insert.run(image.id, id, image.framing, image.width, image.height, image.bytes.length);
        this.clearFull(subject);
        this.bump(subject);
        return removed;
      });
    } catch (error) {
      this.removeFiles(files.map(({ id }) => id));
      for (const image of files) rmSync(`${this.path(image.id)}.tmp`, { force: true });
      throw error;
    }
    this.removeFiles(removed);
    return 201;
  }

  sync(subject: string, view: HouseWardrobeView | null | undefined, outfit: string | null | undefined, changed: boolean, now: number): string[] {
    const obsolete = view || outfit !== undefined ? this.pictures(subject).filter((row) =>
      (outfit !== undefined && row.used_ms !== null && row.outfit_id !== outfit) || (view && !matchesSource(view, pictureOf(row)))) : [];
    const removed = this.retire(obsolete, now);
    if (obsolete.length) this.clearFull(subject);
    if (changed || obsolete.length) this.bump(subject);
    return removed;
  }

  use(refs: { subject: string; id: string; currentOutfit: string | null | undefined }[], now: number): void {
    const removed = this.transaction(() => {
      const removed: string[] = [];
      const changed = new Set<string>();
      const mark = this.db.prepare("UPDATE standing_pictures SET used_ms = ? WHERE id = ?");
      for (const { subject, id, currentOutfit } of refs) {
        const row = this.picture(id);
        if (!row || row.subject !== subject || row.used_ms !== null) continue;
        if (currentOutfit !== undefined && currentOutfit !== row.outfit_id) {
          removed.push(...this.retire([row], now));
          this.clearFull(subject);
        } else mark.run(now, id);
        changed.add(subject);
      }
      for (const subject of changed) this.bump(subject);
      return removed;
    });
    this.removeFiles(removed);
  }

  delete(id: string, owns: (subject: string) => boolean, now: number, framing?: Framing): void {
    const row = this.picture(id);
    if (!row || !owns(row.subject)) return;
    if (row.full_only && framing !== undefined && framing !== "full") throw new InvalidInput("picture does not have that framing");
    const removed = this.transaction(() => {
      if (framing) this.db.prepare(`INSERT INTO standing_discards (subject, pose_id, framing, face, count) VALUES (?, ?, ?, ?, 1)
        ON CONFLICT (subject, pose_id, framing, face) DO UPDATE SET count = count + 1`).run(row.subject, row.pose_id, framing, row.face ?? "");
      const removed = this.retire([row], now);
      this.clearFull(row.subject);
      this.bump(row.subject);
      return removed;
    });
    this.removeFiles(removed);
  }

  retry(subject: string): void {
    this.db.prepare(`INSERT INTO stock_state (subject, rev, retries) VALUES (?, 1, 1)
      ON CONFLICT (subject) DO UPDATE SET retries = retries + 1, rev = rev + 1`).run(subject);
    for (const changed of this.waiters.get(subject) ?? []) changed();
  }

  stand(subject: string, outfit: HouseOutfit, face: HouseExpression, view: HouseWardrobeView | undefined,
    hasSample: (hash: string) => boolean, now: number): HouseCameraStand {
    const eligible = view ? this.pictures(subject).filter((row) => row.outfit_id === outfit.id &&
      (row.face === face || row.face === null) && matchesSource(view, pictureOf(row))) : [];
    const full = this.state(subject).stock_full !== null;
    const progress = this.progress.get(subject);
    const report = progress && progress.until > now ? progress.report : undefined;
    const drawing = (target: HouseStockTarget): HouseDrawing => {
      if (full) return { state: "stock-full" };
      if (report?.state === "unavailable") return { state: "unavailable" };
      const item = report?.items.find(({ target: candidate }) => target.slot === "pool"
        ? candidate.slot === "pool" && candidate.face === target.face
        : candidate.slot === "named" && candidate.pose_id === target.pose_id);
      if (item?.state === "failed") return { state: "failed" };
      if (!item || report?.state !== "working") return { state: "idle" };
      return { state: item.state, ...(item.eta_seconds === undefined ? {} : { eta_seconds: item.eta_seconds }) };
    };
    return {
      outfit, face, pictures: eligible.filter(({ slot }) => slot === "pool").map((row) => this.standing(row)),
      drawing: drawing({ slot: "pool", face }),
      named_poses: (view?.named_poses ?? []).filter((pose) => fitsMood(pose, pose.faceless ? null : face)).map(({ id, name, full_only, sample }) => {
        const picture = eligible.find((row) => row.slot === "named" && row.pose_id === id);
        return { pose: { id, name }, full_only, ...(sample && hasSample(sample) ? { sample } : {}),
          picture: picture ? this.standing(picture) : null, drawing: drawing({ slot: "named", pose_id: id }) };
      }),
    };
  }

  image(id: string, owns: (subject: string) => boolean): Buffer | undefined {
    const row = this.db.prepare(`SELECT p.subject FROM standing_images i JOIN standing_pictures p ON i.picture_id = p.id WHERE i.id = ?`).get(id);
    if (!row || !owns(row.subject as string)) return;
    const path = this.path(id);
    return existsSync(path) ? readFileSync(path) : undefined;
  }

  reconcile(owners: Set<string>, now: number): void {
    this.transaction(() => {
      const rows = this.db.prepare("SELECT * FROM standing_pictures").all() as PictureRow[];
      const damaged = new Set((this.db.prepare("SELECT id, picture_id FROM standing_images").all() as { id: string; picture_id: string }[])
        .filter(({ id }) => !existsSync(this.path(id))).map(({ picture_id }) => picture_id));
      this.retire(rows.filter((row) => !owners.has(row.subject) || damaged.has(row.id)), now);
      for (const { subject } of this.db.prepare("SELECT subject FROM stock_state UNION SELECT subject FROM standing_discards").all() as { subject: string }[]) {
        if (!owners.has(subject)) {
          this.db.prepare("DELETE FROM stock_state WHERE subject = ?").run(subject);
          this.db.prepare("DELETE FROM standing_discards WHERE subject = ?").run(subject);
        } else {
          if (rows.some((row) => row.subject === subject && damaged.has(row.id))) this.clearFull(subject);
          this.bump(subject);
        }
      }
      this.db.prepare("UPDATE stock_state SET stock_full = CASE WHEN stock_full < ? THEN NULL ELSE ? END WHERE stock_full IS NOT NULL")
        .run(this.maxSize, this.maxSize);
      this.expire(now);
    });
    if (!existsSync(this.dir)) return;
    const keep = new Set(this.db.prepare("SELECT id FROM standing_images").all().map(({ id }) => `${id}.webp`));
    for (const file of readdirSync(this.dir)) if (IMAGE_FILE.test(file) && !keep.has(file)) rmSync(join(this.dir, file), { force: true });
  }

  removeFiles(ids: string[]): void {
    for (const id of ids) rmSync(this.path(id), { force: true });
  }

  private state(subject: string): State {
    return this.db.prepare("SELECT rev, retries, stock_full FROM stock_state WHERE subject = ?").get(subject) as State | undefined ??
      { rev: 0, retries: 0, stock_full: null };
  }

  private picture(id: string): PictureRow | undefined {
    return this.db.prepare("SELECT * FROM standing_pictures WHERE id = ?").get(id) as PictureRow | undefined;
  }

  private pictures(subject: string): PictureRow[] {
    return this.db.prepare(`SELECT * FROM standing_pictures WHERE subject = ? ORDER BY used_ms IS NOT NULL, used_ms, created_ms, rowid`)
      .all(subject) as PictureRow[];
  }

  private standing(row: PictureRow): HouseStandingPicture {
    const frames = this.db.prepare("SELECT framing, id, width, height FROM standing_images WHERE picture_id = ?").all(row.id) as
      (HouseStandingImage & { framing: Framing })[];
    const images = Object.fromEntries(frames.map(({ framing, ...image }) => [framing, image])) as Record<Framing, HouseStandingImage>;
    const label = { id: row.id, pose: { id: row.pose_id, name: row.pose_name }, face: row.face, used: row.used_ms !== null };
    return row.full_only ? { ...label, full_only: true, images: { full: images.full } } : { ...label, full_only: false, images };
  }

  private retire(rows: PictureRow[], now: number): string[] {
    if (!rows.length) return [];
    const tombstone = this.db.prepare("INSERT INTO standing_retired (id, subject, expires_ms) VALUES (?, ?, ?)");
    const frames = this.db.prepare("SELECT id FROM standing_images WHERE picture_id = ?");
    const remove = this.db.prepare("DELETE FROM standing_pictures WHERE id = ?");
    const ids: string[] = [];
    for (const { id, subject } of rows) {
      const expires = issuedAt(id) + ID_TTL_MS;
      if (expires > now) tombstone.run(id, subject, expires);
      ids.push(...(frames.all(id) as { id: string }[]).map((row) => row.id));
      remove.run(id);
    }
    return ids;
  }

  private clearFull(subject: string): void {
    this.db.prepare("UPDATE stock_state SET stock_full = NULL WHERE subject = ?").run(subject);
  }

  private path(id: string): string {
    return join(this.dir, `${id}.webp`);
  }
}
