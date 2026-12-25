// The intake's paths for the receivers' plugins (docs/events.md, "取り込み口"): the
// status, the confirmed outfit changes, the catalog and its samples, the owner's
// sleep, wake and pause requests and the heartbeat notes. They answer every plugin with the same shapes.
import { type BuiltinSource, EVENT_PATH_SEGMENT, isGitObjectId, isOwnerSleepRequest, isSha256, type OwnerSleepRequest, type PhotoStatus, RECEIVER_PHOTO_STATUS_MAX_BYTES, type ReceiverPhotoStatus, type ReceiverStatus } from "@penelope/contract";

import type { AccessRequests } from "./access.ts";
import { BUILTIN_SOURCES } from "./envelope.ts";
import { type Handler, HttpError, jsonObject, readJson, requireJson, sendEmpty, sendJson } from "./http.ts";
import type { PluginNotes } from "./plugin-notes.ts";
import { requestOwnerWake, sleepAction } from "./sleep-api.ts";
import type { Wardrobe } from "./wardrobe.ts";
import { sendWebp } from "./wardrobe-api.ts";

const NOTE_PREFIX = "/v1/heartbeat-notes/";
const MAX_NOTE_BYTES = 4 * 1024;

export type PluginPorts = {
  now: () => number;
  readStatus: (snapshot?: PhotoStatus) => ReceiverStatus;
  notes: PluginNotes;
  sleepByOwner: (request: OwnerSleepRequest) => void;
  wakeByOwner: (wakeMs: number) => void;
  setPaused: (paused: boolean) => void;
  wardrobe?: Wardrobe;
  access?: AccessRequests;
};

/** Answers the request when its path is one of these, and says whether it was. */
export async function pluginRoute(ports: PluginPorts, url: URL, request: Parameters<Handler>[0], response: Parameters<Handler>[1]): Promise<boolean> {
  if (url.pathname === "/v1/access/approvals") {
    if (request.method !== "GET") throw new HttpError(405, "only GET");
    sendJson(response, 200, { items: ports.access?.displayApprovals() ?? null });
    return true;
  }
  if (url.pathname === "/v1/status") {
    if (request.method !== "GET") throw new HttpError(405, "only GET");
    const photo = url.searchParams.get("avatar_photo") === "1" ? ports.wardrobe?.status() : undefined;
    const status = ports.readStatus(photo);
    sendJson(response, 200, photo ? photoStatus(status, photo) : status);
    return true;
  }
  if (ports.wardrobe && url.pathname === "/v1/wardrobe/changes") {
    if (request.method !== "GET") throw new HttpError(405, "only GET");
    sendJson(response, 200, ports.wardrobe.changes(url.searchParams));
    return true;
  }
  if (ports.wardrobe && url.pathname === "/v1/wardrobe/catalog") {
    if (request.method !== "GET") throw new HttpError(405, "only GET");
    const [revision, ...extra] = url.searchParams.getAll("avatar_revision");
    if (!revision || extra.length || !isGitObjectId(revision)) throw new HttpError(400, "invalid-request");
    await ports.wardrobe.retryMigration();
    const catalog = ports.wardrobe.catalog();
    if (catalog?.avatar_revision !== revision) throw new HttpError(409, "stale-source");
    sendJson(response, 200, catalog);
    return true;
  }
  const samplePrefix = "/v1/wardrobe/samples/";
  if (ports.wardrobe && url.pathname.startsWith(samplePrefix)) {
    if (request.method !== "GET") throw new HttpError(405, "only GET");
    const hash = url.pathname.slice(samplePrefix.length);
    if (!isSha256(hash)) throw new HttpError(400, "invalid-request");
    const wardrobe = ports.wardrobe;
    const snapshot = wardrobe.status();
    const { wardrobe_view: view } = photoStatus(ports.readStatus(snapshot), snapshot);
    const referenced = view?.outfit_sample === hash || view?.named_poses.some(({ sample }) => sample === hash) ||
      wardrobe.catalog()?.outfits.some(({ sample }) => sample === hash);
    const sample = referenced && await wardrobe.sample(hash);
    if (!sample) throw new HttpError(404, "not-found");
    sendWebp(response, sample);
    return true;
  }
  if (url.pathname === "/v1/pause") {
    if (request.method !== "PUT") throw new HttpError(405, "only PUT");
    requireJson(request, "pause requests need application/json");
    const { paused } = jsonObject(await readJson(request, MAX_NOTE_BYTES));
    if (typeof paused !== "boolean") throw new HttpError(400, "paused must be a boolean");
    sleepAction(() => ports.setPaused(paused));
    sendEmpty(response, 204);
    return true;
  }
  if (url.pathname === "/v1/owner-sleep") {
    if (request.method !== "POST") throw new HttpError(405, "only POST");
    requireJson(request, "sleep requests need application/json");
    const body = jsonObject(await readJson(request, MAX_NOTE_BYTES));
    if (!isOwnerSleepRequest(body) || Object.keys(body).length !== 3) throw new HttpError(400, "invalid owner sleep request");
    sleepAction(() => ports.sleepByOwner(body));
    sendEmpty(response, 204);
    return true;
  }
  if (url.pathname === "/v1/wake") {
    if (request.method !== "POST") throw new HttpError(405, "only POST");
    await requestOwnerWake(request, MAX_NOTE_BYTES, (wakeMs) => ports.wakeByOwner(wakeMs));
    sendEmpty(response, 204);
    return true;
  }
  if (url.pathname.startsWith(NOTE_PREFIX)) {
    const source = url.pathname.slice(NOTE_PREFIX.length);
    if (!EVENT_PATH_SEGMENT.test(source) || BUILTIN_SOURCES.has(source as BuiltinSource)) {
      throw new HttpError(400, "not a receiver source");
    }
    if (request.method === "DELETE") {
      ports.notes.delete(source);
    } else if (request.method === "PUT") {
      const note = await readJson(request, MAX_NOTE_BYTES);
      if (Buffer.byteLength(JSON.stringify(note)) > MAX_NOTE_BYTES) {
        throw new HttpError(413, `the note is over ${MAX_NOTE_BYTES} bytes as JSON`);
      }
      if (!ports.notes.set(source, note, ports.now())) throw new HttpError(503, "too many sources have a note");
    } else {
      throw new HttpError(405, "only PUT and DELETE");
    }
    sendEmpty(response, 204);
    return true;
  }
  return false;
}

function photoStatus(status: ReceiverStatus, snapshot: PhotoStatus): ReceiverPhotoStatus {
  const photo = { ...status, ...snapshot };
  return Buffer.byteLength(JSON.stringify(photo)) <= RECEIVER_PHOTO_STATUS_MAX_BYTES ? photo : { ...photo, wardrobe_view: null };
}
