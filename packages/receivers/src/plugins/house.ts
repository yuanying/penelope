import timers from "node:timers/promises";

import {
  EVENT_PATH_SEGMENT, HOUSE_ATTACHMENT_TYPES, HOUSE_AVATAR_PHOTO_HEADER, HOUSE_OWNER_WAKE_HEADER, HOUSE_PERSON_STATUS_HEADER,
  HOUSE_PERSON_STATUS_NOTE_MAX, HOUSE_REACTIONS_HEADER, HOUSE_WARDROBE_CATALOG_HEADER, type HouseActor, type HouseConversationDelivery,
  type HouseConversationSyncResult, type HouseImage, type HouseLocationDelivery, type HouseOutingDelivery, type HousePersonStatusDelivery,
  type HousePersonStatusDeliveryEvent, type HousePlace, type HouseReactionDelivery, type HouseResident,
  type HouseSync, type HouseView, type ReceiverStatus, REPLY_IMAGE_MAX_BYTES, REPLY_IMAGES_MAX,
} from "@penelope/contract";
import { isEmojiName } from "@penelope/contract/emoji-names";

import type { IntakeFile, OwnerWakeResult } from "../intake.ts";
import { type ConnectionIO, type ConnectionPlugin, isObject, onlyKnown, type PluginEvent, readKey, SettingsError } from "../plugin.ts";
import { OutfitFeed, WardrobeTransfer } from "./house-photo.ts";
import { summaryLine } from "./text.ts";

const POLL_MS = 2_000;
const MAX_RETRY_MS = 30_000;
const PENDING_LIMIT = 50;
const REQUEST_MS = 5_000;
const HEARTBEAT_BYTES = 4 * 1024;
const HEARTBEAT_MOOD_CHARS = 32;
const UUID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;

type SyncInput = { body: HouseSync; carry: boolean };

export const house: ConnectionPlugin = {
  name: "house",
  kind: "connection",
  create(settings, env) {
    onlyKnown(settings, ["url", "token_file"]);
    const url = typeof settings.url === "string" && URL.parse(settings.url);
    if (!url || url.protocol !== "https:" || url.username || url.password || url.pathname !== "/" || url.search || url.hash) {
      throw new SettingsError("url", "must be an HTTPS origin");
    }
    const token = () => {
      const value = readKey("token_file", settings.token_file, env);
      if (!/^[a-zA-Z0-9._~+/-]+=*$/.test(value)) throw new SettingsError("token_file", "must contain a Bearer token");
      return value;
    };
    token();
    const endpoint = new URL("/v1/agent/sync", url);
    return {
      start(io) {
        const stop = new AbortController();
        const running = poll(io, endpoint, token, stop.signal).catch(() => {
          io.log("house connection stopped after an unexpected error");
        });
        return { async stop() { stop.abort(); await running; } };
      },
    };
  },
};

async function poll(io: ConnectionIO, endpoint: URL, token: () => string, stop: AbortSignal) {
  let ack: string[] = [];
  let retryMs = POLL_MS;
  const imageRetries = new Map<string, { at: number; delay: number; problem: string }>();
  let imageProblem: string | undefined;
  let connected = false;
  let noteProblem: string | undefined;
  let lastWake: { id: string; outcome: OwnerWakeResult } | undefined;
  let outfitFeed: OutfitFeed | undefined;
  const wardrobe = new WardrobeTransfer(io, endpoint, REQUEST_MS);
  const ordinary = async (): Promise<SyncInput> => {
    const reading = await io.readStatus();
    if (!reading) throw new Error("backend status is unavailable");
    return { body: { protocol: 3, status: syncStatus(reading.status), ack }, carry: reading.carry };
  };
  try {
    while (!stop.aborted) {
      const sentAck = ack;
      let nextMs = POLL_MS;
      let result: HouseConversationSyncResult | undefined;
      let credential = "";
      let asleepUntil: number | undefined;
      try {
        const photo = outfitFeed && await io.readPhotoStatus().catch(() => undefined);
        const changes = outfitFeed?.changes;
        let input: SyncInput;
        if (photo) {
          const { mood_face, outfit, avatar_revision, wardrobe_view } = photo.status;
          const snapshot = wardrobe_view === null ? { avatar_revision, wardrobe_view } : { avatar_revision: photo.status.avatar_revision, wardrobe_view };
          input = { carry: photo.carry, body: { protocol: 3, status: { ...syncStatus(photo.status), mood_face, outfit, ...snapshot },
            ...(changes ? { outfit_changes: changes } : {}), ack } };
        } else input = await ordinary();
        if (stop.aborted) break;
        credential = token();
        const answer = await sync(endpoint, credential, input, stop).catch(async (error: unknown) => {
          if (!photo || !(error instanceof SyncRefused) || error.status !== 400 || stop.aborted) throw error;
          wardrobe.update();
          input = await ordinary();
          credential = token();
          return sync(endpoint, credential, input, stop);
        });
        if (stop.aborted) break;
        result = answer.result;
        const { body } = input;
        const { sleep, wardrobe_view, avatar_revision } = body.status;
        asleepUntil = sleep.state === "asleep" ? Date.parse(sleep.wake_at) : undefined;
        if (answer.photo) {
          outfitFeed ??= new OutfitFeed(io.readOutfitChanges);
          outfitFeed.synced(result.outfit_context, body.outfit_changes);
          const catalog = answer.catalog && wardrobe_view && avatar_revision &&
            (result.catalog_needed === undefined || result.catalog_needed === avatar_revision)
            ? { revision: avatar_revision, publish: result.catalog_needed === avatar_revision } : undefined;
          wardrobe.update(wardrobe_view, result.missing_samples, credential, catalog);
        } else {
          outfitFeed = undefined;
          wardrobe.update();
        }
      } catch (error) {
        if (stop.aborted) break;
        wardrobe.update();
        connected = false;
        await io.clearHeartbeatNote();
        nextMs = retryMs;
        retryMs = Math.min(retryMs * 2, MAX_RETRY_MS);
        io.log(`cannot sync (${error instanceof SettingsError ? "token file is unavailable" : error instanceof Error ? error.message : "request failed"}); retrying in ${nextMs / 1000}s`);
      }
      if (result && !stop.aborted) {
        ack = [];
        retryMs = POLL_MS;
        if (!connected) io.log("connected");
        connected = true;
        const wake = result.wake_pending;
        if (wake && Date.parse(wake.wake_at) === asleepUntil && Date.parse(wake.expires_at) > io.now().getTime()) {
          const outcome = await io.wakeByOwner({ wake_at: wake.wake_at });
          if (outcome !== "retry") ack.push(wake.id);
          if (lastWake?.id !== wake.id || lastWake.outcome !== outcome) {
            if (outcome === "refused") io.log("backend refused the owner wake request (409)");
            if (outcome === "retry") io.log("backend did not take the owner wake request; retrying while pending");
          }
          lastWake = { id: wake.id, outcome };
        }
        const note = heartbeatView(result.house);
        const problem = note === undefined ? "house heartbeat note exceeds 4 KiB" :
          (await io.setHeartbeatNote(note)) ? undefined : "backend did not take the house heartbeat note";
        if (problem) await io.clearHeartbeatNote();
        if (problem !== noteProblem) io.log(problem ?? "house heartbeat note restored");
        noteProblem = problem;
        const deliveries = [...result.pending, ...(result.outing_pending ?? []), ...(result.location_pending ?? [])];
        const visible = new Set(deliveries.map(({ event }) => event.id));
        for (const id of imageRetries.keys()) if (!visible.has(id)) imageRetries.delete(id);
        let speechAcked = false;
        for (const pending of [...deliveries, ...(result.reaction_pending ?? []), ...(result.status_pending ?? [])]) {
          if (stop.aborted) break;
          const { event } = pending;
          const retry = imageRetries.get(event.id);
          if (retry && retry.at > io.now().getTime()) continue;
          if (event.actor.kind === "agent" && event.actor.id === result.house.you) {
            ack.push(event.id);
            speechAcked ||= event.kind === "speech";
            continue;
          }
          if (speechAcked && event.kind === "speech" && event.images?.length) break;
          const files: IntakeFile[] = [];
          try {
            if (event.kind === "speech") {
              for (const image of event.images ?? []) files.push(await downloadImage(endpoint, credential, image, stop));
            }
          } catch (error) {
            const delay = retry ? Math.min(retry.delay * 2, MAX_RETRY_MS) : POLL_MS;
            imageRetries.set(event.id, {
              at: io.now().getTime() + delay,
              delay,
              problem: error instanceof Error ? error.message : "request failed",
            });
            continue;
          }
          imageRetries.delete(event.id);
          if (stop.aborted || !(await io.deliver([{ ...envelope(pending), ...(files.length ? { files } : {}) }]))) break;
          ack.push(event.id);
          speechAcked ||= event.kind === "speech";
        }
        const downloadProblem = imageRetries.values().next().value?.problem;
        const full = imageRetries.size === PENDING_LIMIT;
        const nextImageProblem = downloadProblem === undefined ? undefined :
          `cannot download a house attachment (${downloadProblem})${full ? `; all ${PENDING_LIMIT} delivery slots are blocked` : ""}`;
        if (!stop.aborted && nextImageProblem !== imageProblem) {
          io.log(nextImageProblem ?? "house attachment downloads resumed");
          imageProblem = nextImageProblem;
        }
      }
      if (result && ack.some((id) => !sentAck.includes(id))) continue;
      if (!stop.aborted) await timers.setTimeout(nextMs, undefined, { signal: stop }).catch((error) => { if (!stop.aborted) throw error; });
    }
  } finally {
    await Promise.all([wardrobe.stop(), io.clearHeartbeatNote()]);
  }
}

function syncStatus({ mood, sleepiness, sleep: current, activity }: ReceiverStatus) {
  const sleep = current.state === "awake" ? { state: current.state } : { state: current.state, wake_at: current.wake_at };
  return { mood, sleep, sleepiness, ...(activity === undefined ? {} : { activity }) };
}

function heartbeatView(view: HouseView) {
  const fits = (note: unknown) => Buffer.byteLength(JSON.stringify(note)) <= HEARTBEAT_BYTES;
  const { owner_outing, ...floor } = view;
  const outing = owner_outing && Array.isArray(owner_outing.companions) && owner_outing.companions.every((id) => typeof id === "string")
    ? { location: validPlace(owner_outing.location) ? owner_outing.location : null, companions: owner_outing.companions }
    : undefined;
  const note = { ...floor, away: view.away.map(({ id, name, kind }) => ({ id, name, kind })), ...(outing ? { owner_outing: outing } : {}) };
  if (fits(note)) return note;
  const shortenMood = (resident: HouseResident): HouseResident => {
    const { status } = resident;
    if (!status?.mood) return resident;
    const chars = [...status.mood];
    if (chars.length <= HEARTBEAT_MOOD_CHARS) return resident;
    const mood = `${chars.slice(0, HEARTBEAT_MOOD_CHARS - 1).join("")}…`;
    return { ...resident, status: { ...status, mood } };
  };
  const shorter = {
    ...note,
    rooms: view.rooms.map((room) => ({ ...room, occupants: room.occupants.map(shortenMood) })),
  };
  if (fits(shorter)) return shorter;
  const withoutDescriptions = { ...shorter, rooms: shorter.rooms.map(({ description: _, ...room }) => room) };
  if (fits(withoutDescriptions)) return withoutDescriptions;
  const { person_statuses: _, ...withoutPersonStatuses } = withoutDescriptions;
  return fits(withoutPersonStatuses) ? withoutPersonStatuses : undefined;
}

function requestError(error: unknown, timedOut: boolean): Error {
  if (timedOut) return new Error("house request timed out");
  const code = error instanceof Error && isObject(error.cause) ? error.cause.code : undefined;
  return new Error(typeof code === "string" && /^[A-Z][A-Z0-9_]{0,63}$/.test(code) ? `house request failed: ${code}` : "house request failed");
}

class SyncRefused extends Error {
  readonly status: number;
  constructor(status: number) {
    super(`house answered HTTP ${status}`);
    this.status = status;
  }
}

async function sync(endpoint: URL, token: string, { body, carry }: SyncInput, stop: AbortSignal) {
  const timeout = AbortSignal.timeout(REQUEST_MS);
  const response = await fetch(endpoint, {
    method: "POST",
    headers: { authorization: `Bearer ${token}`, "content-type": "application/json", [HOUSE_OWNER_WAKE_HEADER]: "1",
      ...(carry === true ? { [HOUSE_REACTIONS_HEADER]: "1", [HOUSE_PERSON_STATUS_HEADER]: "1" } : {}) },
    body: JSON.stringify(body),
    redirect: "manual",
    signal: AbortSignal.any([stop, timeout]),
  }).catch((error: unknown) => { throw requestError(error, timeout.aborted); });
  if (response.status !== 200) {
    await response.body?.cancel().catch(() => {});
    throw new SyncRefused(response.status);
  }
  const result = await response.json().catch((error: unknown) => {
    if (error instanceof SyntaxError) throw new Error("house did not return a sync result");
    throw requestError(error, timeout.aborted);
  }) as HouseConversationSyncResult | null;
  if (result?.protocol !== 3 || typeof result.house?.you !== "string" || !Array.isArray(result.house.rooms) || !Array.isArray(result.house.away) ||
    !Array.isArray(result.pending) || result.pending.length > PENDING_LIMIT ||
    !result.pending.every((pending) => validDelivery(pending, result.house.owner))) {
    throw new Error("house did not return a protocol 3 sync result");
  }
  const outings = result.outing_pending;
  if (outings !== undefined && (!Array.isArray(outings) || result.pending.length + outings.length > PENDING_LIMIT ||
    !outings.every((item) => validOuting(item, result.house)))) {
    throw new Error("house did not return valid outing deliveries");
  }
  const locations = result.location_pending;
  if (locations !== undefined && (!Array.isArray(locations) || result.pending.length + (outings?.length ?? 0) + locations.length > PENDING_LIMIT ||
    !locations.every((item) => validLocation(item, result.house.owner)))) {
    throw new Error("house did not return valid location deliveries");
  }
  const ordinaryCount = result.pending.length + (outings?.length ?? 0) + (locations?.length ?? 0);
  const wake = result.wake_pending;
  if (wake !== undefined && (typeof result.house.owner !== "string" || !isObject(wake) ||
    typeof wake.id !== "string" || !UUID.test(wake.id) ||
    !validUtc(wake.wake_at) || !validUtc(wake.expires_at) || Date.parse(wake.expires_at) > Date.parse(wake.wake_at) ||
    ordinaryCount >= PENDING_LIMIT)) {
    throw new Error("house did not return a valid wake request");
  }
  const reactions: unknown = result.reaction_pending;
  const reactionCount = Array.isArray(reactions) ? reactions.length : 0;
  const statuses: unknown = result.status_pending;
  const available = PENDING_LIMIT - ordinaryCount - Number(wake !== undefined);
  const reaction_pending = carry === true && Array.isArray(reactions) && reactionCount <= available
    ? reactions.filter((item) => validReaction(item, result.house)) : [];
  const status_pending = carry === true && Array.isArray(statuses) && statuses.length <= available - reactionCount
    ? statuses.filter((item) => validPersonStatusDelivery(item, result.house)) : [];
  return { result: { ...result, reaction_pending, status_pending }, photo: response.headers.get(HOUSE_AVATAR_PHOTO_HEADER) === "1",
    catalog: response.headers.get(HOUSE_WARDROBE_CATALOG_HEADER) === "1" };
}

function validUtc(value: unknown): boolean {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z(?![\s\S])/.test(value)) return false;
  const date = new Date(value);
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 19) === value.slice(0, 19);
}

function validPlace(value: unknown): value is HousePlace {
  return isObject(value) && Object.keys(value).length === 2 && typeof value.place === "string" &&
    value.place === value.place.trim() && value.place.length > 0 && value.place.length <= 128 &&
    !/[\p{Cc}\p{Cf}\u2028\u2029]/u.test(value.place) && validUtc(value.measured_at);
}

function validOuting(value: unknown, { owner, you }: HouseView): boolean {
  if (!owner || !isObject(value) || value.stream !== `outing.${owner}` || !EVENT_PATH_SEGMENT.test(value.stream) ||
    value.delivery !== "now" || "joined_owner" in value) return false;
  const { event, answer_via } = value;
  if (!isObject(event) || event.kind !== "speech" || "room" in event || "dm" in event ||
    !isObject(event.outing) || event.outing.owner_id !== owner ||
    typeof event.id !== "string" || !UUID.test(event.id) ||
    !validUtc(event.occurred_at) || !Array.isArray(event.to) || !event.to.every((id) => typeof id === "string") ||
    typeof event.text !== "string" || !validImages(event.images)) return false;
  const { actor } = event;
  if (!isObject(actor) || typeof actor.id !== "string" || typeof actor.name !== "string" ||
    (actor.kind !== "agent" && (actor.kind !== "person" || actor.id !== owner)) ||
    value.owner !== (actor.kind === "person")) return false;
  return event.to.includes(you)
    ? isObject(answer_via) && Object.keys(answer_via).length === 1 && answer_via.tool === "reply"
    : answer_via === undefined;
}

function validLocation(value: unknown, owner: string | null): boolean {
  if (!isObject(value) || Object.keys(value).length !== 4 || value.owner !== true ||
    (value.delivery !== "batch" && value.delivery !== "now")) return false;
  const { event, stream } = value;
  if (!isObject(event) || Object.keys(event).length !== 5 || event.kind !== "location" ||
    typeof event.id !== "string" || !UUID.test(event.id) ||
    !validUtc(event.occurred_at) || !validPlace(event.location)) return false;
  const { actor } = event;
  return isObject(actor) && Object.keys(actor).length === 3 && actor.kind === "person" &&
    typeof actor.id === "string" && actor.id === owner && typeof actor.name === "string" && actor.name.trim() !== "" &&
    typeof stream === "string" && EVENT_PATH_SEGMENT.test(stream) && stream === `dm.location.${actor.id}`;
}

function validActor(value: unknown): value is HouseActor {
  return isObject(value) && Object.keys(value).length === 3 && (value.kind === "agent" || value.kind === "person") &&
    typeof value.id === "string" && value.id !== "" && typeof value.name === "string" && value.name.trim() !== "";
}

function validReaction(value: unknown, { you, owner }: HouseView): value is HouseReactionDelivery {
  if (!isObject(value) || Object.keys(value).length !== 4 || value.delivery !== "carry") return false;
  const { event, stream } = value;
  if (typeof stream !== "string" || !EVENT_PATH_SEGMENT.test(stream) || !isObject(event) || Object.keys(event).length !== 8 ||
    event.kind !== "reaction" || event.added !== true || typeof event.reaction !== "string" || !isEmojiName(event.reaction) ||
    typeof event.id !== "string" || !UUID.test(event.id) || !validUtc(event.occurred_at)) return false;
  const { actor, target } = event;
  if (!validActor(actor) || actor.id === you || value.owner !== (actor.kind === "person" && actor.id === owner) ||
    !isObject(target) || Object.keys(target).length !== 4 || typeof target.id !== "string" || !UUID.test(target.id) ||
    !validUtc(target.occurred_at) || !validActor(target.actor) || target.actor.kind !== "agent" || target.actor.id !== you) return false;
  const { excerpt } = target;
  if (typeof excerpt !== "string" || !excerpt || excerpt.length > 160 || [...excerpt].length > 80 ||
    excerpt !== excerpt.replace(/[\s\p{Cc}]+/gu, " ").trim()) return false;
  if ("room" in event) {
    return isObject(event.room) && Object.keys(event.room).length === 2 && event.room.id === stream &&
      !stream.startsWith("dm.") && !stream.startsWith("outing.") && typeof event.room.name === "string" && event.room.name.trim() !== "";
  }
  if (!owner) return false;
  if ("dm" in event) {
    return isObject(event.dm) && Object.keys(event.dm).length === 2 && event.dm.agent_id === you && event.dm.owner_id === owner &&
      actor.kind === "person" && actor.id === owner && stream.startsWith("dm.") && stream.length > 3 &&
      !stream.startsWith("dm.location.") && !stream.startsWith("dm.status.");
  }
  return isObject(event.outing) && Object.keys(event.outing).length === 1 && event.outing.owner_id === owner &&
    stream === `outing.${owner}` && (actor.kind === "agent" || actor.id === owner);
}

function validPersonStatusDelivery(value: unknown, { owner, rooms, away }: HouseView): value is HousePersonStatusDelivery {
  if (!isObject(value) || Object.keys(value).length !== 4 || value.delivery !== "carry" ||
    (owner !== null && typeof owner !== "string")) return false;
  const { event, stream } = value;
  if (!isObject(event) || Object.keys(event).length !== 6 || event.kind !== "person_status" ||
    typeof event.id !== "string" || !UUID.test(event.id) || !validUtc(event.occurred_at) ||
    (event.changed !== "sleep" && event.changed !== "note")) return false;
  const { actor, status } = event;
  if (!validActor(actor) || actor.kind !== "person" || value.owner !== (actor.id === owner) ||
    stream !== `dm.status.${actor.id}` || !EVENT_PATH_SEGMENT.test(stream) ||
    !isObject(status) || Object.keys(status).length !== 2 ||
    (status.sleep === null ? event.changed === "sleep" : !validPersonSleep(status.sleep)) ||
    (status.note !== null && !validPersonNote(status.note))) return false;
  const isPerson = (resident: HouseActor) => resident?.kind === "person" && resident.id === actor.id;
  return away.some(isPerson) || rooms.some((room) => Array.isArray(room?.occupants) && room.occupants.some(isPerson));
}

function validPersonSleep(value: unknown): boolean {
  if (!isObject(value) || !validUtc(value.since)) return false;
  if (value.state === "awake") return Object.keys(value).length === 2 && !("wake_at" in value);
  return value.state === "asleep" && ("wake_at" in value
    ? Object.keys(value).length === 3 && validUtc(value.wake_at)
    : Object.keys(value).length === 2);
}

function validPersonNote(value: unknown): boolean {
  return isObject(value) && Object.keys(value).length === 2 && validUtc(value.written_at) && typeof value.text === "string" &&
    value.text.length <= 2 * HOUSE_PERSON_STATUS_NOTE_MAX && [...value.text].length <= HOUSE_PERSON_STATUS_NOTE_MAX &&
    /[^\p{White_Space}\p{Cf}]/u.test(value.text) && !/[\p{Cc}\p{Cs}\u2028\u2029\u202a-\u202e\u2066-\u2069]/u.test(value.text);
}

function validDelivery(pending: HouseConversationDelivery, owner: string | null): boolean {
  const event = pending?.event;
  if (!isObject(event) || "outing" in event || typeof event.id !== "string" || !event.id ||
    typeof event.actor?.id !== "string" || typeof event.actor.name !== "string" || !["agent", "person"].includes(event.actor.kind) ||
    typeof pending.stream !== "string" || !EVENT_PATH_SEGMENT.test(pending.stream) ||
    typeof pending.owner !== "boolean" || !["now", "batch"].includes(pending.delivery)) return false;
  if (pending.joined_owner !== undefined && (pending.joined_owner !== true || event.kind !== "enter" || !("room" in event) ||
    event.actor.kind !== "person" || event.actor.id !== owner || !pending.owner || pending.delivery !== "now" ||
    pending.answer_via !== undefined)) return false;
  if ("room" in event) {
    if (typeof event.room?.name !== "string" || typeof event.room.id !== "string") return false;
    if (event.kind === "enter" || event.kind === "leave") return true;
    if (event.kind !== "speech" || !Array.isArray(event.to) || !event.to.every((id) => typeof id === "string")) return false;
  } else if (typeof event.dm?.agent_id !== "string" || typeof event.dm.owner_id !== "string") return false;
  return event.kind === "speech" && typeof event.text === "string" &&
    validImages(event.images);
}

function validImages(images: unknown): boolean {
  return images === undefined || (Array.isArray(images) && images.length <= REPLY_IMAGES_MAX && images.every(validImage));
}

function validImage(image: HouseImage): boolean {
  return typeof image?.id === "string" && image.id !== "" && image.id !== "." && image.id !== ".." &&
    typeof image.name === "string" && HOUSE_ATTACHMENT_TYPES.includes(image.mime_type) &&
    Number.isSafeInteger(image.size) && image.size > 0 && image.size <= REPLY_IMAGE_MAX_BYTES;
}

async function downloadImage(endpoint: URL, token: string, image: HouseImage, stop: AbortSignal): Promise<IntakeFile> {
  const url = new URL(`/v1/agent/images/${encodeURIComponent(image.id)}`, endpoint);
  const deadline = new AbortController();
  const signal = AbortSignal.any([stop, deadline.signal]);
  const headerTimer = setTimeout(() => deadline.abort(), REQUEST_MS);
  const response = await fetch(url, {
    method: "GET",
    headers: { authorization: `Bearer ${token}` },
    redirect: "manual",
    signal,
  }).catch((error: unknown) => { throw requestError(error, deadline.signal.aborted); })
    .finally(() => clearTimeout(headerTimer));
  if (response.status !== 200 || !response.body || response.headers.get("content-type") !== image.mime_type) {
    await response.body?.cancel().catch(() => {});
    throw new Error(`invalid house image response (HTTP ${response.status})`);
  }

  const reader = response.body.getReader();
  const data = new Uint8Array(image.size);
  const bodyMs = REQUEST_MS + 1_000 * Math.ceil(image.size / (1024 * 1024));
  const bodyTimer = setTimeout(() => deadline.abort(), bodyMs);
  let offset = 0;
  try {
    for (;;) {
      const part = await reader.read();
      if (part.done) break;
      if (offset + part.value.length > data.length) throw new Error("house image size did not match the delivery");
      data.set(part.value, offset);
      offset += part.value.length;
    }
    if (offset !== data.length) throw new Error("house image size did not match the delivery");
  } catch (error) {
    if (deadline.signal.aborted) throw new Error("house image body timed out");
    throw error;
  } finally {
    clearTimeout(bodyTimer);
    await reader.cancel().catch(() => {});
  }
  return { name: image.id, type: image.mime_type, data };
}

function describePersonStatus({ actor, changed, status, occurred_at }: HousePersonStatusDeliveryEvent): string {
  if (changed === "sleep") {
    const { state, since, wake_at } = status.sleep;
    return `${actor.name} is ${state} since ${since}${wake_at ? ` (wake planned at ${wake_at})` : ""}`;
  }
  return status.note
    ? `${actor.name} set a status note (${occurred_at}): ${JSON.stringify(status.note.text)}`
    : `${actor.name} cleared their status note (${occurred_at})`;
}

function envelope(pending: HouseConversationDelivery | HouseOutingDelivery | HouseLocationDelivery | HouseReactionDelivery | HousePersonStatusDelivery): PluginEvent {
  const { event, stream, owner, delivery } = pending;
  const { actor } = event;
  const marks = [`${actor.kind} ${actor.id}`];
  if (owner) marks.push("owner");
  if (event.kind === "speech" && "to" in event && event.to.length > 0) {
    const list = event.to.join(", ");
    marks.push(`to ${list.length <= 72 ? list : `${event.to[0]} +${event.to.length - 1} more`}`);
  }
  const joinedOwner = "joined_owner" in pending && pending.joined_owner === true;
  let description: string;
  if (event.kind === "reaction") {
    const where = event.room ? `in ${event.room.name}` : event.dm ? "in a direct conversation" : "in the outing";
    description = `${actor.name} reacted :${event.reaction}: to your speech ${where} (${event.target.occurred_at}): ${JSON.stringify(event.target.excerpt)}`;
  } else if (event.kind === "person_status") {
    description = describePersonStatus(event);
  } else if (event.kind === "enter" && joinedOwner) {
    description = `You entered ${event.room.name} with ${actor.name}`;
  } else if (event.kind === "location") {
    const { place, measured_at } = event.location;
    const who = delivery === "now" ? `You are with ${actor.name}` : `${actor.name} is`;
    description = `${who} at ${place} (measured ${measured_at})`;
  } else if ("outing" in event) {
    description = `${actor.name} spoke in the outing`;
  } else {
    const action = !("room" in event) ? "spoke directly to you" : event.kind === "speech" ? `spoke in ${event.room.name}` :
      event.kind === "enter" ? `entered ${event.room.name}` : `left ${event.room.name}`;
    description = `${actor.name} ${action}`;
  }
  const summary = `[${marks.join(", ")}] ${description}`;
  const common = {
    id: event.id,
    occurred_at: event.occurred_at,
    stream,
    summary: summaryLine(summary.replace(/[\u2028\u2029]+/g, " ")),
    payload: { ...event, owner, ...(joinedOwner ? { joined_owner: true } : {}) },
  };
  return pending.delivery === "carry" ? { ...common, delivery: pending.delivery } : {
    ...common, delivery: pending.delivery,
    ...("answer_via" in pending && pending.answer_via?.tool === "reply" ? { answer_via: { tool: "reply" } } : {}),
  };
}
