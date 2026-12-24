// The event envelope and what the intake answers (docs/events.md).

import type { HeartbeatPending } from "./heartbeat.ts";
import { isUuid } from "./ids.ts";
import { isRfc3339Instant } from "./time.ts";
import type { AgentStatus } from "./status.ts";
import type { Outfit } from "./wardrobe.ts";

/** The sources the backend has itself. Plugins in receivers add their own names. */
export const BUILTIN_SOURCE_NAMES = ["ui", "cron", "a2a", "self", "job", "control", "heartbeat", "wake", "resume", "wardrobe", "console", "access"] as const;
export type BuiltinSource = typeof BUILTIN_SOURCE_NAMES[number];

export const EVENT_PATH_SEGMENT = /^[a-z0-9_-][a-z0-9._-]{0,127}$/;

/** Where an event came from. Also the first directory under /sources. */
export type Source = BuiltinSource | (string & {});

/**
 * When the event reaches a turn. `now`: at once, steering a running turn or
 * starting one. `batch`: the backend holds it and hands it over with the
 * others later. The source decides which. Both are held until wake during sleep.
 */
export type Delivery = "now" | "batch";

/** An optional hint for answering an event, not a destination or a grant of permission. */
export type AnswerVia = { tool: string; command?: never } | { command: string; tool?: never };

/** What a source sends to the intake. */
export type Event = {
  /** The source's name. */
  source: Source;
  /** Given by the source. Unique together with `source`; the key that drops duplicates. */
  id: string;
  /** RFC 3339. */
  occurred_at: string;
  /** One line, for people and the model. */
  summary: string;
  /**
   * Where under /sources/<source>/ it is written (a Slack channel, say).
   * `source` and `stream` are path segments: lower-case letters, digits, `.`,
   * `_` and `-`, not starting with `.`. Anything else is answered with 400.
   */
  stream?: string;
  /** Left out, it is the source's default (batch for receivers' plugins). */
  delivery?: Delivery;
  answer_via?: AnswerVia;
  /** The source's content as it is, any JSON. The backend appends it to /sources as part of one line. */
  payload: unknown;
};

export type IntakeEvent = (Event | (Omit<Event, "delivery" | "answer_via"> & { delivery: "carry"; answer_via?: never })) & {
  request_context?: Record<string, unknown>;
};

/**
 * One line of /sources/<source>[/<stream>]/<YYYY-MM-DD>.jsonl: the envelope's
 * fields beside the payload, which is written as it came.
 */
export type SourcesLine = {
  seq: number;
  received_at: string;
  /** The original occurrence time as stored, not the time as formatted for delivery. */
  occurred_at: string;
  source: Source;
  stream?: string;
  id: string;
  summary: string;
  answer_via?: AnswerVia;
  /** Files that came with it, under /sources/<source>/files/. */
  attachments?: string[];
  payload: unknown;
};

/** The payload of a `control` event. The runner handles it; it never enters her turn. */
export type ControlPayload = { kind: "nightly"; /** Local date of the sleep request, only for weekly review. */ review_date?: string };

/** The payload of a `cron` event: one of her schedules came due. */
export type CronPayload = { schedule_id: string; reason: string };

/**
 * The payload of a `heartbeat` event (ADR-0031): the agent is awake and went
 * `quiet_minutes` with no turn, counted from `since` (when her last turn
 * ended, or when the backend started if she has had none). A fraction only
 * when the tests set the quiet time in seconds.
 */
export function isPresenceSource(source: string): source is "heartbeat" | "wake" | "resume" {
  return source === "heartbeat" || source === "wake" || source === "resume";
}

export type PresenceNotes = {
  pending?: HeartbeatPending;
  status?: AgentStatus;
  plugin_notes?: Record<string, unknown>;
};
export type HeartbeatPayload = PresenceNotes & { since: string; quiet_minutes: number };
export type ResumePayload = PresenceNotes & { paused_at: string };
export type WakePayload = PresenceNotes & { sleep_seq: number; wake_at: string; requested_by?: "owner"; woken_by?: "owner" };

export type OwnerSleepRequest = { id: string; wake_at: string; expires_at: string };

export function isOwnerSleepRequest(value: Record<string, unknown>): value is OwnerSleepRequest {
  const { id, wake_at, expires_at } = value;
  return isUuid(id) && isRfc3339Instant(wake_at) && /(?:[Zz]|\+00:00)$/.test(wake_at)
    && isRfc3339Instant(expires_at) && /(?:[Zz]|\+00:00)$/.test(expires_at)
    && Date.parse(expires_at) <= Date.parse(wake_at);
}

/** The body of every 4xx and 5xx answer of the backend. */
export type ErrorBody = { error: string };

/**
 * The payload of an `a2a` event: a message another agent sent over A2A
 * (docs/a2a.md). `request` opens a task; `answer` is the agent's answer to her
 * question in a task that was `input-required`. The stream is the sender's name.
 */
/** Images, if present, live in the event's attachments, not this payload. */
export type A2APayload = {
  kind: "request" | "answer";
  task_id: string;
  context_id: string;
  message_id: string;
  text: string;
};

/**
 * The payload of a `wardrobe` event: a sender of another deployment added an
 * outfit to her wardrobe (ADR-0121, docs/events.md "たんすの出来事"). The
 * stream is the sender's name. Its name and tags are the sender's data.
 */
export type WardrobeGiftPayload = { kind: "outfit_added"; outfit: Pick<Outfit, "id" | "name" | "prompt">; from: string };
