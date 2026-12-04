import { createHash, randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { DatabaseSync } from "node:sqlite";

import { HOUSE_STOCK_ORDERS_MAX, type Framed, type Framing, type HouseCameraStand, type HouseDrawing, type HouseExpression,
  type HouseOutfit, type HouseOwnerStock, type HouseStandingImage, type HouseStandingPicture, type HouseStockLabel, type HouseStockOrder,
  type HouseStockOrderDraft, type HouseStockPicture, type HouseStockProgress, type HouseStockProgressWithOrders, type HouseStockSlot,
  type HouseStockTarget, type HouseStockWithOrders, type HouseWardrobeView, type PoseMoods, type StandingSource,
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

export const ORDER_SCHEMA = `
  CREATE TABLE stock_orders (
    seq INTEGER PRIMARY KEY,
    id TEXT UNIQUE NOT NULL,
    subject TEXT NOT NULL,
    outfit_id TEXT NOT NULL,
    face TEXT,
    pose_id TEXT,
    count INTEGER NOT NULL,
    remaining INTEGER NOT NULL CHECK (remaining > 0 AND remaining <= count),
    created_ms INTEGER NOT NULL,
    CHECK (face IS NOT NULL OR pose_id IS NOT NULL)
  );
  CREATE INDEX stock_orders_by_subject ON stock_orders (subject, seq);
`;

type OrderRow = { id: string; outfit_id: string; count: number; remaining: number; created_ms: number } & (
  | { face: HouseExpression; pose_id: null }
  | { face: HouseExpression | null; pose_id: string }
);
type DrawerReport = HouseStockProgress | HouseStockProgressWithOrders;
type StockUploadContext = { view: HouseWardrobeView | undefined; outfit: string | null; fresh: boolean; face: HouseExpression };
type StandingFrame = HouseStandingImage & { framing: Framing };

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

function orderOf({ created_ms, pose_id, face, ...row }: OrderRow): HouseStockOrder {
  const base = { ...row, created_at: new Date(created_ms).toISOString() };
  return pose_id === null ? { ...base, face } : { ...base, face, pose_id };
}

function validOrder(draft: HouseStockOrderDraft, { outfits, poses }: HouseWardrobeView["source"]): boolean {
  if (!Object.hasOwn(outfits, draft.outfit_id)) return false;
  if (draft.pose_id !== undefined) return Object.hasOwn(poses, draft.pose_id) && fitsMood(poses[draft.pose_id]!, draft.face);
  return Object.values(poses).some((pose) => !pose.named && !pose.faceless && fitsMood(pose, draft.face));
}

function matchesOrder(order: OrderRow, picture: HouseStockLabel): boolean {
  return order.outfit_id === picture.outfit_id && order.face === picture.face &&
    (order.pose_id === null ? picture.face !== null && picture.slot === "pool" : order.pose_id === picture.pose.id);
}

function framed(row: PictureRow, frames: StandingFrame[]): Framed<HouseStandingImage> {
  const images = Object.fromEntries(frames.map(({ framing, id, width, height }) => [framing, { id, width, height }])) as Record<Framing, HouseStandingImage>;
  return row.full_only ? { full_only: true, images: { full: images.full } } : { full_only: false, images };
}

function standingLabel(row: PictureRow) {
  return { id: row.id, pose: { id: row.pose_id, name: row.pose_name }, face: row.face, used: row.used_ms !== null };
}

function pictureLabel(row: PictureRow): Omit<HouseStockPicture, "source" | "full_only"> {
  return { ...standingLabel(row), outfit_id: row.outfit_id, slot: row.slot, created_at: new Date(row.created_ms).toISOString(), size: row.size };
}

function pictureOf(row: PictureRow): HouseStockPicture {
  return { ...pictureLabel(row), source: JSON.parse(row.source) as StandingSource, full_only: row.full_only === 1 };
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
  private readonly progress = new Map<string, { report: DrawerReport; until: number }>();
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

  view(subject: string): HouseStockWithOrders {
    const { rev, retries, stock_full } = this.state(subject);
    const pictures = this.pictures(subject).map(pictureOf);
    const waiting = this.demand.get(subject);
    return { rev, retries, pictures, camera: { open: waiting !== undefined, waiting_poses: [...(waiting ?? [])].sort() },
      size: pictures.reduce((sum, picture) => sum + picture.size, 0), max_size: this.maxSize,
      stock_full: stock_full !== null, orders: this.orders(subject) };
  }

  ownerView(subject: string, status: HouseOwnerStock["status"], source: HouseWardrobeView["source"] | undefined,
    now: number): Omit<HouseOwnerStock, "catalog"> {
    const stock_full = this.state(subject).stock_full !== null;
    const orders: HouseOwnerStock["orders"] = this.orders(subject).map((order) =>
      source && !validOrder(order, source) ? { ...order, blocked: "stale-source" } : order);
    const report = this.report(subject, now);
    let drawer = report;
    if (report && "targets" in report) {
      const active = new Set(orders.filter(({ blocked }) => !blocked).map(({ id }) => id));
      drawer = { ...report, items: report.items.filter(({ target }) =>
        target.slot !== "order" || (!stock_full && active.has(target.order_id))) };
    }
    const ordering = status === null ? "stale-source" : drawer && "targets" in drawer ? "ready" : "drawer-unsupported";
    const frames = this.db.prepare(`SELECT i.picture_id, i.framing, i.id, i.width, i.height FROM standing_images i
      JOIN standing_pictures p ON p.id = i.picture_id WHERE p.subject = ?`).all(subject) as (StandingFrame & { picture_id: string })[];
    const byPicture = new Map<string, StandingFrame[]>();
    for (const frame of frames) {
      const images = byPicture.get(frame.picture_id);
      if (images) images.push(frame);
      else byPicture.set(frame.picture_id, [frame]);
    }
    const pictures = this.pictures(subject).map((row) => ({ ...pictureLabel(row), ...framed(row, byPicture.get(row.id)!) }));
    return { status, pictures, orders, drawer, ordering, stock_full,
      size: pictures.reduce((sum, picture) => sum + picture.size, 0), max_size: this.maxSize };
  }

  createOrder(subject: string, draft: HouseStockOrderDraft, source: HouseWardrobeView["source"] | undefined, now: number): HouseStockOrder {
    if (!source) throw new StockError(409, "stale-source");
    const report = this.report(subject, now);
    if (!report || !("targets" in report)) throw new StockError(409, "drawer-unsupported");
    if (!validOrder(draft, source)) throw new InvalidInput("order disagrees with wardrobe source");
    return this.transaction(() => {
      const total = this.db.prepare("SELECT COUNT(*) AS total FROM stock_orders WHERE subject = ?").get(subject)?.total as number;
      if (total >= HOUSE_STOCK_ORDERS_MAX) throw new StockError(409, "order-limit");
      const id = randomUUID();
      this.db.prepare(`INSERT INTO stock_orders (id, subject, outfit_id, face, pose_id, count, remaining, created_ms)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?)`).run(id, subject, draft.outfit_id, draft.face, draft.pose_id ?? null, draft.count, draft.count, now);
      this.bump(subject);
      return { ...draft, id, remaining: draft.count, created_at: new Date(now).toISOString() };
    });
  }

  cancelOrder(subject: string, id: string): void {
    this.transaction(() => {
      if (this.db.prepare("DELETE FROM stock_orders WHERE subject = ? AND id = ?").run(subject, id).changes) this.bump(subject);
    });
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

  setProgress(subject: string, report: DrawerReport, now: number): void {
    this.progress.set(subject, { report, until: now + PROGRESS_TTL_MS });
  }

  expire(now: number): void {
    for (const [subject, { until }] of this.progress) if (until <= now) this.progress.delete(subject);
    this.db.prepare("DELETE FROM standing_retired WHERE expires_ms <= ?").run(now);
  }

  upload(subject: string, id: string, upload: StockUpload, now: number, current: StockUploadContext): 200 | 201 {
    const staged: string[] = [];
    let result: 200 | 507 | string[];
    try {
      result = this.transaction(() => this.accept(subject, id, upload, now, current, staged));
    } catch (error) {
      this.removeFiles(staged);
      for (const id of staged) rmSync(`${this.path(id)}.tmp`, { force: true });
      throw error;
    }
    if (result === 200) return 200;
    if (result === 507) throw new StockError(507, "stock-full");
    this.removeFiles(result);
    return 201;
  }

  private accept(subject: string, id: string, upload: StockUpload, now: number, current: StockUploadContext,
    staged: string[]): 200 | 507 | string[] {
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
    if (!current.fresh) throw new StockError(409, "stale-outfit");
    let order: OrderRow | undefined;
    if (upload.order_id === undefined) {
      if (current.outfit !== label.outfit_id) throw new StockError(409, "stale-outfit");
    } else {
      order = this.db.prepare(`SELECT id, outfit_id, face, pose_id, count, remaining, created_ms FROM stock_orders
        WHERE subject = ? AND id = ?`).get(subject, upload.order_id) as OrderRow | undefined;
      if (!order || !matchesOrder(order, label)) throw new StockError(409, "stale-order");
    }
    if (!current.view || !matchesSource(current.view, label)) throw new StockError(409, "stale-source");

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
      const stopped = this.db.prepare(`INSERT INTO stock_state (subject, stock_full) VALUES (?, ?)
        ON CONFLICT (subject) DO UPDATE SET stock_full = excluded.stock_full WHERE stock_full IS NULL`).run(subject, this.maxSize);
      if (stopped.changes) this.bump(subject);
      return 507;
    }
    const files = frames.map(([framing, image]) => ({ ...image, framing, id: randomUUID() }));
    mkdirSync(this.dir, { recursive: true });
    for (const image of files) {
      staged.push(image.id);
      const path = this.path(image.id);
      writeFileSync(`${path}.tmp`, image.bytes, { mode: 0o600 });
      renameSync(`${path}.tmp`, path);
    }
    const removed = this.retire([...retiredById.values()], now);
    this.db.prepare(`INSERT INTO standing_pictures
      (id, subject, outfit_id, face, pose_id, pose_name, slot, full_only, source, upload_hash, size, created_ms)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(id, subject, label.outfit_id, label.face,
      label.pose.id, label.pose.name, label.slot, Number(label.full_only), JSON.stringify(label.source), receipt, size, now);
    const insert = this.db.prepare("INSERT INTO standing_images (id, picture_id, framing, width, height, size) VALUES (?, ?, ?, ?, ?, ?)");
    for (const image of files) insert.run(image.id, id, image.framing, image.width, image.height, image.bytes.length);
    if (order?.remaining === 1) this.db.prepare("DELETE FROM stock_orders WHERE id = ?").run(order.id);
    else if (order) this.db.prepare("UPDATE stock_orders SET remaining = remaining - 1 WHERE id = ?").run(order.id);
    this.clearFull(subject);
    this.bump(subject);
    return removed;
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
    const report = this.report(subject, now);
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
      for (const { subject } of this.db.prepare("SELECT DISTINCT subject FROM stock_orders").all() as { subject: string }[]) {
        if (!owners.has(subject)) this.db.prepare("DELETE FROM stock_orders WHERE subject = ?").run(subject);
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

  private report(subject: string, now: number): DrawerReport | null {
    const progress = this.progress.get(subject);
    return progress && progress.until > now ? progress.report : null;
  }

  private orders(subject: string): HouseStockOrder[] {
    const rows = this.db.prepare(`SELECT id, outfit_id, face, pose_id, count, remaining, created_ms FROM stock_orders
      WHERE subject = ? ORDER BY seq`).all(subject) as OrderRow[];
    return rows.map(orderOf);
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
    const frames = this.db.prepare("SELECT framing, id, width, height FROM standing_images WHERE picture_id = ?").all(row.id) as StandingFrame[];
    return { ...standingLabel(row), ...framed(row, frames) };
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
