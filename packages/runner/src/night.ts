// The work of the nightly switch before her new session (ADR-0007): the
// reflection in her day's session, then the verifier (ADR-0044) and the
// curator (ADR-0050) in sessions of their own. Each step is attempted even if
// one before it failed. The night returns the steps, the reads and her state
// as values. The runner writes the state and opens the new session.

import type { AgentSession } from "@earendil-works/pi-coding-agent";
import { dayIn, type MemoryReadsSnapshot, type NightStages, type NightTurnReport, type NightTurnStage, type TurnResult } from "@penelope/contract";
import type { Backend } from "@penelope/sandbox-client";

import { memoryMap } from "./memory-map.ts";
import { MemoryMoves, repairMemoryReferences } from "./memory-moves.ts";
import { type MemoryRead, memoryReads, NIGHT_REFLECTION } from "./memory-reads.ts";
import { planArchive, reviewTopics, weekDiary } from "./memory-review.ts";
import { type DaytimeRecords, memoryChanges, memorySnapshot } from "./night-memory.ts";
import { nightTools } from "./night-tools.ts";
import { nightManager, openSession, type PiSetup, type SessionState } from "./pi.ts";
import {
  alwaysReadLayer,
  curatorInput,
  curatorSystemPrompt,
  type Places,
  reflectionInput,
  reviewContentInput,
  reviewStructureInput,
  VERIFIER,
  verifierInput,
  verifierSystemPrompt,
} from "./prompts.ts";
import { errorMessage } from "./util.ts";

/** One turn of the night in `session`, told to the backend as the step `night`. */
export type NightTurn = (
  session: AgentSession,
  input: string,
  options: { night: { seq: number; stage: NightTurnStage }; afterCommit?: (turnId: string) => Promise<void> },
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
  async run(seq: number, reviewDate: string | undefined, session: AgentSession, state: SessionState): Promise<NightResult> {
    const { config, log } = this.setup;
    const nightStarted = new Date().toISOString();
    const { memoryDir, identity, promptLayerTargetBytes, nightCarryDays } = config;
    const manager = session.sessionManager;
    const today = dayIn()(Date.parse(nightStarted));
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
        return stageOf(await this.turn(session, reflectionInput(this.places, layer), { night: { seq, stage: "reflection" } }));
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
        verifierInput(this.places, current, carried, memoryChanges(verifierMemory, memory), verifierMemory !== undefined), { transcripts });
    });
    /** One curator turn over the topics' last reviews, and those reviews as the turn leaves them. */
    const curate = async (reviewed: ReadonlyMap<string, string>, review?: Review) => {
      const moves = new MemoryMoves();
      let topics: string[] = [];
      let overTarget: OverTarget;
      const report = await this.stage("curator", async () => {
        const memory = await memorySnapshot(memoryDir);
        const map = await memoryMap(memoryDir, memory, reads, today);
        const system = curatorSystemPrompt(identity, this.places, memory);
        if (review?.kind === "structure") {
          return this.worker(seq, "curator", system, reviewStructureInput(this.places, memory, map), { moves });
        }
        const layer = await alwaysReadLayer(memoryDir, promptLayerTargetBytes);
        if (layer.overTarget) overTarget = { total_bytes: layer.total, target_bytes: layer.target };
        if (review?.kind === "content") {
          const paths = memory.map(({ path }) => path);
          topics = reviewTopics(memory, reviewed, config.reviewTopicMaxBytes);
          return this.worker(seq, "curator", system,
            reviewContentInput(review.date, topics, weekDiary(paths, review.date), planArchive(paths, review.date), layer, map), { moves });
        }
        return this.worker(seq, "curator", system,
          curatorInput(memory, memoryChanges(curatorMemory, memory), curatorMemory !== undefined, layer, map), { moves });
      });
      const reviews = new Map(reviewed);
      if (review?.kind === "content" && report.result === "done") {
        for (const path of topics) reviews.set(path, review.date);
      }
      // Snapshot dates at the origins before applying any renames. Changes on a failed turn are not rolled back.
      const relocated = [...moves.history].flatMap(([to, [from]]) => from === undefined ? [] : [{ to, from, date: reviews.get(from) }]);
      for (const { from, to } of relocated) {
        reviews.delete(from);
        reviews.delete(to);
      }
      for (const { to, date } of relocated) if (date !== undefined) reviews.set(to, date);
      return { report, reviews, overTarget };
    };
    // A weekly review is a content turn, then a structure turn over the memory it left.
    const first = await curate(new Map(state.lastTopicReviews), reviewDate === undefined ? undefined : { kind: "content", date: reviewDate });
    const structure = reviewDate === undefined ? undefined : await curate(first.reviews, { kind: "structure" });
    const { overTarget } = first;
    let lastReviews = (structure ?? first).reviews;
    let curator: NightStages["curator"] = structure === undefined ? first.report : reviewStage(first.report, structure.report);

    // Use the memory left by the whole curator stage, so its edits are not
    // mistaken for daytime changes after a successful verification.
    const after = verifier.result === "done" || curator.result === "done" || lastReviews.size > 0
      ? await memorySnapshot(memoryDir).catch((error: unknown) => {
        const reason = `The night baseline could not be taken: ${errorMessage(error)}`;
        log(reason);
        if (verifier.result === "done") verifier = { ...verifier, result: "failed", reason };
        if (curator.result === "done") curator = { ...curator, result: "failed", reason };
        return undefined;
      })
      : undefined;
    if (after && lastReviews.size) {
      const paths = new Set(after.map(({ path }) => path));
      lastReviews = new Map([...lastReviews].filter(([path]) => paths.has(path)));
    }
    return {
      stages: {
        reflection,
        verifier: { ...verifier, ...(droppedRecords ? { dropped_records: droppedRecords } : {}) },
        curator: { ...curator, ...(overTarget === undefined ? {} : { always_read_over_target: overTarget }) },
      },
      ...(snapshot === undefined ? {} : { memory_reads: snapshot }),
      state: {
        ...state,
        ...(after !== undefined && verifier.result === "done" ? { verifierMemory: after } : {}),
        ...(after !== undefined && curator.result === "done" ? { curatorMemory: after } : {}),
        unverifiedRecords: verifier.result === "done" ? [] : [...carried, current],
        ...(state.lastTopicReviews || lastReviews.size ? { lastTopicReviews: [...lastReviews] } : {}),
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
    { transcripts, moves }: { transcripts?: string[]; moves?: MemoryMoves },
  ): Promise<NightTurnReport> {
    const { config } = this.setup;
    const tools = nightTools(config, transcripts, moves);
    const { session } = await openSession(
      { ...this.setup, tools, extensions: [], fileOnly: true }, system,
      nightManager(config, stage), config.memoryDir,
    );
    this.setup.turnModels.night(session);
    try {
      return stageOf(await this.turn(session, input, {
        night: { seq, stage },
        ...(moves === undefined ? {} : { afterCommit: (turnId) => this.repairMoves(moves, { seq, turn_id: turnId }) }),
      }));
    } finally {
      session.dispose();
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
