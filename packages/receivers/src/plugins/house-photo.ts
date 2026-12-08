// The house plugin's photo: what it reads of the backend through the intake, checked at this
// boundary (ADR-0108), and what it hands on to the house.
import { createHash } from "node:crypto";

import {
  EXPRESSIONS, HOUSE_WARDROBE_CATALOG_MAX_BYTES, type HouseOutfitChange, type HouseSampleUpload, isWardrobeId, type OutfitChange,
  type OutfitChangesPage, type OutfitRef, RECEIVER_PHOTO_STATUS_MAX_BYTES, type ReceiverPhotoStatus, WARDROBE_NAME_MAX,
  WARDROBE_OUTFITS_MAX, WARDROBE_POSES_MAX, WARDROBE_SAMPLE_MAX_BYTES, type WardrobeCatalog, type WardrobeView,
} from "@penelope/contract";

import { type ConnectionIO, isObject } from "../plugin.ts";

type Read = ConnectionIO["readIntake"];

export async function readPhotoStatus(read: Read): Promise<ReceiverPhotoStatus | undefined> {
  const response = await read("/v1/status?avatar_photo=1", 200, RECEIVER_PHOTO_STATUS_MAX_BYTES);
  if (!response) return;
  const status = json(response.data);
  if (!isObject(status) || (status.outfit !== null && !validOutfit(status.outfit)) ||
    (status.avatar_revision !== null && !validRevision(status.avatar_revision)) ||
    (status.wardrobe_view !== null && (!isObject(status.wardrobe_view) || status.avatar_revision === null)) ||
    (status.mood_face != null && !(EXPRESSIONS as readonly unknown[]).includes(status.mood_face)) ||
    (status.mood !== null && typeof status.mood !== "string") || !Number.isFinite(status.sleepiness) ||
    !isObject(status.sleep) || (status.sleep.state !== "awake" &&
      (!(status.sleep.state === "asleep" || status.sleep.state === "falling_asleep") || typeof status.sleep.wake_at !== "string"))) return;
  return status as ReceiverPhotoStatus;
}

export type OutfitChangesQuery = { after?: string; through?: string };
export type OutfitChangesResult = OutfitChangesPage | "outfit-cursor-lost" | undefined;

export async function readOutfitChanges(read: Read, { after, through }: OutfitChangesQuery): Promise<OutfitChangesResult> {
  const query = new URLSearchParams();
  if (after !== undefined) query.set("after", after);
  if (through !== undefined) query.set("through", through);
  const path = query.size ? `/v1/wardrobe/changes?${query}` : "/v1/wardrobe/changes";
  const response = await read(path, [200, 409], 4 * 1024);
  const page = json(response?.data);
  if (response?.status === 409) return isObject(page) && page.error === "outfit-cursor-lost" ? page.error : undefined;
  if (!isObject(page) || !cursor(page.through) || (through !== undefined && page.through !== through) ||
    !Array.isArray(page.changes) || page.changes.length > 8 || (after === undefined && page.changes.length !== 0) ||
    (page.next !== undefined && (!cursor(page.next) || !page.changes.length || page.next === page.through || page.next === after))) return;
  const ids = new Set<string>();
  const changes: OutfitChange[] = [];
  for (const change of page.changes) {
    if (!isObject(change) || typeof change.id !== "string" || !/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(change.id) || ids.has(change.id) ||
      typeof change.occurred_at !== "string" || !validChangeTime(change.occurred_at) || !validOutfit(change.outfit)) return;
    ids.add(change.id);
    changes.push({ id: change.id, occurred_at: change.occurred_at, outfit: { id: change.outfit.id, name: change.outfit.name } });
  }
  return { through: page.through, changes, ...(typeof page.next === "string" ? { next: page.next } : {}) };
}

/** The catalog of the revision, if it fits what the house takes; a larger one is not read, so it is never sent. */
export async function readWardrobeCatalog(read: Read, revision: string): Promise<WardrobeCatalog | undefined> {
  if (!validRevision(revision)) return;
  const response = await read(`/v1/wardrobe/catalog?avatar_revision=${revision}`, 200, HOUSE_WARDROBE_CATALOG_MAX_BYTES);
  const catalog = json(response?.data);
  if (!isObject(catalog) || catalog.avatar_revision !== revision) return;
  const outfits = catalogItems(catalog.outfits, WARDROBE_OUTFITS_MAX, true);
  const poses = catalogItems(catalog.poses, WARDROBE_POSES_MAX, false);
  if (outfits && poses) return { avatar_revision: revision, outfits, poses };
}

function catalogItems(value: unknown, max: number, withSample: boolean): WardrobeCatalog["outfits"] | undefined {
  if (!Array.isArray(value) || value.length > max) return;
  const ids = new Set<string>();
  const items: WardrobeCatalog["outfits"] = [];
  for (const entry of value as unknown[]) {
    if (!validOutfit(entry) || ids.has(entry.id)) return;
    const { id, name } = entry;
    ids.add(id);
    if (withSample && "sample" in entry) {
      if (!sampleHash(entry.sample)) return;
      items.push({ id, name, sample: entry.sample });
    } else items.push({ id, name });
  }
  return items;
}

export async function readWardrobeSample(read: Read, sha256: string): Promise<Uint8Array | undefined> {
  if (!sampleHash(sha256)) return;
  const response = await read(`/v1/wardrobe/samples/${sha256}`, 200, WARDROBE_SAMPLE_MAX_BYTES);
  if (response?.headers["content-type"] === "image/webp" && response.data.toString("ascii", 0, 4) === "RIFF" &&
    response.data.toString("ascii", 8, 12) === "WEBP" && createHash("sha256").update(response.data).digest("hex") === sha256) return response.data;
}

function validRevision(value: unknown): value is string {
  return typeof value === "string" && /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(value);
}

function sampleHash(value: unknown): value is string {
  return typeof value === "string" && /^[a-f0-9]{64}$/.test(value);
}

function cursor(value: unknown): value is string {
  return typeof value === "string" && /^[A-Za-z0-9_-]{1,128}$/.test(value);
}

function validOutfit(value: unknown): value is OutfitRef {
  return isObject(value) && typeof value.id === "string" && isWardrobeId(value.id) && typeof value.name === "string" &&
    value.name.length <= WARDROBE_NAME_MAX * 2 && [...value.name].length <= WARDROBE_NAME_MAX && value.name.trim() !== "" &&
    !/[\0\r\n\u0085\u2028\u2029\uD800-\uDFFF]/u.test(value.name);
}

function validChangeTime(value: string): boolean {
  const date = new Date(value);
  return /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(value) && Number.isFinite(date.getTime()) && date.toISOString() === value;
}

function json(data: Buffer | undefined): unknown {
  try { return data && JSON.parse(data.toString("utf8")); }
  catch { return undefined; }
}

type Cursor = {
  after: string;
  context: string | undefined;
  range?: { through: string; nextContext: string | undefined };
};
type Page = { changes: HouseOutfitChange[]; next: Cursor };

export class OutfitFeed {
  private cursor: Cursor | undefined;
  private pending: Page | undefined;
  private reading = false;

  private readonly read: Read;
  constructor(read: Read) { this.read = read; }

  get changes(): HouseOutfitChange[] | undefined { return this.pending?.changes; }

  synced(proof: unknown, acknowledged: HouseOutfitChange[] | undefined): void {
    if (this.pending && this.pending.changes === acknowledged) {
      this.cursor = this.pending.next;
      this.pending = undefined;
    }
    if (this.pending || this.reading) return;
    const context = typeof proof === "string" && /^[a-zA-Z0-9_-]{1,64}$/.test(proof) ? proof : undefined;
    this.reading = true;
    void this.readPage(context).finally(() => { this.reading = false; });
  }

  private async readPage(context: string | undefined): Promise<void> {
    const cursor = this.cursor;
    const page = await readOutfitChanges(this.read, { after: cursor?.after, through: cursor?.range?.through }).catch(() => undefined);
    if (page === undefined) return;
    if (page === "outfit-cursor-lost") {
      this.cursor = undefined;
      return;
    }
    // Only a proof obtained before a cursor was read can cover changes after it.
    const range = cursor?.range ?? { through: page.through, nextContext: context };
    const next: Cursor = page.next === undefined ? { after: range.through, context: range.nextContext }
      : { after: page.next, context: cursor?.context, range };
    if (page.changes.length === 0) this.cursor = next;
    else {
      const proof = cursor?.context;
      this.pending = { changes: page.changes.map((change) => ({ ...change, ...(proof === undefined ? {} : { context: proof }) })), next };
    }
  }
}

type CatalogRequest = { revision: string; publish: boolean };
type Transfer = { hash: string } | CatalogRequest;

function transferKey(transfer: Transfer): string {
  return "hash" in transfer ? transfer.hash : `${transfer.publish ? "publish" : "recover"}:${transfer.revision}`;
}

export class WardrobeTransfer {
  private missing: string[] = [];
  private photoSamples = new Set<string | undefined>();
  private request: CatalogRequest | undefined;
  private catalog: WardrobeCatalog | undefined;
  private running: Promise<void> | undefined;
  private active: { key: string; controller: AbortController } | undefined;
  private credential = "";
  private readonly read: Read;
  private readonly endpoint: URL;
  private readonly timeoutMs: number;

  constructor(read: Read, endpoint: URL, timeoutMs: number) {
    this.read = read;
    this.endpoint = endpoint;
    this.timeoutMs = timeoutMs;
  }

  update(view?: WardrobeView | null, missing?: unknown, credential = "", request?: CatalogRequest): void {
    this.missing = Array.isArray(missing) ? [...new Set(missing.filter(sampleHash))] : [];
    this.photoSamples = new Set([view?.outfit_sample, ...(Array.isArray(view?.named_poses) ? view.named_poses.map((pose) => pose?.sample) : [])]);
    this.request = request;
    if (request?.revision !== this.catalog?.avatar_revision || request?.publish) this.catalog = undefined;
    this.credential = credential;
    const wanted = this.wanted();
    const active = this.active;
    if (active && !wanted.some((transfer) => transferKey(transfer) === active.key)) active.controller.abort();
    if (wanted.length && !this.running) this.running = this.send().finally(() => { this.running = undefined; });
  }

  async stop(): Promise<void> {
    this.update();
    await this.running;
  }

  private wanted(): Transfer[] {
    const transfers: Transfer[] = [];
    let extra = false;
    for (const hash of this.missing) {
      if (this.photoSamples.has(hash)) transfers.push({ hash });
      else extra = true;
    }
    if (this.request && (this.request.publish || (extra && !this.catalog))) transfers.push(this.request);
    if (this.catalog && extra) {
      const samples = new Set(this.catalog.outfits.map(({ sample }) => sample));
      for (const hash of this.missing) {
        if (!this.photoSamples.has(hash) && samples.has(hash)) transfers.push({ hash });
      }
    }
    return transfers;
  }

  private async send(): Promise<void> {
    const attempted = new Set<string>();
    for (;;) {
      const transfer = this.wanted().find((item) => !attempted.has(transferKey(item)));
      if (!transfer) return;
      const key = transferKey(transfer);
      attempted.add(key);
      const controller = new AbortController();
      this.active = { key, controller };
      const { signal } = controller;
      try {
        if ("hash" in transfer) {
          const sample = await readWardrobeSample(this.read, transfer.hash);
          if (!sample || signal.aborted) continue;
          const body: HouseSampleUpload = { data: Buffer.from(sample).toString("base64") };
          await this.put(`/v1/agent/wardrobe/samples/${transfer.hash}`, body, signal);
        } else {
          const catalog = await readWardrobeCatalog(this.read, transfer.revision);
          if (signal.aborted || catalog === undefined) continue;
          if (transfer.publish && !await this.put("/v1/agent/wardrobe/catalog", catalog, signal)) continue;
          if (!signal.aborted) this.catalog = catalog;
        }
      } catch {
        continue;
      } finally {
        this.active = undefined;
      }
    }
  }

  private async put(path: string, body: HouseSampleUpload | WardrobeCatalog, signal: AbortSignal): Promise<boolean> {
    const response = await fetch(new URL(path, this.endpoint), {
      method: "PUT", headers: { authorization: `Bearer ${this.credential}`, "content-type": "application/json" },
      body: JSON.stringify(body), redirect: "manual", signal: AbortSignal.any([signal, AbortSignal.timeout(this.timeoutMs)]),
    });
    await response.body?.cancel();
    return response.status === 204;
  }
}
