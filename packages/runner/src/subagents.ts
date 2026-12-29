// Sub-agents (ADR-0022): Pi sessions of their own that the main agent starts
// with its tools and the runner runs in the background. Each run of one goes
// from a request until it answers without calling a tool; then its last text
// goes to the main agent as a `self` event, and it waits for more words or to
// be closed. Their turns are not folded, and they have none of the main
// agent's own tools.
//
// Each sub-agent has a directory of its own under the config's subAgentDir,
// named by its name: agent.json, its record, and the files of its session.
// A name is used once, as the directory stays after the sub-agent is closed.
// The record keeps the notices the backend has not taken yet, so that a
// notice survives the runner stopping and is sent again with the same id.

import { randomUUID } from "node:crypto";
import { lstat, mkdir, readFile, stat } from "node:fs/promises";
import { join, resolve } from "node:path";

import { type ModelRuntime, parseFrontmatter, SessionManager } from "@earendil-works/pi-coding-agent";
import { type HeartbeatSubAgent, isSubAgentName, modelRef, type ModelSelection, type SubAgentNotice, type SubAgentStopReason, type TurnEndRequest } from "@penelope/contract";
import type { Backend } from "@penelope/sandbox-client";

import type { Config } from "./config.ts";
import type { Connector } from "./connectors.ts";
import type { SubAgentChoice } from "./model-settings.ts";
import { Outbox, type Pending, summaryLine } from "./outbox.ts";
import { type Assistant, lastAssistant, modelError, newSessionFileIn, openSession, type OpenSession, type PiSetup, requestError } from "./pi.ts";
import { type Places, subAgentSystemPrompt } from "./prompts.ts";
import { Activities, Turn } from "./turn.ts";
import { errorMessage } from "./util.ts";

export type SubAgentState = "running" | "waiting" | "closed";

/** What agent.json keeps of a sub-agent. */
export interface SubAgentRecord extends Partial<ModelSelection> {
  name: string;
  purpose: string;
  cwd: string;
  role?: string;
  /** Its session file. */
  session: string;
  state: SubAgentState;
  /** When the current open state began; absent on older records. */
  since?: string;
  /** How many times it has stopped: the number of its last notice. */
  stops: number;
  /** The turn of the run it is in, while it is running. */
  turn?: string;
  /** Notices the backend has not taken yet, oldest first. */
  pending: Pending<SubAgentNotice>[];
}

/** What a tool refuses; its message is the tool's error. */
export class SubAgentError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "SubAgentError";
  }
}

export interface StartRequest extends Partial<ModelSelection> {
  name: string;
  purpose: string;
  prompt: string;
  role?: string;
  cwd?: string;
}

type Changes = { [K in keyof ModelSelection]?: ModelSelection[K] | null };

function choice({ record, session }: Live, fallback: SubAgentChoice): SubAgentChoice {
  const keepSession = record.model === undefined && fallback.keepSession === true;
  const current = session?.session.model;
  const model = record.model ?? (keepSession && current ? modelRef(current) : fallback.model);
  const thinking = record.thinking ?? fallback.thinking;
  return { ...(model ? { model } : {}), ...(thinking ? { thinking } : {}), keepSession };
}

export interface SubAgentsOptions {
  config: Config;
  /** Pi's setup for a sub-agent's session: Pi's own tools and the shared provider limits. */
  setup: PiSetup;
  /** The main agent's client of the backend; each sub-agent calls it as itself. */
  backend: Backend;
  pauseSignal: () => AbortSignal;
  console: { enabled: boolean };
  connectors: () => Promise<{ dir: string; list: Connector[] } | undefined>;
  log: (line: string) => void;
  /** The first wait before a notice is sent again; it doubles up to 30 seconds. */
  retryMs: number;
}

interface Live {
  record: SubAgentRecord;
  backend: Backend;
  activities: Activities;
  session?: OpenSession;
  /** The run it is in. */
  run?: Promise<void>;
  choice?: SubAgentChoice;
  sending?: boolean;
  admission?: Promise<void>;
  closing: boolean;
}

/** A role's name is the name of a file in /memory/agents/. */
const ROLE = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;

/** How a turn went, as the turn's end tells it (docs/sandbox-api.md). */
type Outcome = Required<Pick<TurnEndRequest, "result">> & Pick<TurnEndRequest, "reason">;

const textOf = (message: Assistant | undefined) =>
  (message?.content ?? [])
    .filter((block) => block.type === "text")
    .map((block) => (block as { text: string }).text)
    .join("\n")
    .trim();

export class SubAgents {
  private readonly config: Config;
  private readonly setup: PiSetup;
  private readonly backend: Backend;
  private readonly console: SubAgentsOptions["console"];
  private readonly pauseSignal: () => AbortSignal;
  private readonly connectors: SubAgentsOptions["connectors"];
  private readonly log: (line: string) => void;
  private readonly outbox: Outbox<SubAgentRecord>;
  private readonly places: Places;
  /** Every sub-agent there has been, closed ones too. */
  private readonly agents = new Map<string, Live>();
  /** Names being started. */
  private readonly starting = new Set<string>();
  /** Runs and deliveries, which stopping waits for. */
  private readonly tasks = new Set<Promise<void>>();
  private readonly stopped = new AbortController();
  private stopping: Promise<void> | undefined;

  constructor(options: SubAgentsOptions) {
    this.config = options.config;
    this.setup = options.setup;
    this.backend = options.backend;
    this.connectors = options.connectors;
    this.pauseSignal = options.pauseSignal;
    this.console = options.console;
    this.log = options.log;
    this.outbox = new Outbox({
      root: this.config.subAgentDir, file: "agent.json", label: "sub-agent", key: (record) => record.name,
      log: options.log, retryMs: options.retryMs, signal: this.stopped.signal,
    });
    this.places = {
      memory: options.config.memoryDir,
      sources: options.config.sourcesDir,
      home: options.config.home,
      ...(options.config.ownerSkillsDir ? { ownerSkills: options.config.ownerSkillsDir } : {}),
      imageSkills: options.config.imageSkillsDir,
    };
  }

  /**
   * The sub-agents the last runner left. Each that is not closed is told to
   * the backend again; one that was running is waiting now, its cut turn is
   * ended and the main agent is told it was interrupted. Notices not taken
   * yet are sent again.
   */
  async restore(): Promise<void> {
    for await (const [name, record] of this.outbox.restore()) {
      record.pending ??= [];
      const live = this.live(record);
      this.agents.set(name, live);
      if (record.state !== "closed") {
        const cut = record.state === "running" ? record.turn : undefined;
        if (record.state === "running") {
          this.notice(record, "interrupted", "");
          record.state = "waiting";
          record.since = new Date().toISOString();
          delete record.turn;
          await this.outbox.save(record);
        }
        await this.status(live, false);
        if (cut) await this.endTurn(live.backend, cut, { result: "stopped", reason: "The runner stopped during the run." });
      }
      this.deliver(live);
    }
  }

  /** Records written during the main session, including those of agents since closed. */
  async recordsSince(since: number): Promise<string[]> {
    const paths: string[] = [];
    for (const { record } of this.agents.values()) {
      const file = await stat(record.session).catch((error: NodeJS.ErrnoException) => {
        if (error.code !== "ENOENT") throw error;
      });
      if (file?.isFile() && file.mtimeMs >= since) paths.push(record.session);
    }
    return paths.sort();
  }

  *modelOverrides(): Iterable<string> {
    for (const { record } of this.agents.values()) {
      if (record.state !== "closed" && record.model) yield record.model;
    }
  }

  models() {
    return this.setup.turnModels.subAgentModels();
  }

  private async checkModel(ref: string): Promise<void> {
    const { models } = await this.models();
    const refs = models.map(modelRef);
    if (!refs.includes(ref)) throw new SubAgentError(`Model ${ref} is unavailable. Available models: ${refs.join(", ") || "none"}.`);
  }

  /** Starts a sub-agent and returns once its run has begun. */
  async start(request: StartRequest): Promise<string> {
    const pause = this.pauseSignal();
    const { name, purpose } = request;
    if (!isSubAgentName(name)) {
      throw new SubAgentError(
        `${JSON.stringify(name)} cannot be a sub-agent's name: a name is lowercase letters, digits and "-", starts with a letter or a digit, is at most 63 characters long, and is not "main".`,
      );
    }
    const dir = this.outbox.dir(name);
    const taken = () => new SubAgentError(`There has been a sub-agent named ${name}; a name is used once, closed sub-agents' included.`);
    if (this.agents.has(name) || this.starting.has(name)) throw taken();
    this.starting.add(name);
    try {
      const existing = await lstat(dir).catch((error: NodeJS.ErrnoException) => {
        if (error.code !== "ENOENT") throw error;
      });
      if (existing) throw taken();
      let cwd: string;
      if (request.cwd !== undefined) {
        cwd = resolve(this.config.home, request.cwd);
        const info = await stat(cwd).catch(() => undefined);
        if (!info) throw new SubAgentError(`The working directory ${cwd} does not exist.`);
        if (!info.isDirectory()) throw new SubAgentError(`The working directory ${cwd} is not a directory.`);
      } else {
        cwd = join(this.config.home, "agents", name);
      }
      const role = await this.role(request.role);
      if (request.model !== undefined) await this.checkModel(request.model);
      pause.throwIfAborted();
      if (request.cwd === undefined) await mkdir(cwd, { recursive: true });
      await this.outbox.prepare();
      await mkdir(dir);
      const record: SubAgentRecord = {
        name,
        purpose,
        cwd,
        ...(request.role !== undefined ? { role: request.role } : {}),
        session: await newSessionFileIn(cwd, dir),
        state: "waiting",
        since: new Date().toISOString(),
        stops: 0,
        pending: [],
      };
      const live = this.live(record);
      live.session = await this.open(record, role.file);
      try {
        await this.begin(live, request.prompt, pause, request);
      } catch (error) {
        await live.session.close();
        throw new SubAgentError(`Could not start ${name}: ${errorMessage(error)} Its directory reserves the name. Choose a different name.`);
      }
      return `Started ${name}, working in ${cwd}.${role.note ? ` ${role.note}` : ""}`;
    } finally {
      this.starting.delete(name);
    }
  }

  /** Sends more words to a waiting sub-agent; returns once its run has begun. */
  async send({ name, text, ...changes }: Changes & { name: string; text: string }): Promise<string> {
    const pause = this.pauseSignal();
    const live = this.find(name);
    if (live.record.state !== "waiting" || live.sending || live.closing) {
      throw new SubAgentError(`${name} is running; words go only to a sub-agent that has stopped and is waiting.`);
    }
    live.sending = true;
    try {
      if (changes.model != null) await this.checkModel(changes.model);
      if (live.closing) throw new SubAgentError(`${name} is being closed.`);
      if (!live.session) {
        const role = await this.role(live.record.role);
        const session = await this.open(live.record, role.file);
        if (live.closing) {
          await session.close();
          throw new SubAgentError(`${name} is being closed.`);
        }
        live.session = session;
      }
      await this.begin(live, text, pause, changes);
      return `Sent to ${name}; it is running.`;
    } finally {
      delete live.sending;
    }
  }

  /** The sub-agents that are not closed. */
  async list() {
    const fallback = await this.setup.turnModels.subAgentDefault();
    return [...this.agents.values()]
      .filter((live) => live.record.state !== "closed")
      .map(live => {
        const { name, state, purpose, cwd } = live.record;
        const { model, thinking } = state === "running" ? live.choice ?? live.record : choice(live, fallback);
        return { name, state, purpose, cwd, model: model ?? null, thinking: thinking ?? null };
      });
  }

  /** The open sub-agents whose current state has a known start time. */
  heartbeatState(): HeartbeatSubAgent[] {
    const items: HeartbeatSubAgent[] = [];
    for (const { record: { name, purpose, state, since } } of this.agents.values()) {
      if ((state === "running" || state === "waiting") && since !== undefined) items.push({ name, purpose, state, since });
    }
    return items;
  }

  /** Closes a sub-agent, cancelling the run it is in. */
  async close(name: string): Promise<string> {
    const live = this.find(name);
    if (live.closing) throw new SubAgentError(`${name} is being closed.`);
    live.closing = true;
    if (live.admission) await live.admission;
    if (live.run) {
      await live.session?.session.abort();
      await live.run;
    }
    live.record.state = "closed";
    delete live.record.since;
    delete live.record.turn;
    await this.outbox.save(live.record);
    await live.session?.close();
    delete live.session;
    await this.status(live, true);
    return `Closed ${name}.`;
  }

  /**
   * Cancels the runs and the deliveries as the runner stops. A cancelled run
   * stays running in its record, for the next runner to tell.
   */
  stop(): Promise<void> {
    this.stopping ??= (async () => {
      this.stopped.abort();
      for (const live of this.agents.values()) if (live.run) await live.session?.session.abort();
      while (this.tasks.size > 0) await Promise.allSettled([...this.tasks]);
      for (const live of this.agents.values()) {
        const { name } = live.record;
        await this.outbox.saved(name)?.catch((error: unknown) => this.log(`record of ${name} not written: ${errorMessage(error)}`));
        await live.session?.close();
      }
    })();
    return this.stopping;
  }

  // ── Within ──

  private live(record: SubAgentRecord): Live {
    const backend = this.backend.as(record.name);
    return { record, backend, activities: new Activities(backend, this.log, this.console), closing: false };
  }

  private find(name: string): Live {
    const live = this.agents.get(name);
    if (!live) throw new SubAgentError(`There is no sub-agent named ${name}.`);
    if (live.record.state === "closed") throw new SubAgentError(`${name} is closed.`);
    return live;
  }

  /**
   * The body of the role's file, or of default.md without a role. A role
   * that cannot be read refuses the start; default.md that cannot be read
   * leaves the fixed part alone, with a note.
   */
  private async role(role: string | undefined): Promise<{ file?: { path: string; body: string }; note?: string }> {
    if (role !== undefined && (!ROLE.test(role) || role.includes(".."))) {
      throw new SubAgentError(`${JSON.stringify(role)} is not the name of a role: a role is a file ${join(this.config.memoryDir, "agents")}/<role>.md.`);
    }
    const path = join(this.config.memoryDir, "agents", `${role ?? "default"}.md`);
    let problem: string;
    try {
      const info = await stat(path);
      if (!info.isFile()) {
        problem = `${path} is not a file`;
      } else if (info.size > this.config.promptFileMaxBytes) {
        problem = `${path} is ${info.size} bytes, over the ${this.config.promptFileMaxBytes} bytes a system prompt takes from one file`;
      } else {
        const { frontmatter, body } = parseFrontmatter<Record<string, unknown>>(await readFile(path, "utf8"));
        const named = (key: string) => typeof frontmatter[key] === "string" && (frontmatter[key] as string).trim() !== "";
        if (named("name") && named("description")) return { file: { path, body } };
        problem = `${path} has no name and description in its front matter`;
      }
    } catch (error) {
      problem = (error as NodeJS.ErrnoException).code === "ENOENT" ? `${path} does not exist` : `${path} cannot be read: ${errorMessage(error)}`;
    }
    if (role !== undefined) throw new SubAgentError(`The role ${role} cannot be used: ${problem}.`);
    return { note: `${problem[0]!.toUpperCase()}${problem.slice(1)}, so its system prompt has the fixed part alone.` };
  }

  private async open(record: SubAgentRecord, role: { path: string; body: string } | undefined): Promise<OpenSession> {
    const connectors = await this.connectors();
    const prompt = subAgentSystemPrompt(
      this.config.identity,
      this.places,
      { name: record.name, purpose: record.purpose, cwd: record.cwd, ...(role ? { role } : {}) },
      { bashTimeoutSeconds: this.config.bashTimeoutSeconds, ...(connectors ? { connectors } : {}) },
    );
    const dir = this.outbox.dir(record.name);
    const setup = {
      ...this.setup,
      modelRuntime: keepingRegisteredVirtualModels(this.setup.modelRuntime),
      diskExtensions: { log: (line: string) => this.log(`sub-agent ${record.name}: ${line}`) },
    };
    return openSession(setup, prompt, SessionManager.open(record.session, dir, record.cwd), record.cwd);
  }

  private async begin(live: Live, input: string, pause: AbortSignal, changes: Changes): Promise<void> {
    const admission = this.admit(live, input, pause, changes);
    // Close, shutdown and notice receipts wait for the commit or rollback. Only the tool gets the error.
    live.admission = admission.catch(() => {});
    this.track(live.admission);
    try {
      await admission;
    } finally {
      delete live.admission;
    }
  }

  private async admit(live: Live, input: string, pause: AbortSignal, changes: Changes): Promise<void> {
    const stop = AbortSignal.any([this.stopped.signal, pause]);
    stop.throwIfAborted();
    const turnId = randomUUID();
    const next: SubAgentRecord = { ...live.record, state: "running", since: new Date().toISOString(), turn: turnId };
    if (changes.model === null) delete next.model;
    else if (changes.model !== undefined) next.model = changes.model;
    if (changes.thinking === null) delete next.thinking;
    else if (changes.thinking !== undefined) next.thinking = changes.thinking;
    const first = !this.agents.has(next.name);
    await this.outbox.save(next).catch((error: unknown) => {
      throw new SubAgentError(`Could not save the run of ${next.name}: ${errorMessage(error)}`);
    });
    if (live.closing || stop.aborted) {
      await this.outbox.save(first ? { ...live.record, state: "closed" } : live.record);
      throw new SubAgentError(`Run of ${next.name} cancelled before it started.`);
    }
    live.record = next;
    delete live.choice;
    if (first) this.agents.set(next.name, live);
    const run = this.run(live, input, pause, turnId, first).catch((error: unknown) => this.log(`sub-agent ${next.name}: ${errorMessage(error)}`));
    live.run = run;
    this.track(run.finally(() => {
      if (live.run === run) delete live.run;
    }));
  }

  private async run(live: Live, input: string, pause: AbortSignal, turnId: string, first: boolean): Promise<void> {
    const { record } = live;
    if (first) await this.status(live, false);
    const opened = live.session!;
    const { session } = opened;
    const loop = opened.beginTurn();
    const turn = new Turn(turnId, session, live.backend, live.activities, this.log, pause);
    let reason: SubAgentStopReason = "stopped";
    let text = "";
    let cancelled = false;
    try {
      const stop = AbortSignal.any([this.stopped.signal, pause]);
      let problem: string | undefined;
      if (!stop.aborted) {
        live.choice = choice(live, await this.setup.turnModels.subAgentDefault(stop));
        if (!stop.aborted && !live.closing) problem = await this.setup.turnModels.applySubAgent(session, live.choice, stop);
      }
      if (stop.aborted || live.closing) {
        cancelled = true;
      } else if (problem) {
        [reason, text] = ["failed", problem];
      } else {
        await session.prompt(input);
        const last = lastAssistant(session.messages);
        if (last?.stopReason === "aborted" || (live.closing && loop.reason)) cancelled = true;
        else if (loop.reason) [reason, text] = ["failed", loop.reason];
        else if (last?.stopReason === "error") [reason, text] = ["failed", modelError(last, "The model's request failed.")];
        else text = textOf(last);
      }
    } catch (error) {
      [reason, text] = ["failed", requestError(session.model, error)];
    } finally {
      turn.stopRecording();
      if (loop.reason) session.clearQueue();
    }
    // Cut by the runner stopping: the next runner ends the turn and tells the main agent.
    if (!pause.aborted && this.stopped.signal.aborted && (cancelled || reason === "failed")) return;
    let outcome: Outcome = { result: "done" };
    if (pause.aborted) {
      outcome = { result: "stopped", reason: "Paused by the owner." };
    } else if (live.closing && cancelled) {
      outcome = { result: "stopped", reason: "Closed by subagent_close." };
    } else {
      if (cancelled) [reason, text] = ["failed", "The run was cancelled."];
      if (reason === "failed") outcome = { result: "failed", reason: text };
    }
    if (!live.closing) {
      if (!pause.aborted) this.notice(record, reason, text);
      record.state = "waiting";
      record.since = new Date().toISOString();
      delete record.turn;
      await this.outbox.save(record);
    }
    await opened.finishTurn(outcome.result);
    await turn.end(outcome);
    if (!live.closing) this.deliver(live);
  }

  private notice(record: SubAgentRecord, reason: SubAgentStopReason, text: string): void {
    record.stops++;
    record.pending.push({
      id: `${record.name}/${record.stops}`,
      summary: summaryLine(text) || reason,
      payload: { reason, purpose: record.purpose, text },
    });
  }

  private deliver(live: Live): void {
    const task = this.outbox.deliver(live.record.pending, {
      send: (notice) => live.backend.selfEvent(notice),
      failed: (notice, error) => this.log(`notice ${notice.id} not sent: ${errorMessage(error)}`),
      accepted: async () => {
        if (live.admission) await live.admission;
        await this.outbox.save(live.record);
      },
    });
    if (task) this.track(task);
  }

  /** The end of a turn a runner left: the activity for the UI, then the call that commits /memory. */
  private async endTurn(backend: Backend, turnId: string, outcome: Outcome): Promise<void> {
    await backend
      .activity([{ kind: "turn_end", at: new Date().toISOString(), turn_id: turnId }])
      .catch((error: unknown) => this.log(`activity of ${backend.agent} not sent: ${errorMessage(error)}`));
    await backend.turnEnd({ turn_id: turnId, ...outcome }).catch((error: unknown) => this.log(`turn end of ${backend.agent} not sent: ${errorMessage(error)}`));
  }

  private async status(live: Live, closed: boolean): Promise<void> {
    try {
      await live.backend.subAgentStatus({ purpose: live.record.purpose, closed });
    } catch (error) {
      this.log(`status of ${live.record.name} not sent: ${errorMessage(error)}`);
    }
  }

  private track(task: Promise<void>): void {
    this.tasks.add(task);
    void task.finally(() => this.tasks.delete(task));
  }
}

/**
 * The shared ModelRuntime as a sub-agent's session sees it: a virtual model already registered, by her own session
 * loading the same owner extension, stays as it is. Pi binds a virtual model's route to the extension runtime that
 * registered it, and disposing a sub-agent's session invalidates that runtime; had the sub-agent's registration
 * replaced hers, every later turn of hers would fail with "This extension ctx is stale". The sub-agent routes through
 * her registration instead, which lives as long as her session.
 */
// shortcut: a virtual model only a sub-agent registers stays in the runtime after its session is disposed, stale; fine
// while the owner's extensions are the same for her and the sub-agents. Unregister it on close if they ever differ.
export function keepingRegisteredVirtualModels(runtime: ModelRuntime): ModelRuntime {
  return new Proxy(runtime, {
    get(target, key) {
      if (key === "registerVirtualModel") {
        return (definition: Parameters<ModelRuntime["registerVirtualModel"]>[0]) => {
          if (!target.getModel(definition.provider, definition.id)) target.registerVirtualModel(definition);
        };
      }
      // A sub-agent's extension removing a virtual model would remove hers.
      if (key === "unregisterVirtualModel") return () => {};
      const value: unknown = Reflect.get(target, key, target);
      return typeof value === "function" ? value.bind(target) : value;
    },
  });
}
