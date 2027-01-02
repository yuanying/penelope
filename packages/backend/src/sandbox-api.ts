// The backend's API for the sandbox (docs/sandbox-api.md). It listens only
// on a Unix socket that the backend and the Sentinel mount; the Sentinel
// puts the real token in place of the sandbox's surrogate (ADR-0014).
import { createHash, timingSafeEqual } from "node:crypto";
import type http from "node:http";

import { A2A_BODY_MAX_BYTES, A2A_IMAGE_MAX_BYTES, A2A_IMAGES_MAX, type Activity, type AgentId, CONSOLE_PARTIAL_BLOCKS, type ConsoleAvailability, type ContextUsage, isNightTurnStage, type PartialsRequest, isSubAgentName, isTime, type MemoryMove, MOOD_MAX_LENGTH, type NightStages, type NightTurnReport, type PollResponse, type ScheduleWhen } from "@penelope/contract";

import { type Inbox, InboxRefusal } from "./a2a/inbox.ts";
import { sandboxAccess } from "./access-api.ts";
import type { AccessRequests } from "./access.ts";
import type { SubAgents } from "./agents.ts";
import { AssetStoreError, checkImages, ImageRefusal } from "./assets.ts";
import type { ConsoleStream } from "./console-stream.ts";
import type { Conversation } from "./conversation.ts";
import { type Handler, HttpError, jsonObject, readJson, sendEmpty, sendJson } from "./http.ts";
import { memoryMessage, memoryPath } from "./memory-git.ts";
import { readSnapshot } from "./memory-record.ts";
import type { MemoryView } from "./memory-view.ts";
import { type Memory, MemoryCommitError } from "./memory.ts";
import type { ModelSettings } from "./model-settings.ts";
import type { Queue } from "./queue.ts";
import type { ActivityRecord, TurnEnd } from "./record.ts";
import { ScheduleError, type Schedules } from "./schedules.ts";
import { sleepAction, wakeTime } from "./sleep-api.ts";
import type { Sleep } from "./sleep.ts";
import type { Sleepiness } from "./sleepiness.ts";
import { iso } from "./time.ts";
import type { Usage } from "./usage.ts";
import { type WardrobePorts, wardrobeSandbox } from "./wardrobe-api.ts";
import { expression } from "./wardrobe-format.ts";

/** The longest a poll waits. */
export const MAX_WAIT_SECONDS = 60;
/** Activity can carry tool output, so the limit is generous. */
export const DEFAULT_SANDBOX_BYTES = 16 * 1024 * 1024;

export type SandboxOptions = {
  /** The real token. Without one, every request is refused. */
  token: string | undefined;
  queue: Queue;
  conversation: Conversation;
  consoleStream?: ConsoleStream | undefined;
  access?: AccessRequests;
  /** What the runner said of each sub-agent. */
  agents: SubAgents;
  schedules: Schedules;
  memory: Memory;
  memoryView: MemoryView;
  /** The tasks other agents sent over A2A, which her replies close or ask in. */
  inbox: Inbox;
  /** The activity record (ADR-0038). */
  record: ActivityRecord;
  usage: Usage;
  modelSettings: ModelSettings;
  sleepiness: Sleepiness;
  sleep: Sleep;
  now: () => number;
  wardrobePorts?: WardrobePorts;
  maxBytes?: number;
  log?: (line: string) => void;
};

type SandboxRequest = {
  request: http.IncomingMessage;
  response: http.ServerResponse;
  url: URL;
  body: () => Promise<Record<string, unknown>>;
  params: string[];
};

type SandboxRoute = [
  path: string | RegExp,
  methods: Record<string, (input: SandboxRequest) => void | Promise<void>>,
  methodError?: string,
];

export function sandboxHandler(options: SandboxOptions): Handler {
  const { queue, conversation, consoleStream, agents, schedules, memory, memoryView, inbox, record, sleep, now } = options;
  const log = options.log ?? console.error;
  const maxBytes = options.maxBytes ?? DEFAULT_SANDBOX_BYTES;
  const expected = options.token === undefined || options.token === "" ? undefined : digest(options.token);

  // What is kept for the record never refuses what it is kept from (ADR-0038).
  const keep = (work: () => void) => {
    try {
      work();
    } catch (error) {
      log(`record: not kept: ${error instanceof Error ? error.message : String(error)}`);
    }
  };

  const routes: SandboxRoute[] = [
    ["/v1/events", {
      async GET({ url, response }) {
        mainOnly(agentOf(url.searchParams.get("agent")), "takes events");
        const after = integer(url.searchParams.get("after") ?? "0", "after");
        const wait = Math.min(integer(url.searchParams.get("wait") ?? "0", "wait"), MAX_WAIT_SECONDS);
        sendJson(response, 200, await poll(queue, sleep, after, wait * 1000, response, now));
      },
    }, "only GET"],
    ["/v1/console", {
      GET({ url, response }) {
        mainOnly(agentOf(url.searchParams.get("agent")), "reads console availability");
        sendJson(response, 200, { enabled: !!consoleStream } satisfies ConsoleAvailability);
      },
    }],
    ["/v1/partials", {
      async POST({ body, response }) {
        const { agent, parts } = withAgent(await body());
        if (!Array.isArray(parts)) throw new HttpError(400, "parts must be a list");
        const checked = parts.map(partial);
        if (consoleStream && queue.pause.paused_ms === null) consoleStream.partials({ agent, parts: checked });
        sendEmpty(response, 204);
      },
    }],
    ["/v1/status", {
      GET({ url, response }) {
        mainOnly(agentOf(url.searchParams.get("agent")), "reads the main session's status");
        sleep.tick();
        sendJson(response, 200, options.sleepiness.status(), { "cache-control": "no-store" });
      },
    }],
    ["/v1/sleep", {
      async POST({ body, response }) {
        const { agent, wake_at } = withAgent(await body());
        mainOnly(agent, "sleeps");
        sendJson(response, 200, sleepAction(() => sleep.request(wakeTime(wake_at))));
      },
    }],
    ["/v1/claude-limits", {
      async POST({ body, response }) {
        options.usage.recordClaudeLimit(await body());
        sendEmpty(response, 204);
      },
    }],
    ["/v1/usage", {
      async POST({ body, response }) {
        const report = await body();
        try {
          options.usage.record(report);
        } catch (error) {
          if (error instanceof HttpError) throw error;
          throw new HttpError(500, "usage could not be recorded");
        }
        sendEmpty(response, 204);
      },
    }],
    ["/v1/mood", {
      async POST({ body, response }) {
        const { agent, mood, face } = withAgent(await body());
        mainOnly(agent, "sets the mood");
        if (typeof mood !== "string" || mood.length > 2 * MOOD_MAX_LENGTH || [...mood].length > MOOD_MAX_LENGTH
          || /[\0\r\n\u0085\u2028\u2029\uD800-\uDFFF]/u.test(mood) || !mood.trim()) {
          throw new HttpError(400, `mood must be a nonempty line of up to ${MOOD_MAX_LENGTH} Unicode code points`);
        }
        if (!expression(face)) throw new HttpError(400, "mood needs a known face");
        if (options.sleepiness.setMood(mood.trim(), face)) options.wardrobePorts?.drawer.changed();
        consoleStream?.statusChanged();
        sendEmpty(response, 204);
      },
    }],
    ["/v1/model-settings", {
      GET({ url, response }) {
        mainOnly(agentOf(url.searchParams.get("agent")), "reads the saved model selection");
        sendJson(response, 200, options.modelSettings.saved());
      },
      async PUT({ body, response }) {
        const report = withAgent(await body());
        mainOnly(report.agent, "reports model availability");
        options.modelSettings.report(report);
        sendJson(response, 200, options.modelSettings.saved());
      },
    }],
    ["/v1/events/ack", {
      async POST({ body, response }) {
        const { seqs } = withAgent(await body());
        if (!Array.isArray(seqs) || !seqs.every((seq) => Number.isSafeInteger(seq))) {
          throw new HttpError(400, "seqs must be a list of integers");
        }
        queue.ack(seqs as number[]);
        sendEmpty(response, 204);
      },
    }],
    ["/v1/self-events", {
      async POST({ body, response }) {
        const request = withAgent(await body());
        const { id, summary, payload } = eventFields(request);
        // A sub-agent's events go under its own stream, /sources/self/<name>/.
        const stream = request.agent === "main" ? {} : { stream: request.agent };
        queue.offer({ source: "self", id, ...stream, occurred_at: iso(now()), summary, payload }, { builtin: true });
        sendEmpty(response, 202);
      },
    }],
    ["/v1/job-events", {
      async POST({ body, response }) {
        // The end of one of her background jobs (ADR-0030): a source of its own, so that its inline setting is its own.
        const request = withAgent(await body());
        mainOnly(request.agent, "has background jobs");
        const { id, summary, payload } = eventFields(request);
        queue.offer({ source: "job", id, occurred_at: iso(now()), summary, payload }, { builtin: true });
        keep(() => record.jobEnded(id, payload));
        sendEmpty(response, 202);
      },
    }],
    ["/v1/a2a/replies", {
      async POST({ request, response }) {
        const { agent, in_reply_to, state, text, images } = withAgent(jsonObject(await readJson(request, A2A_BODY_MAX_BYTES)));
        mainOnly(agent, "answers A2A tasks");
        if (!Number.isSafeInteger(in_reply_to)) throw new HttpError(400, "in_reply_to must be the seq of an a2a event");
        if (state !== "completed" && state !== "input-required") throw new HttpError(400, "state must be completed or input-required");
        if (text !== undefined && typeof text !== "string") throw new HttpError(400, "text must be a string");
        try {
          const checked = checkImages(images, A2A_IMAGES_MAX, A2A_IMAGE_MAX_BYTES);
          sendJson(response, 200, inbox.reply({ in_reply_to: in_reply_to as number, state, ...(text === undefined ? {} : { text }) }, checked));
        } catch (error) {
          if (error instanceof ImageRefusal) throw new HttpError(400, `not sent: ${error.message}`);
          if (error instanceof InboxRefusal) {
            throw new HttpError(error.kind === "no-such-event" ? 404 : error.kind === "closed" ? 409 : 400, error.message);
          }
          if (error instanceof AssetStoreError) {
            log(`a2a replies: ${error.message}`);
            throw new HttpError(500, "not sent: the images could not be kept");
          }
          throw error;
        }
      },
    }],
    ["/v1/activity", {
      async POST({ body, response }) {
        const { agent, activities } = withAgent(await body());
        if (!Array.isArray(activities)) throw new HttpError(400, "activities must be a list");
        const blocks = activities.map(activity);
        if (blocks.some((block) => block.kind === "house_reply")) mainOnly(agent, "reports house replies");
        const saved = conversation.activities(agent, blocks);
        keep(() => record.activities(agent, blocks));
        if (consoleStream) for (const item of saved) consoleStream.activity(item);
        sendEmpty(response, 204);
      },
    }],
    ["/v1/turns/end", {
      async POST({ body, response }) {
        const request = withAgent(await body());
        const end = turnEnd(request);
        const { agent, context } = request;
        if (end.night?.stage === "summarizer") mainOnly(agent, "reports summary turns");
        const turn_id = end.turn_id;
        if (agent === "main" && end.night === undefined) {
          options.sleepiness.turnEnded(contextUsage(context));
          sleep.tick();
        }
        keep(() => record.turnEnded(agent, end));
        consoleStream?.turnClosed(agent, turn_id, end.seqs);
        try {
          const night = agent === "main" ? end.night : undefined;
          await memory.commit({
            agent, turnId: turn_id,
            ...(night === undefined ? {} : { night,
              onChange: (change) => {
                if (change === undefined) log("memory: nightly change counts not measured");
                else keep(() => record.nightMemoryChanged(end, change));
              },
            }),
          });
        } catch (error) {
          const detail = error instanceof MemoryCommitError ? error.message : "unclassified (affected=unknown)";
          log(`memory: a turn could not be committed: ${detail}`);
          throw new HttpError(500, "/memory could not be committed");
        }
        sendEmpty(response, 204);
      },
    }],
    ["/v1/memory/repairs", {
      async POST({ body, response }) {
        const { agent, paths, moves, night } = withAgent(await body());
        mainOnly(agent, "commits memory reference repairs");
        if (!Array.isArray(paths) || !paths.length || !paths.every((path) => memoryPath(path) && /\.md$/i.test(path))) {
          throw new HttpError(400, "paths must be a nonempty list of memory-relative Markdown paths");
        }
        if (!Array.isArray(moves) || !moves.length) throw new HttpError(400, "moves must be a nonempty list");
        const mapping = moves.map((value): MemoryMove => {
          const { from, to } = jsonObject(value);
          if (!memoryPath(from) || !memoryPath(to) || from === to) {
            throw new HttpError(400, "each move needs distinct memory-relative from and to paths");
          }
          return { from, to };
        });
        let repairNight: { seq: number; turn_id: string } | undefined;
        if (night !== undefined) {
          const { seq, turn_id } = jsonObject(night);
          if (!positiveInteger(seq) || !turnId(turn_id)) throw new HttpError(400, "night needs the control seq and the curator turn_id");
          repairNight = { seq, turn_id };
        }
        try {
          await memory.commitPaths([...new Set<string>(paths)], memoryMessage.repair(mapping, repairNight));
        } catch {
          log("memory: reference repairs could not be committed");
          throw new HttpError(500, "/memory reference repairs could not be committed");
        }
        sendEmpty(response, 204);
      },
    }],
    ["/v1/agents", {
      async POST({ body, response }) {
        const { agent, purpose, closed } = withAgent(await body());
        if (agent === "main") throw new HttpError(400, "agent must be a sub-agent's name, not main");
        if (typeof purpose !== "string") throw new HttpError(400, "purpose must be a string");
        if (typeof closed !== "boolean") throw new HttpError(400, "closed must be a boolean");
        agents.record({ agent, purpose, closed });
        consoleStream?.agentsChanged();
        sendEmpty(response, 204);
      },
    }],
    ["/v1/schedules", {
      GET({ url, response }) {
        const agent = mainOnly(agentOf(url.searchParams.get("agent")), "has schedules");
        sendJson(response, 200, { schedules: schedules.list(agent) });
      },
      async POST({ body, response }) {
        const { agent, reason, cron, at } = withAgent(await body());
        mainOnly(agent, "has schedules");
        if (typeof reason !== "string") throw new HttpError(400, "reason must be a string");
        let when: ScheduleWhen;
        if (typeof cron === "string" && at === undefined) when = { cron };
        else if (typeof at === "string" && cron === undefined) when = { at };
        else throw new HttpError(400, "a schedule has either cron or at, as a string");
        try {
          sendJson(response, 201, schedules.create({ agent, reason, ...when }));
        } catch (error) {
          if (error instanceof ScheduleError) throw new HttpError(400, error.message);
          throw error;
        }
      },
    }],
    ["/v1/sessions/rotated", {
      async POST({ body, response }) {
        const { agent, seq, stages, memory_reads } = withAgent(await body());
        mainOnly(agent, "has a nightly switch");
        if (seq !== undefined && !positiveInteger(seq)) throw new HttpError(400, "seq must be the seq of the night's control event");
        if (stages !== undefined && seq === undefined) throw new HttpError(400, "stages come with the seq of their night");
        if (memory_reads !== undefined && stages === undefined) throw new HttpError(400, "memory_reads comes with the night's stages");
        const steps = stages === undefined ? undefined : nightStages(stages);
        const reads = memory_reads === undefined ? undefined : readSnapshot(memory_reads);
        const head = steps === undefined ? undefined : await memoryView.head().catch(() => {
          log("memory: final night version could not be read");
          return undefined;
        });
        keep(() => record.nightReported({ ...(seq === undefined ? {} : { seq }), ...(steps === undefined ? {} : { stages: steps }) }));
        try {
          if (seq !== undefined && head !== undefined) memoryView.reports.saveNightHead(seq, head);
          if (seq !== undefined && reads !== undefined) memoryView.reports.saveReads(seq, reads);
        } catch {
          log("memory: nightly snapshot could not be kept");
        }
        if (seq !== undefined && (steps === undefined || steps.session.result === "done")) sleep.completed(seq);
        void memory.maintain(now()).catch(() => log("memory: repository maintenance failed"));
        log(`session: the nightly switch${seq === undefined ? "" : ` of ${String(seq)}`} was reported${steps === undefined ? "" : ` (${Object.values(steps).map((step) => step.result).join(", ")})`}`);
        sendEmpty(response, 204);
      },
    }],
    [/^\/v1\/schedules\/([^/]+)$/, {
      DELETE({ url, response, params: [scheduleId] }) {
        mainOnly(agentOf(url.searchParams.get("agent")), "has schedules");
        if (!schedules.remove(decodeURIComponent(scheduleId!))) throw new HttpError(404, "no such schedule");
        sendEmpty(response, 204);
      },
    }, "only DELETE"],
  ];

  return async (request, response) => {
    const url = new URL(request.url ?? "/", "http://sandbox");
    if (!authorized(request, expected)) throw new HttpError(401, "the token is not the backend's");

    if (url.pathname.startsWith("/v1/access/")) return sandboxAccess(options.access, url, request, response, maxBytes);

    if (options.wardrobePorts && (url.pathname === "/v1/wardrobe" || url.pathname.startsWith("/v1/wardrobe/") || url.pathname.startsWith("/v1/drawer/"))) {
      return wardrobeSandbox(options.wardrobePorts, url, request, response, maxBytes);
    }

    const method = request.method ?? "";
    for (const [path, methods, methodError = "not this method"] of routes) {
      const params = typeof path === "string" ? (path === url.pathname ? [] : undefined) : path.exec(url.pathname)?.slice(1);
      if (params === undefined) continue;
      const handle = Object.hasOwn(methods, method) ? methods[method] : undefined;
      if (!handle) throw new HttpError(405, methodError);
      return handle({ request, response, url, params, body: () => readJson(request, maxBytes).then(jsonObject) });
    }
    throw new HttpError(404, "no such path");
  };
}

/**
 * Long-polls the queue: the events due now, or the first ones to come within
 * `waitMs`, or none. It wakes for a new event, for a batch falling due and
 * for an ack falling overdue, and stops when the caller goes away.
 */
async function poll(
  queue: Queue,
  lifecycle: Sleep,
  after: number,
  waitMs: number,
  response: http.ServerResponse,
  now: () => number,
): Promise<PollResponse> {
  const deadline = performance.now() + waitMs;
  let gone = false;
  response.once("close", () => (gone = true));
  for (;;) {
    if (gone) return { events: [] };
    lifecycle.tick();
    if (queue.pause.paused_ms !== null) return { events: [], paused: true };
    const events = queue.take({ after });
    const left = deadline - performance.now();
    if (events.length > 0 || left <= 0) return { events };
    const wake = queue.nextWakeAt();
    // At least a little sleep, so that a wake time already past cannot spin.
    const sleep = wake === undefined ? left : Math.min(left, Math.max(100, wake - now()));
    await new Promise<void>((resolve) => {
      const done = () => {
        clearTimeout(timer);
        stop();
        response.off("close", done);
        resolve();
      };
      const timer = setTimeout(done, sleep);
      const stop = queue.onChange(done);
      response.once("close", done);
    });
  }
}

const digest = (value: string) => createHash("sha256").update(value).digest();

function authorized(request: http.IncomingMessage, expected: Buffer | undefined): boolean {
  if (expected === undefined) return false;
  const match = /^Bearer (\S+)$/.exec(request.headers.authorization ?? "");
  return match !== null && timingSafeEqual(digest(match[1]!), expected);
}

function eventFields(request: Record<string, unknown>) {
  const { id, summary, payload } = request;
  if (typeof id !== "string" || id === "") throw new HttpError(400, "id must be a non-empty string");
  if (typeof summary !== "string") throw new HttpError(400, "summary must be a string");
  if (!("payload" in request)) throw new HttpError(400, "payload is required");
  return { id, summary, payload };
}

/** `main`, or a sub-agent's name of the shape of the contract: it may become a directory under /sources. */
function agentOf(value: unknown): AgentId {
  if (value !== "main" && !isSubAgentName(value)) {
    throw new HttpError(400, "agent must be main or a sub-agent's name: lower-case letters, digits and '-', up to 63");
  }
  return value;
}

/** Sub-agents talk only to the main agent: what it alone does is refused to them (ADR-0022). */
function mainOnly(agent: AgentId, what: string): AgentId {
  if (agent !== "main") throw new HttpError(400, `only main ${what}, not the sub-agent ${agent}`);
  return agent;
}

function withAgent(body: Record<string, unknown>): Record<string, unknown> & { agent: AgentId } {
  return { ...body, agent: agentOf(body.agent) };
}

function integer(value: string, name: string): number {
  if (!/^\d+$/.test(value) || !Number.isSafeInteger(Number(value))) throw new HttpError(400, `${name} must be a whole number`);
  return Number(value);
}

function nonnegative(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}

function partial(value: unknown): PartialsRequest["parts"][number] {
  const { turn_id, block, n, kind, text } = jsonObject(value);
  if (!turnId(turn_id) || !nonnegative(block) || block >= CONSOLE_PARTIAL_BLOCKS || !nonnegative(n) || (kind !== "thinking" && kind !== "message")
      || typeof text !== "string" || !text) throw new HttpError(400, "invalid partial");
  return { turn_id, block, n, kind, text };
}

/** One block of a turn, checked to be one of the kinds of the contract. */
function activity(value: unknown): Activity {
  const block = jsonObject(value);
  const { kind, at, turn_id } = block;
  const bad = (why: string) => new HttpError(400, `an activity ${why}`);
  if (!isTime(at)) throw bad("needs at as an RFC 3339 time");
  if (typeof turn_id !== "string" || turn_id === "") throw bad("needs a turn_id");
  const text = (field: string) => {
    if (typeof block[field] !== "string") throw bad(`of kind ${String(kind)} needs ${field} as a string`);
    return block[field];
  };
  const base = { at, turn_id };
  switch (kind) {
    case "turn_start":
    case "turn_end":
      return { ...base, kind };
    case "thinking":
    case "message":
      if (block.block !== undefined && !nonnegative(block.block)) throw bad("needs a nonnegative block number");
      return { ...base, kind, text: text("text"), ...(block.block === undefined ? {} : { block: block.block }) };
    case "tool_call":
      if (!("arguments" in block)) throw bad("of kind tool_call needs arguments");
      return { ...base, kind, call_id: text("call_id"), name: text("name"), arguments: block.arguments };
    case "tool_result":
      if (typeof block.is_error !== "boolean") throw bad("of kind tool_result needs is_error as a boolean");
      return { ...base, kind, call_id: text("call_id"), is_error: block.is_error, output: text("output") };
    case "house_reply": {
      const speech_id = text("speech_id");
      if (!speech_id.trim() || speech_id.length > 128) throw bad("of kind house_reply needs a non-blank speech_id of at most 128 characters");
      return { ...base, kind, speech_id };
    }
    default:
      throw bad("kind must be turn_start, thinking, tool_call, tool_result, message, house_reply or turn_end");
  }
}

function turnId(value: unknown): value is string {
  return typeof value === "string" && value.trim() !== "" && value.trim() === value && !/[\0\r\n]/.test(value);
}

/** The end of a turn: its id, and what the runner said of it for the record (ADR-0038). */
function turnEnd(body: Record<string, unknown>): TurnEnd {
  const { turn_id, result, reason, seqs, night } = body;
  if (!turnId(turn_id)) throw new HttpError(400, "turn_id must be a nonempty single-line identifier");
  if (result !== undefined && result !== "done" && result !== "failed" && result !== "stopped") throw new HttpError(400, "result must be done, failed or stopped");
  if (reason !== undefined && typeof reason !== "string") throw new HttpError(400, "reason must be a string");
  if (seqs !== undefined && (!Array.isArray(seqs) || !seqs.every((seq) => Number.isSafeInteger(seq)))) throw new HttpError(400, "seqs must be a list of integers");
  let step: TurnEnd["night"];
  if (night !== undefined) {
    const { seq, stage } = jsonObject(night);
    if (!positiveInteger(seq)) throw new HttpError(400, "night needs the seq of its control event");
    if (!isNightTurnStage(stage)) throw new HttpError(400, "night's stage must be reflection, verifier, curator or summarizer");
    step = { seq, stage };
  }
  return {
    turn_id,
    ...(result === undefined ? {} : { result }),
    ...(reason === undefined ? {} : { reason }),
    ...(seqs === undefined ? {} : { seqs: seqs as number[] }),
    ...(step === undefined ? {} : { night: step }),
  };
}

/** The steps of a night; older runners do not have a verifier. */
function nightStages(value: unknown): NightStages {
  const stages = jsonObject(value);
  const stage = (value: unknown, name: string): NightTurnReport => {
    const { result, reason, turn_id } = jsonObject(value);
    if (result !== "done" && result !== "failed" && result !== "skipped") throw new HttpError(400, `stages.${name}.result must be done, failed or skipped`);
    if (reason !== undefined && typeof reason !== "string") throw new HttpError(400, `stages.${name}.reason must be a string`);
    if (name !== "session" && turn_id !== undefined && (typeof turn_id !== "string" || turn_id === "")) {
      throw new HttpError(400, `stages.${name}.turn_id must be a non-empty string`);
    }
    return { result, ...(reason === undefined ? {} : { reason }), ...(name !== "session" && typeof turn_id === "string" ? { turn_id } : {}) };
  };
  const verifier = stages.verifier === undefined ? {} : jsonObject(stages.verifier);
  const curator = jsonObject(stages.curator);
  const { dropped_records } = verifier;
  if (dropped_records !== undefined && !positiveInteger(dropped_records)) {
    throw new HttpError(400, "stages.verifier.dropped_records must be a positive integer");
  }
  const over = curator.always_read_over_target === undefined ? undefined : jsonObject(curator.always_read_over_target);
  const daily = stage(curator, "curator");
  const phases = curator.review === undefined ? undefined : jsonObject(curator.review);
  const review = phases && {
    content: stage(phases.content, "curator.review.content"),
    structure: stage(phases.structure, "curator.review.structure"),
  };
  let always_read_over_target: NightStages["curator"]["always_read_over_target"];
  if (over !== undefined) {
    const { total_bytes, target_bytes } = over;
    if (!positiveInteger(total_bytes) || !positiveInteger(target_bytes) || total_bytes <= target_bytes) {
      throw new HttpError(400, "stages.curator.always_read_over_target needs integer bytes above a positive target");
    }
    always_read_over_target = { total_bytes, target_bytes };
  }
  const attempt = (value: unknown, name: string, ids: Set<string>) => {
    const turn = stage(value, name);
    if (turn.result === "skipped" || (turn.result === "done" && turn.turn_id === undefined)) {
      throw new HttpError(400, `stages.${name} must be failed or done with a turn_id`);
    }
    if (turn.turn_id !== undefined) {
      if (!turnId(turn.turn_id) || ids.has(turn.turn_id)) throw new HttpError(400, `stages.${name} needs a distinct single-line identifier`);
      ids.add(turn.turn_id);
    }
    return turn;
  };
  let splits: NightTurnReport[] | undefined;
  if (curator.splits !== undefined) {
    if (!Array.isArray(curator.splits) || curator.splits.length < 1 || curator.splits.length > 3) {
      throw new HttpError(400, "stages.curator.splits needs one to three turns");
    }
    const ids = new Set([daily.turn_id, review?.content.turn_id, review?.structure.turn_id].filter((id) => id !== undefined));
    splits = curator.splits.map((turn, i) => attempt(turn, `curator.splits[${i}]`, ids));
  }
  let summarizer: NightStages["summarizer"];
  if (stages.summarizer !== undefined) {
    const report = jsonObject(stages.summarizer);
    const { result, reason } = stage(report, "summarizer");
    if (!Array.isArray(report.turns) || report.turns.length > 15) throw new HttpError(400, "stages.summarizer needs up to 15 turns");
    if ((result === "skipped") !== (verifier.result !== "done") || (result === "skipped" && report.turns.length > 0)) {
      throw new HttpError(400, "summarizer must skip all work unless verification succeeded");
    }
    if (result === "failed" && !reason?.trim()) throw new HttpError(400, "a failed summarizer needs a reason");
    const ids = new Set<string>();
    const turns = report.turns.map((value, i) => {
      const turn = attempt(value, `summarizer.turns[${i}]`, ids);
      if (turn.result === "failed" && result !== "failed") throw new HttpError(400, "a summary failure must fail the stage");
      return turn;
    });
    summarizer = { result, ...(reason === undefined ? {} : { reason }), turns };
  }
  return {
    reflection: stage(stages.reflection, "reflection"),
    verifier: stages.verifier === undefined ? { result: "skipped" } : {
      ...stage(verifier, "verifier"),
      ...(dropped_records === undefined ? {} : { dropped_records }),
    },
    curator: {
      ...daily,
      ...(splits && { splits }),
      ...(always_read_over_target === undefined ? {} : { always_read_over_target }),
      ...(review && { review }),
    },
    ...(summarizer === undefined ? {} : { summarizer }),
    session: stage(stages.session, "session"),
  };
}

function contextUsage(value: unknown): ContextUsage | undefined {
  if (value === undefined) return undefined;
  const { tokens, context_window } = jsonObject(value);
  if (typeof tokens !== "number" || !Number.isSafeInteger(tokens) || tokens < 0 || !positiveInteger(context_window)) {
    throw new HttpError(400, "context needs nonnegative integer tokens and a positive integer context_window");
  }
  return { tokens, context_window };
}

function positiveInteger(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value > 0;
}
