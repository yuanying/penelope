import {
  HOUSE_EXPRESSIONS, HOUSE_REPLY_TEXT_MAX, REPLY_IMAGE_MAX_BYTES, REPLY_IMAGES_MAX,
  type HouseAgentStatus, type HouseApnsRegistrationRequest, type HouseAppTokenRequest, type HouseConversationViewRequest, type HouseExpression, type HouseImage,
  type HouseLocationUpload, type HouseReadRequest, type HouseSync,
} from "@penelope/contract";

import { publicKeyOf } from "./apns.ts";

export type ImageInput = Pick<HouseImage, "name" | "mime_type"> & { data: Buffer };
export type MessageInput = { text: string; expression?: HouseExpression; images: ImageInput[] };
export type SpeechInput = MessageInput & { to: string[] };
export type ReplyInput = MessageInput & { to: unknown };
export type SyncInput = HouseSync & { ack: string[] };
export type LocationInput = Omit<HouseLocationUpload, "measured_at"> & { measured_ms: number };

export const PENDING_LIMIT = 50;

export class InvalidInput extends Error {}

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
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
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

function imageOf(value: unknown, index: number): ImageInput {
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
  throw new InvalidInput(`${label} is not a PNG, JPEG, GIF or WebP image`);
}

function mediaOf(fields: Record<string, unknown>): Omit<MessageInput, "text"> {
  const expression = HOUSE_EXPRESSIONS.find((candidate) => candidate === fields.expression);
  return {
    ...(expression === undefined ? {} : { expression }),
    images: fields.images === undefined ? [] : array(fields.images, "images", REPLY_IMAGES_MAX).map(imageOf),
  };
}

export function readOf(value: unknown): HouseReadRequest {
  const { through } = object(value, "read", ["through"]);
  return { through: string(through, "through") };
}

export function messageOf(value: unknown): MessageInput {
  const fields = object(value, "message", MESSAGE_KEYS);
  return { text: string(fields.text, "text", 4000), ...mediaOf(fields) };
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

const LOCATION_TIME = /^\d{4}-\d{2}-\d{2}T(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})(?![\s\S])/i;
const LOCATION_FUTURE_MS = 5 * 60_000;

export function locationOf(value: unknown, now: number): LocationInput {
  const { place, latitude, longitude, accuracy_m, measured_at } = object(value, "location", ["place", "latitude", "longitude", "accuracy_m", "measured_at"]);
  const name = typeof place === "string" ? place.trim() : "";
  if (typeof place !== "string" || name.length === 0 || name.length > 128 || /[\p{Cc}\p{Cf}\u2028\u2029]/u.test(place) ||
      typeof latitude !== "number" || !Number.isFinite(latitude) || latitude < -90 || latitude > 90 ||
      typeof longitude !== "number" || !Number.isFinite(longitude) || longitude < -180 || longitude > 180 ||
      typeof accuracy_m !== "number" || !Number.isFinite(accuracy_m) || accuracy_m < 0 ||
      typeof measured_at !== "string" || !LOCATION_TIME.test(measured_at)) throw new InvalidInput("invalid-location");
  const measured = Date.parse(measured_at);
  // Date.parse accepts dates such as February 30; check the calendar date before applying the offset.
  const date = measured_at.slice(0, 10);
  const midnight = new Date(`${date}T00:00:00Z`);
  if (!Number.isFinite(measured) || !Number.isFinite(midnight.getTime()) || !midnight.toISOString().startsWith(`${date}T`) ||
      measured > now + LOCATION_FUTURE_MS) throw new InvalidInput("invalid-location");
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
  return { text: string(fields.text, "text", 4000), ...mediaOf(fields), to: toOf(fields.to) };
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

export function syncOf(value: unknown): SyncInput {
  const { status, ack, protocol } = object(value, "sync", ["status", "ack", "protocol"]);
  if (protocol !== undefined && protocol !== 2 && protocol !== 3) throw new InvalidInput("unsupported sync protocol");
  const { sleep, mood, sleepiness, activity } = object(status, "status", ["sleep", "mood", "sleepiness", "activity"]);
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
  return {
    status: {
      sleep: sleepOf(sleep), mood: mood === null ? null : string(mood, "status.mood", 1024), sleepiness,
      ...(activity === undefined ? {} : { activity }),
    },
    ack: ids,
    ...(protocol === undefined ? {} : { protocol }),
  };
}
