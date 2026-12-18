import { isRfc3339Instant, isUuid, type HouseApprovalAnswer, type HouseApprovalChoice, type HouseApprovalOutcome,
  type HouseApprovalRequest, type HouseApprovalState } from "@penelope/contract";

import { array, InvalidInput, object, string } from "./input.ts";
import { toolResult } from "./relay.ts";

function utc(value: unknown): string {
  if (!isRfc3339Instant(value) || !/(?:z|\+00:00)$/i.test(value)) throw new InvalidInput("invalid approval time");
  return value.replace("t", "T").replace(/(?:z|\+00:00)$/i, "Z");
}

function choiceOf(value: unknown): HouseApprovalChoice {
  if (value === "once" || value === "always" || value === "deny") return value;
  throw new InvalidInput("invalid approval choice");
}

export function requestOf(data: unknown): HouseApprovalRequest {
  const input = object(data, "approval", ["id", "source", "requested_at", "expires_at", "title", "summary", "question", "fields", "effect", "choices", "always"]);
  const source = object(input.source, "source", ["kind", "name", "asker"]);
  const choices = array(input.choices, "choices", 3).map(choiceOf);
  const requested_at = utc(input.requested_at);
  const expires_at = utc(input.expires_at);
  if (!isUuid(input.id) || source.kind !== "house-tool" || Date.parse(requested_at) >= Date.parse(expires_at) ||
      !choices.includes("once") || !choices.includes("deny") || new Set(choices).size !== choices.length) throw new InvalidInput("invalid approval");
  const always = choices.includes("always")
    ? { scope: string(object(input.always, "always", ["scope"]).scope, "scope") }
    : { unavailable: string(object(input.always, "always", ["unavailable"]).unavailable, "unavailable") };
  const fields = array(input.fields, "fields").map((field) => {
    const { label, value } = object(field, "field", ["label", "value"]);
    return { label: string(label, "label"), value: string(value, "value") };
  });
  return {
    id: input.id, source: { kind: source.kind, name: string(source.name, "name"), asker: string(source.asker, "asker") },
    requested_at, expires_at, title: string(input.title, "title"), summary: string(input.summary, "summary"),
    question: string(input.question, "question"), fields, effect: string(input.effect, "effect"), choices, always,
  };
}

export function answerChoice(data: unknown, choices: HouseApprovalChoice[]): HouseApprovalChoice {
  const choice = choiceOf(object(data, "answer", ["choice"]).choice);
  if (!choices.includes(choice)) throw new InvalidInput("choice not offered");
  return choice;
}

export function acceptedAnswer(data: unknown, sent: HouseApprovalChoice): HouseApprovalAnswer {
  const { choice, answered_at } = object(data, "answer", ["choice", "answered_at"]);
  if (choice !== sent) throw new InvalidInput("answer mismatch");
  return { choice: sent, answered_at: utc(answered_at) };
}

type Finished = Extract<HouseApprovalState, { finished_at: string }>;
export type RelayUpdate = { state: Exclude<HouseApprovalState, Finished>; outcome?: never } | { state: Finished; outcome: HouseApprovalOutcome };

export function relayUpdate(data: unknown, request: HouseApprovalRequest): RelayUpdate {
  const { id, status, choice, answered_at, finished_at, reason, result } = object(data, "state",
    ["id", "status", "choice", "answered_at", "finished_at", "reason", "result"]);
  if (id !== request.id) throw new InvalidInput("approval ID mismatch");
  const invalid = new InvalidInput("invalid approval state");
  if (status === "pending") {
    if (choice !== undefined || answered_at !== undefined || finished_at !== undefined || reason !== undefined || result !== undefined) throw invalid;
    return { state: { status } };
  }
  if (status === "expired") {
    if (choice !== undefined || answered_at !== undefined || reason !== undefined || result !== undefined) throw invalid;
    return { state: { status, finished_at: utc(finished_at), delivery: { status: "pending" } }, outcome: { status } };
  }
  if (!request.choices.includes(choiceOf(choice))) throw invalid;
  const answered = utc(answered_at);
  if (status === "denied") {
    if (choice !== "deny" || reason !== undefined || result !== undefined) throw invalid;
    return { state: { status, choice, answered_at: answered, finished_at: utc(finished_at), delivery: { status: "pending" } }, outcome: { status } };
  }
  if (choice !== "once" && choice !== "always") throw invalid;
  if (status === "running") {
    if (finished_at !== undefined || reason !== undefined || result !== undefined) throw invalid;
    return { state: { status, choice, answered_at: answered } };
  }
  const done = { answered_at: answered, finished_at: utc(finished_at), delivery: { status: "pending" } } as const;
  const tool = toolResult(result);
  if (status === "succeeded") {
    if (!tool || tool.isError || reason !== undefined) throw invalid;
    return { state: { ...done, status, choice }, outcome: { status, result: tool } };
  }
  if (status !== "unknown" && status !== "failed") throw invalid;
  const message = string(reason, "reason");
  if (result !== undefined && (status !== "failed" || !tool?.isError)) throw invalid;
  return { state: { ...done, status, choice, reason: message }, outcome: { status, reason: message, ...(tool ? { result: tool } : {}) } };
}
