// Sending an event to the backend's intake: `POST /v1/events` on its Unix
// socket (docs/events.md, "取り込み口"). Only a 202 is taken; anything else,
// no connection, or no answer in time is not. An event with files goes as
// multipart/form-data: the envelope in the `event` part, each file in a
// `file` part.
import { createHash, randomBytes } from "node:crypto";
import http from "node:http";

import {
  HOUSE_EXPRESSIONS, HOUSE_WARDROBE_CATALOG_MAX_BYTES, type HouseWardrobeCatalog, type IntakeEvent, isWardrobeId, type OutfitChange,
  type OutfitChangesPage, type OutfitRef, PENELOPE_EVENT_CARRY_HEADER, RECEIVER_PHOTO_STATUS_MAX_BYTES, type ReceiverPhotoStatus,
  type ReceiverStatus, WARDROBE_NAME_MAX, WARDROBE_OUTFITS_MAX, WARDROBE_POSES_MAX, WARDROBE_SAMPLE_MAX_BYTES,
} from "@penelope/contract";

import { isObject } from "./plugin.ts";

export type IntakeAnswer = { taken: true } | { taken: false; why: string };

/** A file sent with an event, as one of its attachments. */
export type IntakeFile = { name: string; type: string; data: Uint8Array };

/** How much of a refusal's body is kept for the log. */
const KEPT_BYTES = 1024;

/** The body and its type: JSON, or multipart/form-data when there are files. */
function bodyOf(event: IntakeEvent, files: readonly IntakeFile[]): { type: string; body: Buffer } {
  const json = Buffer.from(JSON.stringify(event), "utf8");
  if (files.length === 0) return { type: "application/json", body: json };
  const boundary = `penelope-${randomBytes(16).toString("hex")}`;
  // A quote, a backslash or a line break would end the header's value; the backend makes the name safe for /sources itself.
  const quoted = (name: string) => name.replace(/[\u0000-\u001f"\\\u007f]/g, "_");
  const parts: Buffer[] = [
    Buffer.from(`--${boundary}\r\ncontent-disposition: form-data; name="event"\r\ncontent-type: application/json\r\n\r\n`),
    json,
  ];
  for (const file of files) {
    parts.push(
      Buffer.from(`\r\n--${boundary}\r\ncontent-disposition: form-data; name="file"; filename="${quoted(file.name)}"\r\ncontent-type: ${file.type || "application/octet-stream"}\r\n\r\n`),
      Buffer.from(file.data),
    );
  }
  parts.push(Buffer.from(`\r\n--${boundary}--\r\n`));
  return { type: `multipart/form-data; boundary=${boundary}`, body: Buffer.concat(parts) };
}

export function sendEvent(socketPath: string, event: IntakeEvent, timeoutMs: number, files: readonly IntakeFile[] = []): Promise<IntakeAnswer> {
  const { type, body } = bodyOf(event, files);
  return new Promise((resolve) => {
    let settled = false;
    const settle = (answer: IntakeAnswer) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(answer);
    };
    const request = http.request(
      { socketPath, path: "/v1/events", method: "POST", headers: { "content-type": type, "content-length": body.length } },
      (response) => {
        const parts: Buffer[] = [];
        let kept = 0;
        response.on("data", (part: Buffer) => {
          if (kept < KEPT_BYTES) parts.push(part);
          kept += part.length;
        });
        response.on("end", () => {
          if (response.statusCode === 202) return settle({ taken: true });
          const text = Buffer.concat(parts).toString("utf8").slice(0, KEPT_BYTES).replace(/\s+/g, " ").trim();
          settle({ taken: false, why: `answered ${response.statusCode}${text ? ` ${text}` : ""}` });
        });
        response.on("error", (error) => settle({ taken: false, why: error.message }));
      },
    );
    const timer = setTimeout(() => {
      settle({ taken: false, why: `no answer in ${timeoutMs / 1000}s` });
      request.destroy();
    }, timeoutMs);
    request.on("error", (error) => settle({ taken: false, why: error.message }));
    request.end(body);
  });
}

export type StatusReading<T extends ReceiverStatus> = { status: T; carry: boolean };

export async function readStatus(socketPath: string, timeoutMs: number): Promise<StatusReading<ReceiverStatus> | undefined> {
  const response = await pluginRequest(socketPath, timeoutMs, "/v1/status", "GET", 200);
  if (!response) return;
  const status = json(response.data);
  if (isObject(status)) return { status: status as ReceiverStatus, carry: response.headers[PENELOPE_EVENT_CARRY_HEADER] === "1" };
}

export async function readPhotoStatus(socketPath: string, timeoutMs: number): Promise<StatusReading<ReceiverPhotoStatus> | undefined> {
  const response = await pluginRequest(socketPath, timeoutMs, "/v1/status?avatar_photo=1", "GET", 200, undefined, RECEIVER_PHOTO_STATUS_MAX_BYTES);
  if (!response) return;
  const status = json(response.data);
  if (!isObject(status) || (status.outfit !== null && !validOutfit(status.outfit)) ||
    (status.avatar_revision !== null && !validRevision(status.avatar_revision)) ||
    (status.wardrobe_view !== null && (!isObject(status.wardrobe_view) || status.avatar_revision === null)) ||
    (status.mood_face != null && !(HOUSE_EXPRESSIONS as readonly unknown[]).includes(status.mood_face)) ||
    (status.mood !== null && typeof status.mood !== "string") || !Number.isFinite(status.sleepiness) ||
    !isObject(status.sleep) || (status.sleep.state !== "awake" &&
      (!(status.sleep.state === "asleep" || status.sleep.state === "falling_asleep") || typeof status.sleep.wake_at !== "string"))) return;
  return { status: status as ReceiverPhotoStatus, carry: response.headers[PENELOPE_EVENT_CARRY_HEADER] === "1" };
}

export type OutfitChangesQuery = { after?: string; through?: string };
export type OutfitChangesResult = OutfitChangesPage | "outfit-cursor-lost" | undefined;

export async function readOutfitChanges(socketPath: string, timeoutMs: number, { after, through }: OutfitChangesQuery): Promise<OutfitChangesResult> {
  const query = new URLSearchParams();
  if (after !== undefined) query.set("after", after);
  if (through !== undefined) query.set("through", through);
  const path = query.size ? `/v1/wardrobe/changes?${query}` : "/v1/wardrobe/changes";
  const response = await pluginRequest(socketPath, timeoutMs, path, "GET", [200, 409]);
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

export type WardrobeCatalogResult = HouseWardrobeCatalog | "stale-source" | "unsupported" | undefined;

export async function readWardrobeCatalog(socketPath: string, timeoutMs: number, revision: string): Promise<WardrobeCatalogResult> {
  if (!validRevision(revision)) return;
  const response = await pluginRequest(socketPath, timeoutMs, `/v1/wardrobe/catalog?avatar_revision=${revision}`,
    "GET", [200, 404, 409], undefined, HOUSE_WARDROBE_CATALOG_MAX_BYTES);
  if (response?.status === 404) return "unsupported";
  const catalog = json(response?.data);
  if (!isObject(catalog)) return;
  if (response?.status === 409) return catalog.error === "stale-source" ? "stale-source" : undefined;
  if (catalog.avatar_revision !== revision) return;
  const outfits = catalogItems(catalog.outfits, WARDROBE_OUTFITS_MAX, true);
  const poses = catalogItems(catalog.poses, WARDROBE_POSES_MAX, false);
  if (outfits && poses) return { avatar_revision: revision, outfits, poses };
}

function catalogItems(value: unknown, max: number, withSample: boolean): HouseWardrobeCatalog["outfits"] | undefined {
  if (!Array.isArray(value) || value.length > max) return;
  const ids = new Set<string>();
  const items: HouseWardrobeCatalog["outfits"] = [];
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

function validRevision(value: unknown): value is string {
  return typeof value === "string" && /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(value);
}

export function sampleHash(value: unknown): value is string {
  return typeof value === "string" && /^[a-f0-9]{64}$/.test(value);
}

export async function readWardrobeSample(socketPath: string, timeoutMs: number, sha256: string): Promise<Uint8Array | undefined> {
  if (!sampleHash(sha256)) return;
  const response = await pluginRequest(socketPath, timeoutMs, `/v1/wardrobe/samples/${sha256}`, "GET", 200, undefined, WARDROBE_SAMPLE_MAX_BYTES);
  if (response?.headers["content-type"] === "image/webp" && response.data.toString("ascii", 0, 4) === "RIFF" &&
    response.data.toString("ascii", 8, 12) === "WEBP" && createHash("sha256").update(response.data).digest("hex") === sha256) return response.data;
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

export async function writeHeartbeatNote(socketPath: string, timeoutMs: number, source: string, note: unknown): Promise<boolean> {
  let body: string | undefined;
  if (note !== undefined) {
    try {
      body = JSON.stringify(note);
    } catch {
      return false;
    }
    if (body === undefined) return false;
  }
  const path = `/v1/heartbeat-notes/${encodeURIComponent(source)}`;
  return (await pluginRequest(socketPath, timeoutMs, path, body === undefined ? "DELETE" : "PUT", 204, body)) !== undefined;
}

export type OwnerWakeResult = "woke" | "refused" | "retry";

export async function requestOwnerWake(socketPath: string, timeoutMs: number, body: { wake_at: string }): Promise<OwnerWakeResult> {
  const response = await pluginRequest(socketPath, timeoutMs, "/v1/wake", "POST", [204, 409], JSON.stringify(body));
  return response === undefined ? "retry" : response.status === 409 ? "refused" : "woke";
}

async function pluginRequest(
  socketPath: string, timeoutMs: number, path: string, method: string, expected: number | number[], body?: string, maxBytes = 4 * 1024,
): Promise<{ status: number; headers: http.IncomingHttpHeaders; data: Buffer } | undefined> {
  try {
    const headers = body === undefined ? undefined : { "content-type": "application/json", "content-length": Buffer.byteLength(body) };
    const response = await new Promise<http.IncomingMessage>((resolve, reject) => {
      const request = http.request({ socketPath, path, method, headers, signal: AbortSignal.timeout(timeoutMs) }, resolve);
      request.on("error", reject);
      request.end(body);
    });
    const status = response.statusCode;
    if (status === undefined || (typeof expected === "number" ? status !== expected : !expected.includes(status))) {
      response.destroy();
      return undefined;
    }
    const parts: Buffer[] = [];
    let bytes = 0;
    for await (const part of response as AsyncIterable<Buffer>) {
      bytes += part.length;
      if (bytes > maxBytes) return undefined;
      parts.push(part);
    }
    return { status, headers: response.headers, data: Buffer.concat(parts) };
  } catch {
    return undefined;
  }
}
