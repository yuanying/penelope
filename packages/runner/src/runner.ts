// The runner: it takes events from the backend and makes turns of them in her
// one session (ADR-0002), reports what happens in each turn, and switches the
// session at night (ADR-0007).
//
// One turn is one run of Pi: from the prompt until Pi will not go on by
// itself. Sleep leaves pending steers and follow-ups for redelivery
// (ADR-0147). Only the events of the finished turn are acked.

import { randomUUID } from "node:crypto";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";

import type { ImageContent } from "@earendil-works/pi-ai";
import { type AgentSession, type AgentSessionEvent, calculateContextTokens, type ModelRuntime, type SettingsManager } from "@earendil-works/pi-coding-agent";
import {
  type ContextUsage,
  type ControlPayload,
  type DeliveredEvent,
  type MemoryReadsSnapshot,
  modelRef,
  type NightStage,
  type NightStages,
  type NightTurnStage,
  type PollResponse,
  type TurnEndRequest,
} from "@penelope/contract";
import { type Backend, BackendError, type HouseConnection } from "@penelope/sandbox-client";

import { ANSWER_REMINDER, AnswerReminder } from "./answer-reminder.ts";
import { ClaudeBridgeUnavailable } from "./claude-bridge.ts";
import type { Config } from "./config.ts";
import { type Connector, readConnectors } from "./connectors.ts";
import { MemoryExtensionTrials } from "./extensions.ts";
import { FOLD_ASK, foldExtension, TURN_END } from "./fold.ts";
import { withHeartbeatPending } from "./heartbeat-pending.ts";
import { movedOut } from "./house-tools.ts";
import { inlineImages } from "./images.ts";
import { Jobs } from "./jobs.ts";
import { shareMemory } from "./memory-permissions.ts";
import { TurnModels } from "./model-settings.ts";
import { Night } from "./night.ts";
import {
  lastAssistant,
  modelError,
  newSessionFile,
  openFile,
  openSession,
  type OpenSession,
  type PiSetup,
  readState,
  requestError,
  type SessionState,
  writeState,
} from "./pi.ts";
import { foldAskInput, type Places, readPromptFiles, systemPrompt } from "./prompts.ts";
import { promptGuidanceExtension } from "./prompt-guidance.ts";
import { RequestContexts } from "./request-context.ts";
import { SubAgents } from "./subagents.ts";
import { backendTools, jobTools, subAgentTools } from "./tools.ts";
import { Activities, Turn } from "./turn.ts";
import { formatEvents, withRunnerNotes } from "./turn-input.ts";
import { errorMessage } from "./util.ts";

export interface RunnerOptions {
  config: Config;
  backend: Backend;
  house?: HouseConnection;
  modelRuntime: ModelRuntime;
  settings: () => SettingsManager;
  imageLimits?: ReadonlyMap<string, number>;
  promptGuidance?: ReadonlySet<string>;
  log?: (line: string) => void;
  /** Override the retry delay for paused polls, sub-agent notices and job ends. */
  retryMs?: number;
}

/** How a turn went, as its end tells the backend (docs/sandbox-api.md, "ターンの結果ときっかけ"). */
type Outcome = Required<Pick<TurnEndRequest, "result">> & Pick<TurnEndRequest, "reason">;

/** What a turn is made of: events of her day, or a step of the nightly switch. */
type TurnKind =
  | { day: DeliveredEvent[]; images?: ImageContent[] }
  | { night: { seq: number; stage: NightTurnStage }; afterCommit?: (turnId: string) => Promise<void> };

function nightlyPayload(event: DeliveredEvent): ControlPayload | undefined {
  const payload = (event.source === "control" && event.inline ? event.payload : undefined) as ControlPayload | undefined;
  return payload?.kind === "nightly" ? payload : undefined;
}

type TurnInput = { events: DeliveredEvent[]; text?: string };

class DayTurn {
  private readonly session: AgentSession;
  readonly seqs: number[];
  readonly queued: Promise<void>[] = [];
  readonly answers = new AnswerReminder();
  readonly contexts = new RequestContexts();
  private readonly pending = new Set<TurnInput>();
  sleepRequested = false;

  constructor(session: AgentSession, text: string, events: DeliveredEvent[]) {
    this.session = session;
    this.seqs = events.map((event) => event.seq);
    this.pending.add({ text, events });
    this.contexts.input(text, events);
  }

  requestSleep(): void {
    this.sleepRequested = true;
    this.session.clearQueue();
  }

  receive(events: DeliveredEvent[]): TurnInput {
    const input: TurnInput = { events };
    this.pending.add(input);
    this.seqs.push(...events.map((event) => event.seq));
    return input;
  }

  async queue(input: TurnInput, text: string, images?: ImageContent[]): Promise<void> {
    if (this.sleepRequested) return;
    input.text = text;
    this.contexts.input(text, input.events);
    if (input.events.some((event) => event.delivery === "now")) await this.session.steer(text, images);
    else await this.session.followUp(text, images);
    // Pi may have been running an async input handler when sleep arrived.
    if (this.sleepRequested) this.session.clearQueue();
  }

  deferred(): Set<number> {
    return new Set([...this.pending].flatMap(({ events }) => events.map(({ seq }) => seq)));
  }

  observe(event: AgentSessionEvent): void {
    if (event.type === "message_start" && event.message.role === "user") {
      const { content } = event.message;
      const text = typeof content === "string" ? content : content.flatMap((part) => part.type === "text" ? [part.text] : []).join("\n");
      for (const input of this.pending) {
        // Pi can append image hints, and the runner can join queued inputs.
        if (input.text && text.includes(input.text)) {
          this.answers.delivered(input.events);
          this.pending.delete(input);
        }
      }
    }
    this.answers.observe(event);
  }
}

const sleep = (ms: number, signal: AbortSignal) => delay(ms, undefined, { signal }).catch(() => {});

export class Runner {
  private readonly config: Config;
  private readonly backend: Backend;
  private readonly house: HouseConnection | undefined;
  private readonly setup: PiSetup;
  private readonly log: (line: string) => void;
  private readonly places: Places;
  private readonly subAgents: SubAgents;
  private readonly jobs: Jobs;
  private readonly extensionTrials: MemoryExtensionTrials;
  private readonly night: Night;

  private session: OpenSession | undefined;
  private state: SessionState | undefined;
  /** The turn under way, which a reply is recorded in. */
  private turn: Turn | undefined;
  private day: DayTurn | undefined;
  private readonly console = { enabled: false };
  private daytimePrompt: { movedOut: boolean; consoleEnabled: boolean; house: boolean } | undefined;
  /** Her turns' activities, one after another across turns. */
  private readonly activities: Activities;
  /** Events being handled or handled: a second delivery of one is dropped. */
  private readonly taken = new Set<number>();
  private readonly inbox: DeliveredEvent[] = [];
  private wake: (() => void) | undefined;
  /** While the request before folding is answered, no tool runs. */
  private asking = false;
  /** How many ended turns the last model call had folded. */
  private folded = 0;
  private stopping = false;
  private pause = new AbortController();
  private readonly pausedPollMs: number;

  constructor(options: RunnerOptions) {
    this.config = options.config;
    this.pausedPollMs = options.retryMs ?? 3_000;
    this.backend = options.backend;
    this.house = options.house;
    this.log = options.log ?? ((line) => process.stderr.write(`${line}\n`));
    this.activities = new Activities(this.backend, this.log, this.console);
    this.backend.beforeTurnEnd(() => shareMemory(this.config.memoryDir, this.log));
    this.extensionTrials = new MemoryExtensionTrials(join(this.config.home, ".penelope-extension-trials.json"), this.log);
    const { nightModel, nightThinkingLevel } = options.config;
    const turnModels = new TurnModels(options.modelRuntime, this.backend, this.log, {
      ...(nightModel ? { model: modelRef(nightModel) } : {}),
      ...(nightThinkingLevel ? { thinking: nightThinkingLevel } : {}),
    });
    const pi = { config: options.config, modelRuntime: options.modelRuntime, turnModels, settings: options.settings, log: this.log, imageLimits: options.imageLimits };
    // A sub-agent has Pi's tools alone, and its turns are not folded.
    this.subAgents = new SubAgents({
      config: options.config,
      setup: { ...pi, tools: [], extensions: [] },
      backend: options.backend,
      connectors: () => this.connectors(),
      pauseSignal: () => this.pause.signal,
      console: this.console,
      log: this.log,
      retryMs: options.retryMs ?? 1000,
    });
    // Only the main agent has jobs: their ends reach only it (ADR-0030).
    this.jobs = new Jobs({
      home: options.config.home,
      dir: options.config.jobDir,
      limits: options.config.jobs,
      backend: options.backend,
      log: this.log,
      retryMs: options.retryMs ?? 1000,
    });
    this.setup = {
      ...pi,
      tools: [
        ...backendTools(this.backend, {
          home: this.config.home,
          ...(this.house ? { house: this.house } : {}),
          recordHouseReply: (speech_id) => {
            const turn = this.turn;
            turn?.send({ kind: "house_reply", turn_id: turn.id, at: new Date().toISOString(), speech_id });
          },
        }),
        ...subAgentTools(this.subAgents), ...jobTools(this.jobs, options.config.jobs),
      ],
      extensions: [
        ...(options.promptGuidance?.size || this.house
          ? [promptGuidanceExtension(options.promptGuidance, this.config.memoryDir, () => this.daytimePrompt)]
          : []),
        foldExtension({
          folding: () => options.config.turnFold,
          asking: () => this.asking,
          folded: (count) => (this.folded = count),
        }, options.config),
      ],
    };
    this.places = {
      memory: options.config.memoryDir,
      sources: options.config.sourcesDir,
      home: options.config.home,
      ...(options.config.ownerSkillsDir ? { ownerSkills: options.config.ownerSkillsDir } : {}),
      imageSkills: options.config.imageSkillsDir,
    };
    this.night = new Night({
      setup: this.setup,
      places: this.places,
      backend: this.backend,
      turn: (session, input, turnOptions) => this.turnOf(session, input, turnOptions),
      subAgentRecords: (since) => this.subAgents.recordsSince(since),
    });
  }

  /** Runs until `signal` aborts. */
  async run(signal: AbortSignal): Promise<void> {
    await this.extensionTrials.restore();
    await Promise.all([this.subAgents.restore(), this.jobs.restore()]);
    signal.addEventListener("abort", () => {
      this.stopping = true;
      this.wake?.();
      this.session?.session.clearQueue();
      void this.session?.session.abort();
      void this.subAgents.stop();
      void this.jobs.stop();
    });
    try {
      let wait = 1000;
      while (!signal.aborted) {
        try {
          const { enabled } = await this.backend.consoleAvailability(AbortSignal.any([signal, AbortSignal.timeout(5000)]));
          this.console.enabled = enabled;
          break;
        } catch (error) {
          if (signal.aborted) return;
          this.log(`console availability not read: ${errorMessage(error)}`);
          await sleep(wait, signal);
          wait = Math.min(wait * 2, 30_000);
        }
      }
      if (signal.aborted) return;
      await this.open();
      await Promise.all([this.poll(signal), this.work(signal)]);
    } finally {
      await this.subAgents.stop();
      await this.jobs.stop();
      await this.session?.close();
    }
  }

  /** The connectors' documents as they are now; none without a directory. */
  private async connectors(): Promise<{ dir: string; list: Connector[] } | undefined> {
    const dir = this.config.connectorsDir;
    if (!dir) return undefined;
    const { connectors: list, skipped } = await readConnectors(dir);
    for (const { path, reason } of skipped) this.log(`connector left out: ${path} ${reason}`);
    return { dir, list };
  }

  private async mainPrompt(): Promise<string> {
    const files = await readPromptFiles(this.config.memoryDir, this.config.promptFileMaxBytes);
    const connectors = await this.connectors();
    return systemPrompt(this.config.identity, this.places, files, {
      bashTimeoutSeconds: this.config.bashTimeoutSeconds,
      folding: this.config.turnFold,
      house: this.house !== undefined,
      consoleEnabled: this.console.enabled,
      slackSources: this.config.slack.sources,
      ...(connectors ? { connectors } : {}),
    });
  }

  private async openMainSession(file: string): Promise<OpenSession> {
    return openSession(
      {
        ...this.setup,
        diskExtensions: { trials: this.extensionTrials, log: this.log },
        requestContexts: () => this.day?.contexts,
      },
      await this.mainPrompt(),
      openFile(this.config, file),
    );
  }

  /** Her session as the last run left it, or a new one. */
  private async open(): Promise<void> {
    this.state = await readState(this.config);
    if (!this.state) {
      this.state = { file: await newSessionFile(this.config) };
      await writeState(this.config, this.state);
    }
    this.session = await this.openMainSession(this.state.file);
  }

  // ── Taking events ──

  private async poll(signal: AbortSignal): Promise<void> {
    let after = 0;
    let failures = 0;
    while (!signal.aborted) {
      let response: PollResponse;
      try {
        await this.setup.turnModels.report(signal);
        if (signal.aborted) return;
        response = await this.backend.poll(after, this.config.pollWaitSeconds, signal);
        failures = 0;
      } catch (error) {
        if (signal.aborted) return;
        failures++;
        this.log(`poll failed: ${(error as Error).message}`);
        await sleep(Math.min(1000 * 2 ** (failures - 1), 30_000), signal);
        continue;
      }
      if (signal.aborted) return;
      if (response.paused) {
        this.day = undefined;
        this.inbox.length = 0;
        this.taken.clear();
        this.pause.abort();
        await sleep(this.pausedPollMs, signal);
        continue;
      }
      if (this.pause.signal.aborted) this.pause = new AbortController();
      const fresh = response.events.filter((event) => !this.taken.has(event.seq));
      for (const event of fresh) {
        this.taken.add(event.seq);
        after = Math.max(after, event.seq);
      }
      if (fresh.length > 0) this.deliver(fresh);
    }
  }

  /** Into the running turn when there is one, else into the inbox for the next. */
  private deliver(events: DeliveredEvent[]): void {
    const turn = this.day;
    const control = events.some((event) => event.source === "control");
    if (turn && control && events.some(nightlyPayload)) turn.requestSleep();
    if (!turn || control || this.inbox.length > 0) {
      this.inbox.push(...events);
      this.wake?.();
      return;
    }
    // A `now` brings the batched events handed over with it into the same
    // steer, so that the turn sees it with what led up to it. Batched events
    // alone follow the turn.
    const input = turn.receive(events);
    turn.queued.push(this.input(events).then(([text, images]) => {
      if (this.day !== turn || this.stopping) return;
      return turn.queue(input, text, images);
    }));
  }

  /** The text of the events, and the images of the owner's messages among them. */
  private async input(events: DeliveredEvent[]): Promise<[string, ImageContent[] | undefined]> {
    const images = await inlineImages(events, this.config.imageMaxBytes);
    const slack = this.config.slack;
    const drawing = slack.sources.length > 0 ? { sources: new Set(slack.sources), sourcesDir: this.config.sourcesDir, maxChars: slack.maxChars, log: this.log } : undefined;
    const enriched = withHeartbeatPending(events, this.jobs, this.subAgents, this.log);
    return [formatEvents(enriched, drawing ? { slack: drawing } : undefined), images.length > 0 ? images : undefined];
  }

  // ── Making turns ──

  private async work(signal: AbortSignal): Promise<void> {
    while (!signal.aborted) {
      if (this.inbox.length === 0) {
        await new Promise<void>((resolve) => (this.wake = resolve));
        this.wake = undefined;
        continue;
      }
      const first = this.inbox[0]!;
      if (first.source === "control") {
        this.inbox.shift();
        await this.control(first);
        continue;
      }
      const until = this.inbox.findIndex((event) => event.source === "control");
      const events = this.inbox.splice(0, until < 0 ? this.inbox.length : until);
      const pause = this.pause.signal;
      const [text, images] = await this.input(events);
      if (pause.aborted || signal.aborted) continue;
      await this.turnOf(this.session!.session, text, { day: events, ...(images ? { images } : {}) });
    }
  }

  /**
   * One turn: Pi runs `input`, and what comes during it joins it. Then the
   * backend is told the turn ended (it commits /memory), and the events are
   * acked unless running Pi threw. A provider error returned by Pi or an
   * unavailable saved Claude bridge selection is a finished attempt. The end
   * tells how the turn went and what was handed into it, for the activity
   * record (ADR-0038); that is also what this returns.
   *
   * A turn of her day is made of events, in her session: events can join it,
   * and when it ends it is marked so that it is folded from then on
   * (ADR-0015). The request before folding is for turns that called a tool
   * but wrote no text (ADR-0071). The nightly turns are none of that.
   */
  private async turnOf(session: AgentSession, input: string, kind: TurnKind): Promise<Outcome & { turn_id: string }> {
    const main = this.session?.session === session ? this.session : undefined;
    let day: DayTurn | undefined;
    let handed: Pick<TurnEndRequest, "seqs" | "night">;
    if ("day" in kind) {
      day = new DayTurn(session, input, kind.day);
      handed = { seqs: day.seqs };
    } else {
      handed = { night: kind.night };
    }
    const previous = lastAssistant(session.messages);
    const previousModelError = previous?.stopReason === "error" ? modelError(previous) : undefined;
    const pause = this.pause.signal;
    let spoke = false;
    let called = false;
    let compactions = 0;
    let context: ContextUsage | undefined;
    const turn = new Turn(randomUUID(), session, this.backend, this.activities, this.log, pause, (event) => {
      day?.observe(event);
      if (event.type === "message_update" && event.assistantMessageEvent.type === "text_end") {
        spoke ||= event.assistantMessageEvent.content.trim() !== "";
      } else if (event.type === "message_update" && event.assistantMessageEvent.type === "toolcall_end") {
        called = true;
      } else if (event.type === "compaction_end" && event.result && !event.aborted) {
        compactions++;
        context = undefined;
      } else if (day && event.type === "message_end" && event.message.role === "assistant") {
        const { stopReason, usage } = event.message;
        const tokens = calculateContextTokens(usage);
        const context_window = session.model?.contextWindow;
        if (stopReason !== "aborted" && stopReason !== "error"
          && Number.isSafeInteger(tokens) && tokens > 0
          && context_window !== undefined && Number.isSafeInteger(context_window) && context_window > 0) {
          context = { tokens, context_window };
        }
      }
    });
    this.turn = turn;
    let preparing: string | undefined;
    try {
      const notices = await main?.beforeTurn() ?? [];
      const [status, outside] = await Promise.all([
        day ? this.backend.status(AbortSignal.any([pause, AbortSignal.timeout(5_000)])).catch((error: unknown) => {
          if (!pause.aborted && !(error instanceof BackendError && error.status === 404)) this.log(`status not read: ${errorMessage(error)}`);
          return undefined;
        }) : undefined,
        day && this.house ? movedOut(this.house, pause) : false,
      ]);
      this.daytimePrompt = day ? { movedOut: outside, consoleEnabled: this.console.enabled, house: !!this.house } : undefined;
      input = withRunnerNotes(input, notices, previousModelError, status);
    } catch (error) {
      preparing = `Could not reload extensions: ${errorMessage(error)}`;
    }
    this.folded = 0;
    let failed: "request" | "bridge-unavailable" | undefined;
    let thrown: string | undefined;
    let asked = false;
    let remindedAt: number | undefined;
    try {
      if (preparing !== undefined) throw new Error(preparing);
      if (this.stopping) throw new Error("The runner was stopping.");
      pause.throwIfAborted();
      await this.setup.turnModels.prepare(session, pause);
      pause.throwIfAborted();
      if (this.stopping) throw new Error("The runner was stopping.");
      if (day) {
        // Pi reloads both modes from settings when extensions change.
        session.agent.steeringMode = "all";
        session.agent.followUpMode = "all";
      }
      this.day = day;
      const queued = day?.queued ?? [];
      let text = input;
      let images = "day" in kind ? kind.images : undefined;
      for (;;) {
        await session.prompt(text, images ? { images } : undefined);
        images = undefined;
        // Pi may have finished before a steer or follow-up reached it; what is
        // left in its queue is run as a prompt of the same turn.
        let count = 0;
        while (count !== queued.length) {
          count = queued.length;
          await Promise.allSettled(queued);
        }
        if (pause.aborted || this.stopping || day?.sleepRequested || session.pendingMessageCount === 0) break;
        const { steering, followUp } = session.clearQueue();
        text = [...steering, ...followUp].join("\n\n");
      }
      // Like the fold request, this is part of the turn but takes no new events.
      this.day = undefined;
      if (day && !pause.aborted && !this.stopping && this.outcome(session, undefined).result === "done") {
        const notice = day.answers.notice();
        if (notice !== undefined) {
          remindedAt = day.answers.toolCalls;
          await session.sendCustomMessage({ customType: ANSWER_REMINDER, content: notice, display: false }, { triggerTurn: true });
        }
      }
    } catch (error) {
      if (!pause.aborted) {
        failed = error instanceof ClaudeBridgeUnavailable ? "bridge-unavailable" : "request";
        thrown = requestError(session.model, error);
        this.log(`turn ${turn.id} failed: ${thrown}`);
      }
    } finally {
      this.day = undefined;
      if (day && (pause.aborted || this.stopping || day.sleepRequested)) {
        await Promise.allSettled(day.queued);
        session.clearQueue();
      }
      if (day?.sleepRequested && !pause.aborted) {
        const deferred = day.deferred();
        for (const seq of deferred) this.taken.delete(seq);
        handed.seqs = day.seqs.filter((seq) => !deferred.has(seq));
      }
    }
    let outcome: Outcome = pause.aborted ? { result: "stopped" } : this.outcome(session, thrown);
    if (day && remindedAt !== undefined) this.log(day.answers.result(remindedAt, outcome.result));
    if (day && !failed) {
      if (remindedAt === undefined && outcome.result === "done" && this.config.turnFold && called && !spoke && !this.stopping) {
        asked = true;
        const asking = this.outcome(session, await this.ask(session, turn.id));
        if (asking.result !== "done") {
          outcome = { ...asking, reason: `The request before folding: ${asking.reason ?? ""}` };
        }
      }
      await session.sendCustomMessage({ customType: TURN_END, content: "", display: false });
    }
    if (pause.aborted) outcome = { result: "stopped", reason: "Paused by the owner." };
    this.daytimePrompt = undefined;
    turn.stopRecording();
    await main?.finishTurn(outcome.result);
    this.log(`turn ${turn.id}: folded ${this.folded}, asked ${asked ? "yes" : "no"}, compactions ${compactions}`);
    await turn.end({ ...outcome, ...handed, ...(context === undefined ? {} : { context }) }, "night" in kind ? kind.afterCommit : undefined);
    this.turn = undefined;
    const seqs = handed.seqs ?? [];
    if (failed === "request") {
      for (const seq of seqs) this.taken.delete(seq);
    } else if (!pause.aborted && outcome.result !== "stopped") {
      await this.ack(seqs);
    }
    return { ...outcome, turn_id: turn.id };
  }

  /**
   * How the run of a turn went, from what it threw and the model's last
   * answer. One the runner cut as it stops is stopped; one that is unclear
   * is failed, so that the owner sees it.
   */
  private outcome(session: AgentSession, thrown: string | undefined): Outcome {
    const last = lastAssistant(session.messages);
    if (this.stopping && (thrown !== undefined || last?.stopReason === "aborted")) {
      return { result: "stopped", reason: "The runner was stopping." };
    }
    if (thrown !== undefined) return { result: "failed", reason: thrown };
    if (last?.stopReason === "error") return { result: "failed", reason: modelError(last) };
    if (last?.stopReason === "aborted") return { result: "failed", reason: "The run was cancelled." };
    return { result: "done" };
  }

  /** The request before folding; what it threw, if it did. Events that come meanwhile wait for the next turn. */
  private async ask(session: AgentSession, turnId: string): Promise<string | undefined> {
    this.asking = true;
    try {
      await session.sendCustomMessage({ customType: FOLD_ASK, content: foldAskInput(), display: false }, { triggerTurn: true });
      return undefined;
    } catch (error) {
      const reason = requestError(session.model, error);
      this.log(`turn ${turnId}: the request before folding failed: ${reason}`);
      return reason;
    } finally {
      this.asking = false;
    }
  }

  private async ack(seqs: number[]): Promise<void> {
    if (seqs.length === 0) return;
    try {
      await this.backend.ack(seqs);
    } catch (error) {
      this.log(`ack not sent: ${(error as Error).message}`);
    }
  }

  // ── The nightly switch ──

  private async control(event: DeliveredEvent): Promise<void> {
    const payload = nightlyPayload(event);
    if (!payload) {
      this.log(`unknown control event ${event.seq}; acked without action`);
      await this.ack([event.seq]);
      return;
    }
    // A nightly event that comes again after its switch was made only needs telling.
    let report: { stages: NightStages; memory_reads?: MemoryReadsSnapshot } | undefined;
    if (this.state?.nightly !== event.seq) {
      const night = await this.night.run(event.seq, payload.review_date, this.session!.session, this.state!);
      this.state = night.state;
      await writeState(this.config, night.state).catch((error: unknown) => {
        // The rotation's write can still persist the checkpoint with the new session.
        this.log(`night checkpoint not saved: ${errorMessage(error)}`);
      });
      let session: NightStage;
      try {
        const state: SessionState = { ...night.state, file: await newSessionFile(this.config), nightly: event.seq, memoryReads: night.reads };
        const next = await this.openMainSession(state.file);
        try {
          await writeState(this.config, state);
        } catch (error) {
          await next.close();
          throw error;
        }
        await this.session?.close();
        this.session = next;
        this.state = state;
        session = { result: "done" };
      } catch (error) {
        this.log(`the new session could not start: ${errorMessage(error)}`);
        session = { result: "failed", reason: `The new session could not start: ${errorMessage(error)}` };
      }
      report = { stages: { ...night.stages, session }, ...(night.memory_reads === undefined ? {} : { memory_reads: night.memory_reads }) };
    }
    try {
      await this.backend.rotated({ seq: event.seq, ...report });
    } catch (error) {
      this.log(`rotation not sent: ${errorMessage(error)}`);
      this.taken.delete(event.seq);
      return;
    }
    // Without a new session the event is not acked: it comes again, and the night is run again.
    if (report && report.stages.session.result !== "done") {
      this.taken.delete(event.seq);
      return;
    }
    await this.ack([event.seq]);
  }
}
