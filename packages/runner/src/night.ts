// The nightly switch before her new session (ADR-0007): reflection in her
// day's session, then verification (ADR-0044) and curation (ADR-0050) in
// separate sessions. When enabled, summarization (ADR-0154) follows curation
// if verification succeeded. The runner opens a new session even after failures.

import { dayIn, type MemoryReadsSnapshot, type NightStages, type NightTurnReport, type NightTurnStage, type TurnResult } from "@penelope/contract";
import type { Backend } from "@penelope/sandbox-client";

import { memoryMap } from "./memory-map.ts";
import { MemoryMoves, repairMemoryReferences } from "./memory-moves.ts";
import { type MemoryRead, memoryReads, NIGHT_REFLECTION } from "./memory-reads.ts";
import { planArchive, reviewTopics, weekDiary } from "./memory-review.ts";
import { splitCandidates, splitTools } from "./memory-split.ts";
import { type DaytimeRecords, memoryChanges, memorySnapshot } from "./night-memory.ts";
import { nightTools } from "./night-tools.ts";
import { nightManager, openSession, type OpenSession, type PiSetup, type SessionState, writeState } from "./pi.ts";
import {
  alwaysReadLayer,
  curatorInput,
  curatorSystemPrompt,
  type Places,
  reflectionInput,
  reviewContentInput,
  reviewStructureInput,
  splitSystemPrompt,
  VERIFIER,
  verifierInput,
  verifierSystemPrompt,
} from "./prompts.ts";
import { recentMemoryFiles } from "./recent-memory.ts";
import { summarize, summarizerSystem } from "./summarizer.ts";
import { errorMessage } from "./util.ts";

export type NightTurnOptions = {
  night: { seq: number; stage: NightTurnStage };
  afterCommit?: (turnId: string) => Promise<void>;
  complete?: () => boolean;
};

/** One turn of the night in `session`, told to the backend as the step `night`. */
export type NightTurn = (
  session: OpenSession,
  input: string,
  options: NightTurnOptions,
) => Promise<{ result: TurnResult; reason?: string; turn_id: string }>;

export interface NightOptions {
  setup: PiSetup;
  places: Places;
  backend: Backend;
  turn: NightTurn;
  /** The sub-agents' session files written since a time, as originals for the verifier. */
  subAgentRecords: (since: number) => Promise<string[]>;
}

export interface NightResult {
  /** Every step but the new session, which the runner opens. */
  stages: Omit<NightStages, "session">;
  memory_reads?: MemoryReadsSnapshot;
  /** Her state with what the night keeps whether or not a new session opens. */
  state: SessionState;
  /** The reads the new session starts from. */
  reads: MemoryRead[];
}

type Review = { kind: "content"; date: string } | { kind: "structure" };

type OverTarget = NightStages["curator"]["always_read_over_target"];

/** A turn of the night as its step: a turn the runner cut is a step that did not get done. */
const stageOf = ({ result, reason, turn_id }: Awaited<ReturnType<NightTurn>>): NightTurnReport =>
  result === "done" ? { result, turn_id } : { result: "failed", reason: result === "stopped" ? `Stopped: ${reason}` : (reason ?? ""), turn_id };

const utcDay = (time: string): number => Math.floor(Date.parse(time) / 86_400_000);

/** The weekly review's two curator turns as the curator's step. The backend uses the aggregate and last turn ID in the activity record. */
function reviewStage(content: NightTurnReport, structure: NightTurnReport): NightStages["curator"] {
  const turn_id = structure.turn_id ?? content.turn_id;
  const reasons = [...new Set([content.reason, structure.reason].filter(Boolean))];
  return {
    review: { content, structure },
    result: content.result === "done" && structure.result === "done" ? "done" : "failed",
    ...(reasons.length ? { reason: reasons.join("; ") } : {}),
    ...(turn_id ? { turn_id } : {}),
  };
}

function relocateTopicReviews(dates: Map<string, string>, moves: MemoryMoves): void {
  const relocated = [...moves.history].flatMap(([to, [from]]) => from === undefined ? [] : [{ to, from, date: dates.get(from) }]);
  for (const { from, to } of relocated) {
    dates.delete(from);
    dates.delete(to);
  }
  for (const { to, date } of relocated) if (date !== undefined) dates.set(to, date);
}

export class Night {
  private readonly setup: PiSetup;
  private readonly places: Places;
  private readonly backend: Backend;
  private readonly turn: NightTurn;
  private readonly subAgentRecords: (since: number) => Promise<string[]>;

  constructor(options: NightOptions) {
    this.setup = options.setup;
    this.places = options.places;
    this.backend = options.backend;
    this.turn = options.turn;
    this.subAgentRecords = options.subAgentRecords;
  }

  /** The night of the control event `seq` over her day's `session` and her `state` as it is. */
  async run(seq: number, occurredAt: string, reviewDate: string | undefined, opened: OpenSession, state: SessionState): Promise<NightResult> {
    const { config, log } = this.setup;
    const nightStarted = new Date().toISOString();
    const { memoryDir, identity, promptLayerTargetBytes, nightCarryDays } = config;
    const manager = opened.session.sessionManager;
    const localDay = dayIn();
    const today = localDay(Date.parse(nightStarted));
    const recent = config.recentMemory ? recentMemoryFiles(Date.parse(occurredAt)) : undefined;
    const previousReads = state.memoryReads ?? [];
    let snapshot: MemoryReadsSnapshot | undefined;
    try {
      snapshot = { day: today, files: await memoryReads(memoryDir, manager.getCwd(), manager.getEntries(), previousReads, today) };
    } catch {
      log("night memory reads could not be collected");
    }
    const reads = snapshot?.files ?? previousReads;
    const reflection = await this.stage("reflection", async () => {
      const layer = await alwaysReadLayer(memoryDir, promptLayerTargetBytes);
      manager.appendCustomEntry(NIGHT_REFLECTION, true);
      try {
        return stageOf(await this.turn(opened, reflectionInput(this.places, layer, config), { night: { seq, stage: "reflection" } }));
      } finally {
        manager.appendCustomEntry(NIGHT_REFLECTION, false);
      }
    });
    const { file: main, verifierMemory, curatorMemory, unverifiedRecords = [] } = state;
    const header = manager.getHeader();
    // Collect originals for carry-over even if the verifier cannot start.
    const originals = header
      ? await this.subAgentRecords(Date.parse(header.timestamp)).then((subAgents) => ({ subAgents }), (error: unknown) => ({ error }))
      : { error: new Error("The daytime session has no header.") };
    const current: DaytimeRecords = {
      main, started: header?.timestamp ?? nightStarted, ended: nightStarted,
      subAgents: "subAgents" in originals ? originals.subAgents : unverifiedRecords.find((record) => record.main === main)?.subAgents ?? [],
    };
    // A retry of the same switch still has the same daytime session.
    const previous = unverifiedRecords.filter((record) => record.main !== main);
    const cutoff = utcDay(nightStarted) - nightCarryDays;
    const carried = previous.filter(({ ended }) => utcDay(ended) >= cutoff);
    const droppedRecords = previous.length - carried.length;
    if (droppedRecords) log(`night verifier: dropped ${droppedRecords} unverified daytime record(s) older than ${nightCarryDays} UTC days`);

    let verifier = await this.stage(VERIFIER, async () => {
      if ("error" in originals) throw originals.error;
      const transcripts = [current, ...carried].flatMap(({ main, subAgents }) => [main, ...subAgents]);
      const memory = await memorySnapshot(memoryDir);
      return this.worker(seq, VERIFIER, verifierSystemPrompt(identity, this.places, memory),
        verifierInput(this.places, current, carried, memoryChanges(verifierMemory, memory), verifierMemory !== undefined, config.recentMemory),
        { tools: nightTools(config, transcripts) });
    });
    const lastReviews = new Map(state.lastTopicReviews);
    const cleanup = config.memoryTidy ? {
      targetBytes: config.reviewTopicMaxBytes,
      date: localDay(Date.parse(occurredAt)),
      lastBodyReads: new Map(state.lastBodyReads),
      splitAttempts: new Map(state.splitAttempts),
    } : undefined;
    const splits: NightTurnReport[] = [];
    if (cleanup) {
      const files = await memorySnapshot(memoryDir).catch((error: unknown) => {
        log(`night split candidates: ${errorMessage(error)}`);
        return [];
      });
      const { date, splitAttempts } = cleanup;
      for (const { path, bytes } of splitCandidates(files, splitAttempts)) {
        splitAttempts.set(path, { date, bytes, result: "failed" });
        splits.push(await this.stage("curator", async () => {
          const { input, tools, decision } = await splitTools(memoryDir, path, files);
          const turn = await this.worker(seq, "curator", splitSystemPrompt(identity), input, {
            tools, complete: () => decision() !== "failed",
          });
          if (decision() === "split") splitAttempts.delete(path);
          if (decision() === "kept") splitAttempts.set(path, { date, bytes, result: "kept" });
          return turn;
        }));
      }
    }
    const histories = cleanup ? [lastReviews, cleanup.lastBodyReads, cleanup.splitAttempts] : [lastReviews];
    const curate = async (review?: Review) => {
      const moves = new MemoryMoves();
      let topics: string[] = [];
      let overTarget: OverTarget;
      const report = await this.stage("curator", async () => {
        const memory = await memorySnapshot(memoryDir);
        const { text: map, shapes } = await memoryMap(memoryDir, memory, reads, today, cleanup?.lastBodyReads);
        const system = curatorSystemPrompt(identity, this.places, memory, config.memoryTidy);
        const worker = { tools: nightTools(config, undefined, moves, cleanup), moves };
        if (review?.kind === "structure") {
          return this.worker(seq, "curator", system, reviewStructureInput(this.places, memory, map, config.memoryTidy), worker);
        }
        const layer = await alwaysReadLayer(memoryDir, promptLayerTargetBytes);
        if (layer.overTarget) overTarget = { total_bytes: layer.total, target_bytes: layer.target };
        if (review?.kind === "content") {
          const paths = memory.map(({ path }) => path);
          if (!cleanup) topics = reviewTopics(memory, lastReviews, config.reviewTopicMaxBytes);
          const archive = planArchive(paths, review.date, cleanup && shapes);
          return this.worker(seq, "curator", system,
            reviewContentInput(review.date, cleanup ?? topics, weekDiary(paths, review.date), archive, layer, map), worker);
        }
        return this.worker(seq, "curator", system,
          curatorInput(memory, memoryChanges(curatorMemory, memory), curatorMemory !== undefined, layer, map, cleanup), worker);
      });
      if (review?.kind === "content" && report.result === "done") {
        for (const path of topics) lastReviews.set(path, review.date);
      }
      relocateTopicReviews(lastReviews, moves);
      return { report, overTarget };
    };
    // A weekly review is a content turn, then a structure turn over the memory it left.
    const first = await curate(reviewDate === undefined ? undefined : { kind: "content", date: reviewDate });
    const structure = reviewDate === undefined ? undefined : await curate({ kind: "structure" });
    const { overTarget } = first;
    let curator: NightStages["curator"] = structure === undefined ? first.report : reviewStage(first.report, structure.report);

    // Use the memory left by the whole curator stage, so its edits are not
    // mistaken for daytime changes after a successful verification.
    const haveDates = histories.some((dates) => dates.size > 0);
    const after = verifier.result === "done" || curator.result === "done" || haveDates
      ? await memorySnapshot(memoryDir).catch((error: unknown) => {
        const reason = `The night baseline could not be taken: ${errorMessage(error)}`;
        log(reason);
        if (verifier.result === "done") verifier = { ...verifier, result: "failed", reason };
        if (curator.result === "done") curator = { ...curator, result: "failed", reason };
        return undefined;
      })
      : undefined;
    if (after && haveDates) {
      const paths = new Set(after.map(({ path }) => path));
      for (const dates of histories) {
        for (const path of dates.keys()) if (!paths.has(path)) dates.delete(path);
      }
    }
    let summarizer: NightStages["summarizer"];
    if (recent) {
      if (verifier.result !== "done" || !after) {
        summarizer = { result: "skipped", turns: [] };
      } else {
        const recentMemory = state.recentMemory ?? { firstSeq: seq, outputs: {} };
        state = { ...state, recentMemory };
        summarizer = await summarize({
          root: memoryDir, seq, files: recent, memory: after, state: recentMemory,
          save: () => writeState(config, state),
          turn: ({ input, tools, complete }) => this.worker(seq, "summarizer", summarizerSystem(identity), input, { tools, complete }),
        });
      }
    }
    return {
      stages: {
        reflection,
        verifier: { ...verifier, ...(droppedRecords ? { dropped_records: droppedRecords } : {}) },
        curator: { ...curator, ...(splits.length && { splits }), ...(overTarget === undefined ? {} : { always_read_over_target: overTarget }) },
        ...(summarizer && { summarizer }),
      },
      ...(snapshot === undefined ? {} : { memory_reads: snapshot }),
      state: {
        ...state,
        ...(after !== undefined && verifier.result === "done" ? { verifierMemory: after } : {}),
        ...(after !== undefined && curator.result === "done" ? { curatorMemory: after } : {}),
        unverifiedRecords: verifier.result === "done" ? [] : [...carried, current],
        ...(state.lastTopicReviews || lastReviews.size ? { lastTopicReviews: [...lastReviews] } : {}),
        ...(cleanup && { lastBodyReads: [...cleanup.lastBodyReads], splitAttempts: [...cleanup.splitAttempts] }),
      },
      reads,
    };
  }

  private async stage(stage: NightTurnStage, run: () => Promise<NightTurnReport>): Promise<NightTurnReport> {
    try {
      return await run();
    } catch (error) {
      const reason = `The ${stage} could not run: ${errorMessage(error)}`;
      this.setup.log(reason);
      return { result: "failed", reason };
    }
  }

  private async worker(
    seq: number, stage: Exclude<NightTurnStage, "reflection">, system: string, input: string,
    { tools, moves, complete }: { tools: PiSetup["tools"]; moves?: MemoryMoves; complete?: () => boolean },
  ): Promise<NightTurnReport> {
    const { config } = this.setup;
    const opened = await openSession(
      { ...this.setup, tools, extensions: [], fileOnly: true }, system,
      nightManager(config, stage), config.memoryDir,
    );
    this.setup.turnModels.night(opened.session);
    try {
      return stageOf(await this.turn(opened, input, {
        night: { seq, stage }, complete,
        ...(moves === undefined ? {} : { afterCommit: (turnId) => this.repairMoves(moves, { seq, turn_id: turnId }) }),
      }));
    } finally {
      await opened.close();
    }
  }

  private async repairMoves(moves: MemoryMoves, night: { seq: number; turn_id: string }): Promise<void> {
    const report = (error: unknown) => this.setup.log(`night memory reference repair: ${errorMessage(error)}`);
    try {
      const repair = await repairMemoryReferences(this.setup.config.memoryDir, moves, report);
      if (repair.paths.length > 0) await this.backend.commitMemoryRepairs({ ...repair, night });
    } catch (error) {
      report(error);
    }
  }
}
