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
  type PollResponse,
  type TurnEndRequest,
} from "@penelope/contract";
import { type Backend, BackendError, type HouseConnection } from "@penelope/sandbox-client";

import { ANSWER_REMINDER } from "./answer-reminder.ts";
import { ClaudeBridgeUnavailable, claudeLimitExtension } from "./claude-bridge.ts";
import type { Config } from "./config.ts";
import { type Connector, readConnectors } from "./connectors.ts";
import { offerDayLoop } from "./day-loop.ts";
import { DayTurn, deferReplay, trackDayInputs } from "./day-turn.ts";
import { MemoryExtensionTrials } from "./extensions.ts";
import { FOLD_ASK, foldExtension, TURN_END } from "./fold.ts";
import { withHeartbeatPending } from "./heartbeat-pending.ts";
import { movedOut, ReactionTargets } from "./house-tools.ts";
import { inlineImages } from "./images.ts";
import { Jobs } from "./jobs.ts";
import { shareMemory } from "./memory-permissions.ts";
import { TurnModels } from "./model-settings.ts";
import { Night, type NightTurnOptions } from "./night.ts";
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
import { foldAskInput, memoryIndexPrompt, type Places, readPromptFiles, recentMemoryPrompt, systemPrompt } from "./prompts.ts";
import { promptGuidanceExtension } from "./prompt-guidance.ts";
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
  | NightTurnOptions;

function nightlyPayload(event: DeliveredEvent): ControlPayload | undefined {
  const payload = (event.source === "control" && event.inline ? event.payload : undefined) as ControlPayload | undefined;
  return payload?.kind === "nightly" ? payload : undefined;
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
  private readonly reactionTargets = new ReactionTargets();
  private wake: (() => void) | undefined;
  /** While the request before folding is answered, no tool runs. */
  private asking = false;
  /** How many ended turns the last model call had folded. */
  private folded = 0;
  private stopping = false;
  private readonly stopLimits = new AbortController();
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
    }, () => this.subAgents.modelOverrides());
    const pi = {
      config: options.config, modelRuntime: options.modelRuntime, turnModels, settings: options.settings,
      log: this.log, promptGuidance: options.promptGuidance, imageLimits: options.imageLimits,
      claudeLimits: claudeLimitExtension(this.backend, this.stopLimits.signal),
    };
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
          reactionTargets: this.reactionTargets,
          recordHouseReply: (speech_id) => {
            const turn = this.turn;
            turn?.send({ kind: "house_reply", turn_id: turn.id, at: new Date().toISOString(), speech_id });
          },
        }),
        ...subAgentTools(this.subAgents), ...jobTools(this.jobs, options.config.jobs),
      ],
      extensions: [
        deferReplay,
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
      this.stopLimits.abort();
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
      this.stopLimits.abort();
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
    const { memoryDir, promptFileMaxBytes } = this.config;
    const recentMemory = this.config.recentMemory ? await recentMemoryPrompt(memoryDir, promptFileMaxBytes) : undefined;
    const files = await readPromptFiles(memoryDir, promptFileMaxBytes);
    const connectors = await this.connectors();
    return systemPrompt(this.config.identity, this.places, files, {
      recentMemory,
      memoryIndex: this.config.memoryTidy ? await memoryIndexPrompt(memoryDir, promptFileMaxBytes) : undefined,
      bashTimeoutSeconds: this.config.bashTimeoutSeconds,
      folding: this.config.turnFold,
      house: this.house !== undefined,
      consoleEnabled: this.console.enabled,
      slackSources: this.config.slack.sources,
      ...(connectors ? { connectors } : {}),
    });
  }

  private async openMainSession(file: string): Promise<OpenSession> {
    const main = await openSession(
      { ...this.setup, diskExtensions: { trials: this.extensionTrials, log: this.log } },
      await this.mainPrompt(),
      openFile(this.config, file),
    );
    trackDayInputs(main.session, () => this.day);
    return main;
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

  private hasNewNight(events: DeliveredEvent[]): boolean {
    return events.some(event => nightlyPayload(event) && event.seq !== this.state?.nightly);
  }

  /** Into the running turn when there is one, else into the inbox for the next. */
  private deliver(events: DeliveredEvent[]): void {
    const turn = this.day;
    const control = events.some((event) => event.source === "control");
    if (turn && control && events.some(nightlyPayload)) turn.deferInputs();
    if (control && this.hasNewNight(events)) {
      this.session?.events.emit("penelope:sleep", {});
    }
    if (!turn || control || this.inbox.length > 0) {
      this.inbox.push(...events);
      this.wake?.();
      return;
    }
    // A `now` brings the batched events handed over with it into the same
    // steer, so that the turn sees it with what led up to it. Batched events
    // alone follow the turn.
    turn.receive(events);
    turn.queued.push(this.input(events).then(([text, images]) => {
      if (this.day !== turn || this.stopping) return;
      return turn.queue(events, text, images);
    }));
  }

  /** The text of the events, and the images of the owner's messages among them. */
  private async input(events: DeliveredEvent[]): Promise<[string, ImageContent[] | undefined]> {
    if (this.house) this.reactionTargets.remember(events);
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
      await this.turnOf(this.session!, text, { day: events, ...(images ? { images } : {}) });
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
  private async turnOf(opened: OpenSession, input: string, kind: TurnKind): Promise<Outcome & { turn_id: string }> {
    const { session } = opened;
    const loop = opened.beginTurn();
    let day: DayTurn | undefined;
    let handed: Pick<TurnEndRequest, "seqs" | "night">;
    if ("day" in kind) {
      day = new DayTurn(session, kind.day, loop, this.log);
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
      if (event.type === "compaction_end" && event.result && !event.aborted) {
        compactions++;
        context = undefined;
      } else if (day && event.type === "message_end" && event.message.role === "assistant") {
        if (loop.lastToolResponse) day.deferInputs();
        const { content, stopReason, usage } = event.message;
        if (stopReason === "aborted" || stopReason === "error") return;
        spoke ||= content.some(part => part.type === "text" && part.text.trim() !== "");
        called ||= content.some(part => part.type === "toolCall");
        const tokens = calculateContextTokens(usage);
        const context_window = session.model?.contextWindow;
        if (Number.isSafeInteger(tokens) && tokens > 0
          && context_window !== undefined && Number.isSafeInteger(context_window) && context_window > 0) {
          context = { tokens, context_window };
        }
      }
    });
    this.turn = turn;
    let preparing: string | undefined;
    try {
      const notices = await opened.beforeTurn();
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
    let closeLoop: (() => void) | undefined;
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
        closeLoop = offerDayLoop({
          opened, day, turn, stop: AbortSignal.any([pause, this.stopLimits.signal]), agentDir: this.config.agentDir,
          log: this.log,
          sleeping: () => this.hasNewNight(this.inbox),
          // During the answer reminder the next input goes to the inbox, not Pi's queue.
          interrupted: () => day.interrupted || (remindedAt !== undefined && !day.deferring &&
            this.inbox.some(e => e.source !== "control" && e.delivery === "now")),
        });
      }
      this.day = day;
      const queued = day?.queued ?? [];
      let text = input;
      let images = "day" in kind ? kind.images : undefined;
      for (;;) {
        if (day) await day.prompt(text, images);
        else await session.prompt(text);
        if (loop.reason) break;
        images = undefined;
        // Pi may have finished before a steer or follow-up reached it; what is
        // left in its queue is run as a prompt of the same turn.
        let count = 0;
        while (count !== queued.length) {
          count = queued.length;
          await Promise.allSettled(queued);
        }
        if (pause.aborted || this.stopping || day?.deferring || session.pendingMessageCount === 0) break;
        const { steering, followUp } = session.clearQueue();
        text = [...steering, ...followUp].join("\n\n");
      }
      // Like the fold request, this is part of the turn but takes no new events.
      this.day = undefined;
      if (day && !pause.aborted && !this.stopping && this.outcome(session, loop.reason).result === "done") {
        const notice = day.answers.notice();
        if (notice !== undefined) {
          remindedAt = day.answers.toolCalls;
          await session.sendCustomMessage({ customType: ANSWER_REMINDER, content: notice, display: false }, { triggerTurn: true });
        }
      }
    } catch (error) {
      if (!pause.aborted && !loop.reason) {
        failed = error instanceof ClaudeBridgeUnavailable ? "bridge-unavailable" : "request";
        thrown = requestError(session.model, error);
        this.log(`turn ${turn.id} failed: ${thrown}`);
      }
    } finally {
      closeLoop?.();
      this.day = undefined;
      if (day && (failed === "request" || pause.aborted || this.stopping || day.deferring)) {
        await Promise.allSettled(day.queued);
        session.clearQueue();
      }
      if (day?.deferring && !pause.aborted) {
        const deferred = day.deferred();
        for (const seq of deferred) this.taken.delete(seq);
        handed.seqs = day.seqs.filter((seq) => !deferred.has(seq));
      }
    }
    let outcome: Outcome = pause.aborted ? { result: "stopped" } : this.outcome(session, loop.reason ?? thrown);
    if (day && remindedAt !== undefined) this.log(day.answers.result(remindedAt, outcome.result));
    if (day && !failed) {
      if (remindedAt === undefined && outcome.result === "done" && this.config.turnFold && called && !spoke && !this.stopping) {
        asked = true;
        const error = await this.ask(session, turn.id);
        const asking = this.outcome(session, loop.reason ?? error);
        if (loop.reason) {
          session.clearQueue();
          outcome = asking;
        } else if (asking.result !== "done") {
          outcome = { ...asking, reason: `The request before folding: ${asking.reason ?? ""}` };
        }
      }
      await session.sendCustomMessage({ customType: TURN_END, content: "", display: false });
    }
    if (pause.aborted) outcome = { result: "stopped", reason: "Paused by the owner." };
    if ("night" in kind && kind.complete) {
      const complete = kind.complete();
      if (kind.night.stage === "curator" && complete) outcome = { result: "done" };
      else if (outcome.result === "done" && !complete) {
        const reason = kind.night.stage === "curator" ? "The curator did not split or keep the file." : "The summary did not complete.";
        outcome = { result: "failed", reason };
      }
    }
    this.daytimePrompt = undefined;
    turn.stopRecording();
    await opened.finishTurn(outcome.result);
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
      const night = await this.night.run(event.seq, event.occurred_at, payload.review_date, this.session!, this.state!);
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
