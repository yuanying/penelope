// Checking an envelope that a source sent to the intake (docs/events.md).
import { EVENT_PATH_SEGMENT, type AnswerVia, type BuiltinSource, type IntakeEvent, isTime } from "@penelope/contract";

import { isJsonObject } from "./http.ts";

/** The backend's own sources, which never come through the intake. */
export const BUILTIN_SOURCES: ReadonlySet<BuiltinSource> = new Set(["ui", "cron", "a2a", "self", "job", "control", "heartbeat", "wake", "resume", "wardrobe"]);

export type Parsed<T> = { ok: true; event: T } | { ok: false; error: string };

export const SEGMENT = EVENT_PATH_SEGMENT;

function isAnswerVia(value: unknown): value is AnswerVia {
  if (!isJsonObject(value)) return false;
  const fields = Object.keys(value);
  const name = fields[0];
  if (fields.length !== 1 || (name !== "tool" && name !== "command")) return false;
  const route = value[name];
  return typeof route === "string" && route.trim() !== "";
}

/** The envelope, with only the fields of the contract, or why it is refused. */
export function parseEnvelope(body: unknown): Parsed<IntakeEvent> {
  if (!isJsonObject(body)) return { ok: false, error: "the event must be a JSON object" };
  const { source, id, occurred_at, summary, stream, delivery, answer_via, payload } = body;
  if (typeof source !== "string" || !SEGMENT.test(source)) {
    return { ok: false, error: "source must be lower-case letters, digits, '.', '_' and '-', not starting with '.'" };
  }
  if (typeof id !== "string" || id === "") return { ok: false, error: "id must be a non-empty string" };
  if (!isTime(occurred_at)) return { ok: false, error: "occurred_at must be an RFC 3339 time" };
  if (typeof summary !== "string") return { ok: false, error: "summary must be a string" };
  if (stream !== undefined && (typeof stream !== "string" || !SEGMENT.test(stream))) {
    return { ok: false, error: "stream must be lower-case letters, digits, '.', '_' and '-', not starting with '.'" };
  }
  if (delivery !== undefined && delivery !== "now" && delivery !== "batch" && delivery !== "carry") {
    return { ok: false, error: "delivery must be now, batch or carry" };
  }
  if (!("payload" in body)) return { ok: false, error: "payload is required" };
  const event = {
    source, id, occurred_at, summary, ...(stream === undefined ? {} : { stream }), payload,
    ...(isJsonObject(body.request_context) ? { request_context: body.request_context } : {}),
  };
  if (delivery === "carry") {
    if (answer_via !== undefined) return { ok: false, error: "carry cannot have answer_via" };
    return { ok: true, event: { ...event, delivery } };
  }
  if (answer_via !== undefined && !isAnswerVia(answer_via)) {
    return { ok: false, error: "answer_via must have exactly one non-blank string field: tool or command" };
  }
  return {
    ok: true,
    event: {
      ...event,
      ...(delivery === undefined ? {} : { delivery }),
      ...(answer_via === undefined ? {} : { answer_via }),
    },
  };
}
