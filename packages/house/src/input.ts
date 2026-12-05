import {
  FRAMINGS, HOUSE_CAMERA_SHOT_MAX, HOUSE_EXPRESSIONS, HOUSE_OPTIONAL_EVENTS, HOUSE_PERSON_STATUS_NOTE_MAX, HOUSE_REPLY_TEXT_MAX, HOUSE_STANDING_IMAGE_MAX_BYTES,
  HOUSE_STOCK_ORDER_COUNT_MAX, REPLY_IMAGE_MAX_BYTES, REPLY_IMAGES_MAX,
  WARDROBE_ID, WARDROBE_NAME_MAX, WARDROBE_NAMED_POSES_MAX, WARDROBE_OUTFITS_MAX, WARDROBE_POSES_MAX, WARDROBE_SAMPLE_MAX_BYTES,
  type HouseAgentStatus, type HouseApnsRegistrationRequest, type HouseAppTokenRequest, type HouseConversationViewRequest, type HouseExpression, type HouseImage,
  type Framed, type Framing, type HouseCameraShot, type HouseCameraViewRequest, type HouseLocationUpload, type HouseOutfitChange,
  type HousePhotoStatus, type HouseReactRequest, type HouseReadRequest, type HouseStockLabel, type HouseStockOrderDraft, type HouseStockProgress,
  type HouseStockProgressWithOrders, type HouseStockTarget, type HouseSync, type HouseWardrobeCatalog, type HouseWardrobeView,
  type OutfitRef, type PoseMoods,
} from "@penelope/contract";
import { isEmojiName } from "@penelope/contract/emoji-names";

import { publicKeyOf } from "./apns.ts";
import type { PersonStatusChange } from "./person-status.ts";
import { standingWebp } from "./standing-webp.ts";

export type ImageInput = Pick<HouseImage, "name" | "mime_type"> & { data: Buffer };
export type MessageInput = { text: string; expression?: HouseExpression; images: ImageInput[] };
export type SpeechInput = MessageInput & { to: string[] };
export type ReplyInput = MessageInput & { to: unknown };
export type SyncInput = HouseSync & { ack: string[] };
export type LocationInput = Omit<HouseLocationUpload, "measured_at"> & { measured_ms: number };
type StandingImageInput = { bytes: Buffer; width: number; height: number };
export type StockUpload = HouseStockLabel & Framed<StandingImageInput> & { replaces?: string; order_id?: string };

export const PENDING_LIMIT = 50;

export class InvalidInput extends Error {}
export class BodyTooLarge extends Error {}

export function wantsOutfit(query: URLSearchParams): boolean {
  const requested = query.getAll("events");
  if (requested.length === 0) return false;
  if (requested.length === 1 && requested[0] === HOUSE_OPTIONAL_EVENTS[0]) return true;
  throw new InvalidInput("unsupported optional events");
}

export function object(value: unknown, label: string, keys: readonly string[]): Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) throw new InvalidInput(`${label} must be an object`);
  const record = value as Record<string, unknown>;
  if (Object.keys(record).some((key) => !keys.includes(key))) throw new InvalidInput(`${label} has an unknown field`);
  return record;
}

export function string(value: unknown, label: string, max = Infinity): string {
  if (typeof value !== "string" || value.trim() === "" || value.length > max) {
    throw new InvalidInput(`${label} must be a non-blank string${max === Infinity ? "" : ` up to ${max} characters`}`);
  }
  return value;
}

export function array(value: unknown, label: string, max = Infinity): unknown[] {
  if (!Array.isArray(value) || value.length > max) throw new InvalidInput(`${label} must be an array${max === Infinity ? "" : ` of at most ${max} items`}`);
  return value;
}

const ID = /^[a-z0-9_-][a-z0-9._-]{0,63}$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}(?![\s\S])/;
const UUID_V4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}(?![\s\S])/;
const UUID_V7 = /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}(?![\s\S])/;
const TIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?(Z|[+-]\d{2}:\d{2})$/;

export function residentId(value: unknown, label: string): string {
  const id = string(value, label);
  if (!ID.test(id)) throw new InvalidInput(`${label} is not a resident ID`);
  return id;
}

const MESSAGE_KEYS = ["text", "expression", "images"];
const SPEECH_KEYS = [...MESSAGE_KEYS, "to"];
const BASE64 = /^[A-Za-z0-9+/]*={0,2}(?![\s\S])/;
const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const JPEG = Buffer.from([0xff, 0xd8, 0xff]);

function imageOf(value: unknown, index: number, pdf: boolean): ImageInput {
  const label = `images[${index}]`;
  const { name, data } = object(value, label, ["name", "data"]);
  const filename = string(name, `${label}.name`, 255);
  if (filename === "." || filename === ".." || /[\\/\u0000-\u001f\u007f]/.test(filename)) {
    throw new InvalidInput(`${label}.name must be a file name without a directory`);
  }
  if (typeof data !== "string" || data.length % 4 !== 0) throw new InvalidInput(`${label}.data must be base64`);
  const padding = data.endsWith("==") ? 2 : Number(data.endsWith("="));
  if (data.length / 4 * 3 - padding > REPLY_IMAGE_MAX_BYTES) throw new InvalidInput(`${label} exceeds 10 MiB`);
  if (!BASE64.test(data)) throw new InvalidInput(`${label}.data must be base64`);
  const bytes = Buffer.from(data, "base64");
  if (bytes.subarray(0, 8).equals(PNG)) return { name: filename, data: bytes, mime_type: "image/png" };
  if (bytes.subarray(0, 3).equals(JPEG)) return { name: filename, data: bytes, mime_type: "image/jpeg" };
  const head = bytes.toString("latin1", 0, 6);
  if (head === "GIF87a" || head === "GIF89a") return { name: filename, data: bytes, mime_type: "image/gif" };
  if (head.startsWith("RIFF") && bytes.toString("latin1", 8, 12) === "WEBP") return { name: filename, data: bytes, mime_type: "image/webp" };
  if (pdf && head.startsWith("%PDF-")) return { name: filename, data: bytes, mime_type: "application/pdf" };
  throw new InvalidInput(`${label} is not a PNG, JPEG, GIF or WebP image${pdf ? " or a PDF" : ""}`);
}

/** A person's speech may carry PDFs too; an agent's reply only images (ADR-0101). */
function mediaOf(fields: Record<string, unknown>, pdf = false): Omit<MessageInput, "text"> {
  const expression = HOUSE_EXPRESSIONS.find((candidate) => candidate === fields.expression);
  return {
    ...(expression === undefined ? {} : { expression }),
    images: fields.images === undefined ? [] : array(fields.images, "images", REPLY_IMAGES_MAX).map((image, index) => imageOf(image, index, pdf)),
  };
}

export function reactionOf(value: unknown): HouseReactRequest {
  const { id, emoji, remove } = object(value, "reaction", ["id", "emoji", "remove"]);
  const speechId = matching(id, "speech ID", UUID);
  if (typeof emoji !== "string" || !isEmojiName(emoji)) throw new InvalidInput("unknown-emoji");
  if (remove !== undefined && typeof remove !== "boolean") throw new InvalidInput("remove must be a boolean");
  return { id: speechId, emoji, remove };
}

export function pathReactionOf(id: string, segment: string, remove: boolean): HouseReactRequest {
  let emoji: string;
  try {
    emoji = decodeURIComponent(segment);
  } catch {
    throw new InvalidInput("invalid emoji path encoding");
  }
  return reactionOf({ id, emoji, remove });
}

export function readOf(value: unknown): HouseReadRequest {
  const { through } = object(value, "read", ["through"]);
  return { through: string(through, "through") };
}

export function messageOf(value: unknown): MessageInput {
  const fields = object(value, "message", MESSAGE_KEYS);
  return { text: string(fields.text, "text", 4000), ...mediaOf(fields, true) };
}

export function conversationViewOf(value: unknown): HouseConversationViewRequest["conversation"] {
  const { conversation } = object(value, "view", ["conversation"]);
  if (conversation === null) return null;
  const fields = object(conversation, "conversation", ["kind", "room_id", "agent_id"]);
  if (fields.kind === "room" && !Object.hasOwn(fields, "agent_id")) {
    return { kind: "room", room_id: string(fields.room_id, "conversation.room_id") };
  }
  if (fields.kind === "dm" && !Object.hasOwn(fields, "room_id")) {
    return { kind: "dm", agent_id: string(fields.agent_id, "conversation.agent_id") };
  }
  if (fields.kind === "outing" && !Object.hasOwn(fields, "room_id") && !Object.hasOwn(fields, "agent_id")) return { kind: "outing" };
  throw new InvalidInput("invalid conversation");
}

export function apnsRegistrationOf(value: unknown): HouseApnsRegistrationRequest {
  const { device_token, environment, public_key } = object(value, "APNs registration", ["device_token", "environment", "public_key"]);
  if (typeof device_token !== "string" || !/^(?:[a-fA-F0-9]{2}){1,256}(?![\s\S])/.test(device_token) ||
      (environment !== "sandbox" && environment !== "production") ||
      typeof public_key !== "string" || !publicKeyOf(public_key)) {
    throw new InvalidInput("invalid-apns-registration");
  }
  return { device_token: device_token.toLowerCase(), environment, public_key };
}

const CALENDAR_TIME = /^\d{4}-\d{2}-\d{2}T(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})(?![\s\S])/i;
const LOCATION_FUTURE_MS = 5 * 60_000;

function calendarTimeOf(value: unknown): number {
  if (typeof value !== "string" || !CALENDAR_TIME.test(value)) return NaN;
  // Date.parse accepts dates such as February 30; check the calendar date before applying the offset.
  const date = value.slice(0, 10);
  const midnight = new Date(`${date}T00:00:00Z`);
  return Number.isFinite(midnight.getTime()) && midnight.toISOString().startsWith(`${date}T`) ? Date.parse(value) : NaN;
}

export function locationOf(value: unknown, now: number): LocationInput {
  const { place, latitude, longitude, accuracy_m, measured_at } = object(value, "location", ["place", "latitude", "longitude", "accuracy_m", "measured_at"]);
  const name = typeof place === "string" ? place.trim() : "";
  if (typeof place !== "string" || name.length === 0 || name.length > 128 || /[\p{Cc}\p{Cf}\u2028\u2029]/u.test(place) ||
      typeof latitude !== "number" || !Number.isFinite(latitude) || latitude < -90 || latitude > 90 ||
      typeof longitude !== "number" || !Number.isFinite(longitude) || longitude < -180 || longitude > 180 ||
      typeof accuracy_m !== "number" || !Number.isFinite(accuracy_m) || accuracy_m < 0) throw new InvalidInput("invalid-location");
  const measured = calendarTimeOf(measured_at);
  if (!Number.isFinite(measured) || measured > now + LOCATION_FUTURE_MS) throw new InvalidInput("invalid-location");
  return { place: name, latitude, longitude, accuracy_m, measured_ms: Math.min(measured, now) };
}

export function appTokenOf(value: unknown): HouseAppTokenRequest {
  const { code, code_verifier, device_name } = object(value, "app token request", ["code", "code_verifier", "device_name"]);
  if (typeof code !== "string") throw new InvalidInput("code must be a string");
  if (typeof code_verifier !== "string" || !/^[A-Za-z0-9._~-]{43,128}$/.test(code_verifier)) {
    throw new InvalidInput("invalid code_verifier");
  }
  const rawName = string(device_name, "device_name");
  const name = rawName.trim();
  if ([...name].length > 100 || /[\p{Cc}\p{Cf}]/u.test(rawName)) throw new InvalidInput("invalid device_name");
  return { code, code_verifier, device_name: name };
}

export function toOf(value: unknown): string[] {
  return [...new Set(array(value === undefined ? [] : value, "to", 50).map((id) => residentId(id, "to item")))];
}

export function speechOf(value: unknown, legacy = false): SpeechInput {
  const fields = object(value, "speech", legacy ? ["text", "to"] : SPEECH_KEYS);
  return { text: string(fields.text, "text", 4000), ...mediaOf(fields, !legacy), to: toOf(fields.to) };
}

export function replyOf(value: unknown): ReplyInput {
  const fields = object(value, "reply", SPEECH_KEYS);
  const { text, to } = fields;
  if (typeof text !== "string" || text.length > HOUSE_REPLY_TEXT_MAX) {
    throw new InvalidInput(`text must be a string up to ${HOUSE_REPLY_TEXT_MAX} characters`);
  }
  const media = mediaOf(fields);
  if (text.trim() === "" && media.images.length === 0) throw new InvalidInput("reply must have text or an image");
  return { text, to, ...media };
}

const LAST_RFC3339_UTC_MS = Date.parse("9999-12-31T23:59:59.999Z");

export function personStatusChangeOf(field: "sleep" | "note", value: unknown, now: number): PersonStatusChange {
  if (field === "note") {
    const { text } = object(value, "note", ["text"]);
    if (text !== null && (typeof text !== "string" || [...text].length > HOUSE_PERSON_STATUS_NOTE_MAX ||
        !/[^\p{White_Space}\p{Cf}]/u.test(text) || /[\p{Cc}\p{Cs}\u2028\u2029\u202a-\u202e\u2066-\u2069]/u.test(text))) {
      throw new InvalidInput("invalid status note");
    }
    return { changed: "note", text };
  }
  const { state, wake_at } = object(value, "sleep", ["state", "wake_at"]);
  if (state === "awake" && wake_at === undefined) return { changed: "sleep", state };
  if (state === "asleep") {
    if (wake_at === undefined) return { changed: "sleep", state };
    const wake_ms = calendarTimeOf(wake_at);
    if (wake_ms > now && wake_ms <= LAST_RFC3339_UTC_MS) return { changed: "sleep", state, wake_ms };
  }
  throw new InvalidInput("sleep must be awake without wake_at, or asleep with an optional future RFC 3339 wake_at");
}

export function wakeTimeOf(value: unknown): number {
  const { wake_at } = object(value, "wake", ["wake_at"]);
  if (typeof wake_at !== "string" || !TIME.test(wake_at) || !Number.isFinite(Date.parse(wake_at))) {
    throw new InvalidInput("wake_at must be an RFC 3339 time");
  }
  return Date.parse(wake_at);
}

function sleepOf(value: unknown): HouseAgentStatus["sleep"] {
  const { state, wake_at } = object(value, "status.sleep", ["state", "wake_at"]);
  if (state === "awake" && wake_at === undefined) return { state };
  if ((state === "falling_asleep" || state === "asleep") && typeof wake_at === "string" && TIME.test(wake_at) && Number.isFinite(Date.parse(wake_at))) {
    return { state, wake_at };
  }
  throw new InvalidInput("status.sleep must be awake without wake_at, or falling_asleep or asleep with an RFC 3339 wake_at");
}

const SHA256 = /^[a-f0-9]{64}(?![\s\S])/;
const GIT_TREE = /^(?:[a-f0-9]{40}|[a-f0-9]{64})(?![\s\S])/;
const OUTFIT_CONTEXT = /^[A-Za-z0-9_-]{1,64}(?![\s\S])/;
const UTC_TIME = /^\d{4}-\d{2}-\d{2}T(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:\.\d+)?(?:Z|\+00:00)(?![\s\S])/;

function matching(value: unknown, label: string, pattern: RegExp): string {
  if (typeof value !== "string" || !pattern.test(value)) throw new InvalidInput(`invalid ${label}`);
  return value;
}

export function pictureIdOf(value: unknown): string {
  return matching(value, "picture ID", UUID_V7);
}

export function cameraViewOf(value: unknown): HouseCameraViewRequest {
  const { conversation: raw, view_id, waiting } = object(value, "camera view", ["conversation", "view_id", "waiting"]);
  const conversation = conversationViewOf({ conversation: raw });
  if (conversation === null) {
    if (view_id !== undefined || waiting !== undefined) throw new InvalidInput("invalid camera close");
    return { conversation };
  }
  return {
    conversation, view_id: matching(view_id, "view ID", UUID),
    waiting: waiting === undefined ? [] : array(waiting, "waiting poses", WARDROBE_NAMED_POSES_MAX).map((item) => {
      const { agent_id, pose_id } = object(item, "waiting pose", ["agent_id", "pose_id"]);
      return { agent_id: residentId(agent_id, "agent ID"), pose_id: matching(pose_id, "pose ID", WARDROBE_ID) };
    }),
  };
}

export function cameraShotOf(value: unknown): HouseCameraShot {
  const { pictures } = object(value, "camera shot", ["pictures"]);
  const refs = array(pictures, "pictures", HOUSE_CAMERA_SHOT_MAX).map((item) => {
    const { agent_id, picture_id } = object(item, "shot picture", ["agent_id", "picture_id"]);
    return { agent_id: residentId(agent_id, "agent ID"), picture_id: pictureIdOf(picture_id) };
  });
  if (!refs.length) throw new InvalidInput("a shot must contain a picture");
  return { pictures: refs };
}

export function framingOf(query: URLSearchParams): Framing {
  const values = query.getAll("framing");
  const framing = FRAMINGS.find((frame) => frame === values[0]);
  if (values.length !== 1 || framing === undefined) throw new InvalidInput("invalid framing");
  return framing;
}

function standingImageOf(value: unknown): StandingImageInput {
  if (typeof value !== "string" || value.length > Math.ceil(HOUSE_STANDING_IMAGE_MAX_BYTES / 3) * 4 || value.length % 4 !== 0 || !BASE64.test(value)) {
    throw new InvalidInput("invalid standing-image base64 or size");
  }
  const bytes = Buffer.from(value, "base64");
  const dimensions = standingWebp(bytes);
  if (!dimensions || bytes.toString("base64") !== value) throw new InvalidInput("standing image must be a transparent WebP within the size limits");
  return { ...dimensions, bytes };
}

export function stockUploadOf(value: unknown): StockUpload {
  const { outfit_id, pose, face, slot, source, replaces, full_only, images, order_id } = object(value, "picture", [
    "outfit_id", "pose", "face", "slot", "source", "replaces", "full_only", "images", "order_id",
  ]);
  if (slot !== "pool" && slot !== "named") throw new InvalidInput("invalid slot");
  const { figure, outfit, pose: poseDigest, face: sourceFace } = object(source, "source", ["figure", "outfit", "pose", "face"]);
  const label: HouseStockLabel = {
    outfit_id: matching(outfit_id, "outfit ID", WARDROBE_ID), pose: outfitRef(object(pose, "pose", ["id", "name"])),
    face: face === null ? null : expressionOf(face), slot,
    source: { figure: matching(figure, "figure digest", SHA256), outfit: matching(outfit, "outfit digest", SHA256),
      pose: matching(poseDigest, "pose digest", SHA256), face: sourceFace === null ? null : expressionOf(sourceFace) },
  };
  const options = { ...(replaces === undefined ? {} : { replaces: pictureIdOf(replaces) }),
    ...(order_id === undefined ? {} : { order_id: stockOrderIdOf(order_id) }) };
  const fullOnly = bool(full_only, "full_only");
  const { full, knee, bust } = object(images, "images", fullOnly ? ["full"] : FRAMINGS);
  const fullImage = standingImageOf(full);
  return fullOnly ? { ...label, ...options, full_only: true, images: { full: fullImage } }
    : { ...label, ...options, full_only: false, images: { full: fullImage, knee: standingImageOf(knee), bust: standingImageOf(bust) } };
}

export function stockOrderIdOf(value: unknown): string {
  return matching(value, "order ID", UUID_V4);
}

export function stockOrderOf(value: unknown): HouseStockOrderDraft {
  const { outfit_id, face, pose_id, count } = object(value, "stock order", ["outfit_id", "face", "pose_id", "count"]);
  if (typeof count !== "number" || !Number.isInteger(count) || count < 1 || count > HOUSE_STOCK_ORDER_COUNT_MAX) {
    throw new InvalidInput("invalid order count");
  }
  const outfit = matching(outfit_id, "outfit ID", WARDROBE_ID);
  if (face === null) return { outfit_id: outfit, face, pose_id: matching(pose_id, "pose ID", WARDROBE_ID), count };
  return { outfit_id: outfit, face: expressionOf(face), count,
    ...(pose_id === undefined ? {} : { pose_id: matching(pose_id, "pose ID", WARDROBE_ID) }) };
}

function stockTargetOf(value: unknown): HouseStockTarget {
  const { slot, face, pose_id } = object(value, "progress target", ["slot", "face", "pose_id"]);
  if (slot === "pool" && pose_id === undefined) return { slot, face: expressionOf(face) };
  if (slot === "named" && face === undefined) return { slot, pose_id: matching(pose_id, "pose ID", WARDROBE_ID) };
  throw new InvalidInput("invalid progress target");
}

function stockProgressItemsOf<T>(value: unknown, targetOf: (value: unknown) => T) {
  return array(value, "progress items", 64).map((item) => {
    const { state, target, eta_seconds } = object(item, "progress item", ["state", "target", "eta_seconds"]);
    if (state !== "queued" && state !== "drawing" && state !== "failed") throw new InvalidInput("invalid progress item state");
    if (eta_seconds !== undefined && (typeof eta_seconds !== "number" || !Number.isSafeInteger(eta_seconds) || eta_seconds < 0)) {
      throw new InvalidInput("invalid progress ETA");
    }
    return { state, target: targetOf(target), ...(eta_seconds === undefined ? {} : { eta_seconds }) } as const;
  });
}

export function stockProgressOf(value: unknown): HouseStockProgress | HouseStockProgressWithOrders {
  const { state, items, targets, avatar_revision, mood_face } = object(value, "progress", ["state", "items", "targets", "avatar_revision", "mood_face"]);
  if (state !== "idle" && state !== "working" && state !== "unavailable") throw new InvalidInput("invalid progress state");
  if (targets === undefined && avatar_revision === undefined && mood_face === undefined) {
    return { state, items: stockProgressItemsOf(items, stockTargetOf) };
  }
  const counts = object(targets, "progress targets", ["current_mood", "other_moods", "named"]);
  const countOf = (key: string) => {
    const count = counts[key];
    if (typeof count !== "number" || !Number.isSafeInteger(count) || count < 0) throw new InvalidInput(`invalid progress target count: ${key}`);
    return count;
  };
  const parsed = stockProgressItemsOf(items, (value) => {
    const fields = object(value, "progress target", ["slot", "face", "pose_id", "order_id"]);
    if (fields.slot !== "order") return stockTargetOf(fields);
    const { order_id } = object(fields, "order target", ["slot", "order_id"]);
    return { slot: "order", order_id: stockOrderIdOf(order_id) } as const;
  });
  if (new Set(parsed.map(({ target }) => JSON.stringify(target))).size !== parsed.length) throw new InvalidInput("duplicate progress target");
  return { state, items: parsed, avatar_revision: avatar_revision === null ? null : matching(avatar_revision, "avatar revision", GIT_TREE),
    mood_face: expressionOf(mood_face), targets: { current_mood: countOf("current_mood"), other_moods: countOf("other_moods"), named: countOf("named") } };
}

export function stockWaitOf(query: URLSearchParams): { after: number | undefined; waitMs: number } {
  const unsigned = (key: string) => {
    const value = query.get(key);
    if (value === null) return;
    if (!/^[0-9]+(?![\s\S])/.test(value) || !Number.isSafeInteger(Number(value))) throw new InvalidInput(`invalid ${key}`);
    return Number(value);
  };
  return { after: unsigned("after"), waitMs: Math.min(unsigned("wait") ?? 25, 25) * 1000 };
}

export function sampleHashOf(value: unknown): string {
  return matching(value, "sample SHA-256", SHA256);
}

export function sampleBytesOf(value: unknown): Buffer {
  const { data } = object(value, "sample", ["data"]);
  if (typeof data !== "string" || data.length % 4 !== 0 || !BASE64.test(data)) throw new InvalidInput("invalid sample base64");
  const bytes = Buffer.from(data, "base64");
  if (bytes.byteLength > WARDROBE_SAMPLE_MAX_BYTES) throw new BodyTooLarge();
  if (bytes.toString("base64") !== data || bytes.toString("latin1", 0, 4) !== "RIFF" || bytes.toString("latin1", 8, 12) !== "WEBP" ) {
    throw new InvalidInput("sample must be a base64 WebP");
  }
  return bytes;
}

function outfitRef({ id, name }: Record<string, unknown>): OutfitRef {
  const label = string(name, "name");
  if ([...label].length > WARDROBE_NAME_MAX) throw new InvalidInput("name is too long");
  return { id: matching(id, "wardrobe ID", WARDROBE_ID), name: label };
}

export function wardrobeCatalogOf(value: unknown): HouseWardrobeCatalog {
  const { avatar_revision, outfits, poses } = object(value, "wardrobe catalog", ["avatar_revision", "outfits", "poses"]);
  const outfitRefs = array(outfits, "catalog outfits", WARDROBE_OUTFITS_MAX).map((item) => {
    const { id, name, sample } = object(item, "catalog outfit", ["id", "name", "sample"]);
    return { ...outfitRef({ id, name }), ...(sample === undefined ? {} : { sample: sampleHashOf(sample) }) };
  });
  const poseRefs = array(poses, "catalog poses", WARDROBE_POSES_MAX).map((item) => outfitRef(object(item, "catalog pose", ["id", "name"])));
  for (const refs of [outfitRefs, poseRefs]) {
    if (new Set(refs.map(({ id }) => id)).size !== refs.length) throw new InvalidInput("duplicate catalog ID");
  }
  return { avatar_revision: matching(avatar_revision, "avatar revision", GIT_TREE), outfits: outfitRefs, poses: poseRefs };
}

function expressionOf(value: unknown): HouseExpression {
  const face = HOUSE_EXPRESSIONS.find((expression) => expression === value);
  if (face === undefined) throw new InvalidInput("invalid face");
  return face;
}

function poseMoods({ moods, faceless }: Record<string, unknown>): PoseMoods {
  if (faceless === true && moods === undefined) return { faceless };
  if (faceless !== undefined && faceless !== false) throw new InvalidInput("invalid faceless pose");
  if (moods === undefined) return {};
  const [first, ...rest] = [...new Set(array(moods, "moods", HOUSE_EXPRESSIONS.length).map(expressionOf))];
  if (first === undefined) throw new InvalidInput("pose moods must not be empty");
  return { moods: [first, ...rest] };
}

function bool(value: unknown, label: string): boolean {
  if (typeof value !== "boolean") throw new InvalidInput(`${label} must be a boolean`);
  return value;
}

function wardrobeMap<T>(value: unknown, label: string, max: number, parse: (value: unknown) => T): Record<string, T> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) throw new InvalidInput(`${label} must be an object`);
  const entries = Object.entries(value);
  if (entries.length > max) throw new InvalidInput(`${label} has too many entries`);
  return Object.fromEntries(entries.map(([id, item]) => [matching(id, "wardrobe ID", WARDROBE_ID), parse(item)]));
}

function wardrobeOf(value: unknown, outfit: OutfitRef | null): HouseWardrobeView {
  const { outfit_sample, named_poses, source } = object(value, "wardrobe_view", ["outfit_sample", "named_poses", "source"]);
  const { figure, outfits, poses } = object(source, "wardrobe_view.source", ["figure", "outfits", "poses"]);
  const outfitSources = wardrobeMap(outfits, "outfit sources", WARDROBE_OUTFITS_MAX, (item) => matching(item, "outfit digest", SHA256));
  const poseSources = wardrobeMap(poses, "pose sources", WARDROBE_POSES_MAX, (item) => {
    const fields = object(item, "pose source", ["digest", "named", "full_only", "moods", "faceless"]);
    return { digest: matching(fields.digest, "pose digest", SHA256), named: bool(fields.named, "named"), full_only: bool(fields.full_only, "full_only"), ...poseMoods(fields) };
  });
  if (outfit ? !Object.hasOwn(outfitSources, outfit.id) : outfit_sample !== undefined) throw new InvalidInput("wardrobe view disagrees with outfit");
  const named = new Set(Object.entries(poseSources).filter(([, pose]) => pose.named).map(([id]) => id));
  const namedPoses = array(named_poses, "named_poses", WARDROBE_NAMED_POSES_MAX).map((item) => {
    const fields = object(item, "named pose", ["id", "name", "full_only", "moods", "faceless", "sample"]);
    const ref = outfitRef(fields);
    const full_only = bool(fields.full_only, "full_only");
    const moods = poseMoods(fields);
    const input = poseSources[ref.id];
    if (!named.delete(ref.id) || !input || full_only !== input.full_only || moods.faceless !== input.faceless ||
        (moods.moods?.length !== input.moods?.length) || moods.moods?.some((face) => !input.moods?.includes(face))) {
      throw new InvalidInput("named pose disagrees with source");
    }
    return { ...ref, full_only, ...moods, ...(fields.sample === undefined ? {} : { sample: sampleHashOf(fields.sample) }) };
  });
  if (named.size !== 0) throw new InvalidInput("missing named pose");
  return {
    ...(outfit_sample === undefined ? {} : { outfit_sample: sampleHashOf(outfit_sample) }), named_poses: namedPoses,
    source: { figure: matching(figure, "figure digest", SHA256), outfits: outfitSources, poses: poseSources },
  };
}

function photoStatusOf({ outfit, avatar_revision, wardrobe_view }: Record<string, unknown>): HousePhotoStatus | undefined {
  if (outfit === undefined && avatar_revision === undefined && wardrobe_view === undefined) return;
  const current = outfit === null ? null : outfitRef(object(outfit, "outfit", ["id", "name"]));
  if (wardrobe_view === null) {
    return { outfit: current, avatar_revision: avatar_revision === null ? null : matching(avatar_revision, "avatar revision", GIT_TREE), wardrobe_view };
  }
  return { outfit: current, avatar_revision: matching(avatar_revision, "avatar revision", GIT_TREE), wardrobe_view: wardrobeOf(wardrobe_view, current) };
}

function outfitChangeOf(value: unknown): HouseOutfitChange {
  const { id, occurred_at, outfit, context } = object(value, "outfit change", ["id", "occurred_at", "outfit", "context"]);
  const at = matching(occurred_at, "outfit change time", UTC_TIME);
  const day = at.slice(0, 10);
  const midnight = new Date(`${day}T00:00:00Z`);
  if (!Number.isFinite(Date.parse(at)) || !Number.isFinite(midnight.getTime()) || !midnight.toISOString().startsWith(`${day}T`)) {
    throw new InvalidInput("invalid outfit change time");
  }
  return {
    id: matching(id, "outfit change ID", UUID), occurred_at: at, outfit: outfitRef(object(outfit, "outfit", ["id", "name"])),
    ...(context === undefined ? {} : { context: matching(context, "outfit context", OUTFIT_CONTEXT) }),
  };
}

export function syncOf(value: unknown): SyncInput {
  const { status, ack, protocol, outfit_changes } = object(value, "sync", ["status", "ack", "protocol", "outfit_changes"]);
  if (protocol !== undefined && protocol !== 2 && protocol !== 3) throw new InvalidInput("unsupported sync protocol");
  const baseKeys = ["sleep", "mood", "sleepiness", "activity"];
  const fields = object(status, "status", protocol === 3 ? [...baseKeys, "mood_face", "outfit", "avatar_revision", "wardrobe_view"] : baseKeys);
  const { sleep, mood, sleepiness, activity, mood_face } = fields;
  if (protocol !== 3 && outfit_changes !== undefined) throw new InvalidInput("outfit changes require protocol 3");
  if (activity !== undefined && activity !== "idle" && activity !== "thinking" && activity !== "tool") {
    throw new InvalidInput("status.activity must be idle, thinking or tool");
  }
  if (typeof sleepiness !== "number" || !Number.isFinite(sleepiness) || sleepiness < 0 || sleepiness > 100) {
    throw new InvalidInput("status.sleepiness must be a number between 0 and 100");
  }
  const ids = array(ack === undefined ? [] : ack, "ack", PENDING_LIMIT).map((id) => {
    if (typeof id !== "string" || !UUID.test(id)) throw new InvalidInput("ack must contain event IDs");
    return id;
  });
  const base = {
    sleep: sleepOf(sleep), mood: mood === null ? null : string(mood, "status.mood", 1024), sleepiness,
    ...(activity === undefined ? {} : { activity }),
  } satisfies HouseAgentStatus;
  if (protocol !== 3) return { status: base, ack: ids, ...(protocol === undefined ? {} : { protocol }) };
  return {
    protocol, ack: ids,
    status: { ...base, ...photoStatusOf(fields), ...(mood_face === undefined ? {} : { mood_face: mood_face === null ? null : expressionOf(mood_face) }) },
    ...(outfit_changes === undefined ? {} : { outfit_changes: array(outfit_changes, "outfit_changes", 8).map(outfitChangeOf) }),
  };
}
