// The backend's API for the personal page (docs/ui-api.md).

import type { Source } from "./events.ts";
import type { Expression } from "./expression.ts";
import type { Activity, AgentId, JobEndKind, MemoryMove, NightLayerOverTarget, NightReviewPhase, NightStageResult, NightTurnStage, ScheduleWhen, TurnResult } from "./sandbox.ts";
import type { Outfit, OutfitRef, Pose, PoseDraft, PoseSketch, Sampled, TrialSubject } from "./wardrobe.ts";

/** An image copy stored by the backend. */
export type ReplyImage = {
  id: string;
  /** PNG, JPEG, GIF or WebP, from its first bytes. */
  mime_type: string;
  /** Bytes. */
  size: number;
  /** The name of the file it was copied from, without its directory. */
  name: string;
};

/** Whether an agent is in a turn or waiting for events. */
export type AgentState = "thinking" | "waiting";

/** One open sub-agent, as `GET /api/agents` lists it. */
export type SubAgent = {
  agent: AgentId;
  purpose: string;
  state: AgentState;
  /** RFC 3339: when the runner first said it was started. */
  started_at: string;
  /** RFC 3339: since when it is in this state. */
  state_since: string;
};

export type ConversationLinkResponse = { url: string | null };
export type SubAgentsResponse = { agents: SubAgent[] };

/** One schedule as `GET /api/schedules` lists it, with its next due time (RFC 3339). */
export type ScheduleEntry = { id: string; reason: string; next_at: string } & ScheduleWhen;
export type SchedulesResponse = { schedules: ScheduleEntry[] };

/** `GET /api/agent`, read without a login: what the UI shows of the agent. */
export type AgentResponse = {
  /** The agent's name, from the backend's settings. */
  name: string;
  /** Where each face of her avatar is served, by expression, when an avatar is chosen. */
  icons?: Record<string, string>;
  /** Where the PNG of each face that has one is served, by expression: for Slack's icon_url. */
  png_icons?: Record<string, string>;
};

// ── The activity record (ADR-0038, docs/ui-api.md "活動の記録") ──

/** One event a turn was given, as the backend's queue has it. */
export type RecordTrigger = { seq: number; source: Source; stream?: string; summary: string; woken_by?: "owner" };

/**
 * How a turn went: as the runner said (`done`, `failed`, `stopped`),
 * `running` while it is under way, or `unknown` when it ended and the runner
 * did not say (an older runner, or a turn from before the record).
 */
export type RecordTurnResult = TurnResult | "running" | "unknown";

/** The fields of every row. `at` is where it stands in the list, newest first. */
type RecordRowBase = {
  id: string;
  /** RFC 3339. */
  at: string;
  /**
   * RFC 3339, only on a row that is a failure (or a missed night): when the
   * backend learned of it. A failure after the owner last opened the record
   * is new to her.
   */
  failed_at?: string;
};

/** One turn of the main agent or of a sub-agent. `id` is its `turn_id`; `at` is its start. */
export type RecordTurn = RecordRowBase & {
  kind: "turn";
  agent: AgentId;
  /** Missing when its start was not heard of. */
  started_at?: string;
  /** Missing while it runs, and for a turn cut with no end. */
  ended_at?: string;
  /** Whole seconds from its start to its end, when both are known. */
  seconds?: number;
  result: RecordTurnResult;
  /** Why it failed (or was stopped), in one line, when the runner said. */
  reason?: string;
  /**
   * The events it was given, in the order handed, at most RECORD_TRIGGERS_MAX.
   * A wake by the owner is kept even if earlier events fill the list.
   * Empty for a sub-agent's turn (its work came from the main agent), a turn
   * of the nightly switch, and a turn whose events are unknown.
   */
  triggers: RecordTrigger[];
  /** How many events it was given in all: may be more than `triggers` holds. */
  trigger_count: number;
  /** How many tools it called. */
  tools: number;
  /** How many replies it sent to the owner. */
  replies: number;
  /** For a turn of the nightly switch: the night's row and the step. */
  night?: { id: string; stage: NightTurnStage };
};

/** Counts from the backend's memory commit, not from the runner's stage result. */
export type RecordMemoryChange = {
  files: number;
  added: number;
  removed: number;
  /** Only on reflection: whether the root handoff.md changed. */
  handoff_changed?: boolean;
};

/** One step of a night: `unknown` when the runner did not say. */
export type RecordNightStage = {
  result: NightStageResult | "unknown";
  reason?: string;
  /** Missing when not measured, which is distinct from zero changes. */
  memory_change?: RecordMemoryChange;
};

/**
 * One nightly switch the runner reported. `failed` when a step failed, even
 * if later steps were made; `unknown` when it said nothing of the steps.
 * `at` is its start: its first turn's, else when it was reported.
 */
export type RecordNight = RecordRowBase & {
  kind: "night";
  /** RFC 3339: the time it was due, when its control event is known. */
  scheduled_at?: string;
  started_at: string;
  /** When the runner reported it. */
  ended_at: string;
  seconds: number;
  result: "done" | "failed" | "unknown";
  stages: {
    reflection: RecordNightStage;
    verifier: RecordNightStage & { dropped_records?: number };
    curator: RecordNightStage & {
      always_read_over_target?: NightLayerOverTarget;
      turn_id?: string;
      review?: Record<NightReviewPhase, RecordNightStage & { turn_id?: string }>;
      splits?: (RecordNightStage & { turn_id?: string })[];
    };
    summarizer?: RecordNightStage & { turns: (RecordNightStage & { turn_id?: string })[] };
    session: RecordNightStage;
  };
};

/** A night that was due and was not switched (ADR-0038). It has no page of its own. `at` is when it was due. */
export type RecordMissedNight = RecordRowBase & {
  kind: "missed_night";
  scheduled_at: string;
  failed_at: string;
};

/** The end of a background job (ADR-0030). It has no page of its own. `at` is its end. */
export type RecordJob = RecordRowBase & {
  kind: "job";
  /** The head of its command, at most RECORD_COMMAND_MAX characters. */
  command: string;
  started_at: string;
  ended_at: string;
  seconds: number;
  end: JobEndKind;
  exit_code?: number;
  signal?: string;
};

/** A sub-agent. `id` and `agent` are its name; in the list only closed ones, `at` when it was closed. */
export type RecordSubAgent = RecordRowBase & {
  kind: "sub_agent";
  agent: AgentId;
  purpose: string;
  /** When it was started, when the backend heard of it. */
  started_at?: string;
  /** Missing while it is not closed. */
  closed_at?: string;
  /** How many turns it had, and how many of them failed. */
  turns: number;
  failed_turns: number;
};

export type RecordRow = RecordTurn | RecordNight | RecordMissedNight | RecordJob | RecordSubAgent;

/** The kinds the list can be narrowed to. `night` takes the missed nights too. */
export type RecordKind = "turn" | "night" | "job" | "sub_agent";

/**
 * `GET /api/record?day=&tz=&failed=&agent=&kind=`: one day of the record,
 * newest first, narrowed as asked. `before` is the next older day that has
 * rows the same narrowing keeps; missing on the last.
 */
export type RecordDayResponse = {
  /** `YYYY-MM-DD` in the time zone asked for. */
  day: string;
  rows: RecordRow[];
  /** The whole day's numbers, not narrowed: its turns, and its failures (not counting missed nights). */
  turns: number;
  failures: number;
  before?: string;
  /** Every sub-agent the record knows, by name, for narrowing by agent. */
  agents: string[];
};

/** One block of a turn's flow: as the activity it was, but a tool's result carries only its size. */
export type RecordFlowItem =
  | Exclude<Activity, { kind: "turn_start" | "turn_end" | "tool_result" | "house_reply" }>
  | {
      kind: "tool_result";
      at: string;
      turn_id: string;
      call_id: string;
      is_error: boolean;
      /** Lines and bytes (UTF-8) of its output; the output is `GET /api/record/turns/<id>/results/<call_id>`. */
      lines: number;
      bytes: number;
    };

export type RecordActivity = { id: number; agent: AgentId; activity: Activity };

/** `GET /api/record/live`: open turns and the cursor to start streaming after. */
export type RecordLiveResponse = { cursor: number; activities: RecordActivity[] };

/** `GET /api/record/turns/<id>` */
export type RecordTurnResponse = {
  turn: RecordTurn;
  /** The committed memory change, when still reachable. */
  memory_change?: MemoryChange;
  /** Its blocks in order. Empty when `expired`. */
  flow: RecordFlowItem[];
  /** Whether its flow is gone with time (30 days), only the summary left. */
  expired: boolean;
  /** House speech IDs confirmed for this turn. */
  house_reply_ids?: string[];
};

/** `GET /api/record/turns/<id>/results/<call_id>`: the whole output of one tool's result. */
export type RecordResultResponse = { output: string };

/** `GET /api/record/nights/<id>`: the night, its stage turns and the individual weekly review turns. */
// Memory (docs/ui-api.md). IDs are full Git object IDs.
export type MemoryNightStage = NightTurnStage | NightReviewPhase;
export type MemoryWriter =
  | { kind: "daytime"; agent: string; turn_id?: string; trigger?: RecordTrigger }
  | { kind: "night"; stage: MemoryNightStage; turn_id?: string; night_id?: string; night_seq?: number }
  | { kind: "agent"; agent: "main" }
  | { kind: "system"; operation: "reference_repair" | "avatar_seed" | "wardrobe_migration"; night_id?: string; turn_id?: string; night_seq?: number }
  | { kind: "owner" | "unknown" };

export type MemoryCounts = { files: number; added: number; removed: number };
export type MemoryChange = MemoryCounts & { id: string; at: string; writer: MemoryWriter; paths: string[] };
export type MemoryFileChange = { path: string; kind: "added" | "deleted" | "modified" | "moved"; from?: string; added: number; removed: number };
export type MemoryChangeResponse = { change: MemoryChange; files: MemoryFileChange[]; moves: MemoryMove[] };
export type MemoryNight = MemoryCounts & {
  id: string; at: string; ended_at: string; changes: MemoryChangeResponse[];
};
export type MemoryReadCount = { count_30_days: number; last_day: string | null };
export type MemoryFile = {
  path: string; bytes: number; always_read: boolean; reads: MemoryReadCount | null;
  last_change: MemoryLastChange | null;
};
export type MemoryLastChange = { id: string; at: string; writer: MemoryWriter };
export type MemoryBrokenLink = { path: string; line: number; destination: string };
export type MemoryOverviewResponse = {
  head: string | null;
  can_edit: boolean;
  files: MemoryFile[];
  always_read: { bytes: number; target_bytes: number; file_limit_bytes: number; over_target_nights: string[] };
  broken_links: MemoryBrokenLink[];
  links_incomplete: boolean;
  last_night: MemoryNight | null;
};
export type MemoryFileResponse = {
  head: string; file: MemoryFile; history_count: number; broken_links: MemoryBrokenLink[];
  edit: { max_bytes: number } | null;
  moved_from?: string; kind: "markdown" | "text" | "image" | "unavailable"; text?: string; image_url?: string;
};
export type MemoryWriterFilter = "all" | "daytime" | "night" | "owner";
export type MemoryChangesResponse = {
  head: string | null;
  days: Array<{ day: string; changes: number; files: number; items: MemoryChange[] }>;
  next?: string;
};
export type MemoryHistoryResponse = { head: string | null; changes: MemoryChange[]; next?: string };
export type MemoryDiffLine =
  | { kind: "context"; old_line: number; new_line: number; text: string }
  | { kind: "added"; new_line: number; text: string }
  | { kind: "removed"; old_line: number; text: string };
export type MemoryFileDiff =
  | { kind: "text"; hunks: Array<{ old_start: number; new_start: number; lines: MemoryDiffLine[] }>; truncated: boolean }
  | { kind: "image" | "binary" | "too_large" };
/** To restore an older body, send it as `text` with the current file's `head` as `base_head`. */
export type MemorySaveRequest = { path: string; base_head: string; text: string };
export type MemorySaveResponse =
  | { kind: "saved"; head: string; id: string }
  | { kind: "unchanged"; head: string }
  | { kind: "head_conflict"; head: string; exists: boolean; last_change: MemoryLastChange | null; diff: MemoryFileDiff }
  | { kind: "worktree_conflict"; head: string }
  | { kind: "file_not_editable" }
  | { kind: "text_too_large"; max_bytes: number }
  | { kind: "prompt_file_limit"; max_bytes: number }
  | { kind: "editing_disabled" };
export type MemoryCompareResponse = { from: string; to: string; changes: number; added: number; removed: number; diff: MemoryFileDiff };
export type MemorySearchResponse = {
  head: string | null; files: Array<{ path: string; lines: Array<{ line: number; text: string }> }>;
  line_limit: number; truncated: boolean;
};

export type RecordNightResponse = {
  night: RecordNight;
  /** Each committed change in the order it was made, including reference repairs. */
  memory_changes?: MemoryChange[];
  turns: Partial<Record<Exclude<NightTurnStage, "summarizer"> | NightReviewPhase, RecordTurn>> & { summarizer?: RecordTurn[] };
};

/** `GET /api/record/sub-agents/<name>?before=`: the sub-agent and its turns, newest first, in pages. */
export type RecordSubAgentResponse = {
  sub_agent: RecordSubAgent;
  turns: RecordTurn[];
  before?: string;
};

/** `GET /api/record/unseen`, and the `record` event of the stream. */
export type RecordUnseenResponse = {
  /** The failures, missed nights too, the backend learned of after the owner last opened the record. */
  unseen: number;
};

/** `POST /api/record/seen`: what was unseen until now, and when she had opened it before. */
export type RecordSeenResponse = {
  unseen: number;
  /** RFC 3339. The first time, when the record began: the failures after it are the unseen ones. */
  previous_seen_at: string;
};

// Outfits (ADR-0121, ADR-0122, docs/ui-api.md "服").

/** `GET /api/wardrobe/outfits`: the wardrobe, whoever added each outfit, and the outfit worn now. */
export type OutfitsResponse = { wearing: OutfitRef | null; outfits: Sampled<Outfit>[] };
/** `POST /api/wardrobe/outfits`: an outfit the owner adds (`by: "owner"`). `trial` makes that outfit trial's picture its sample. */
export type OutfitCreateRequest = OutfitUpdateRequest & { id?: string };
/** `PUT /api/wardrobe/outfits/<id>`: the outfit's name and tags in full. */
export type OutfitUpdateRequest = Pick<Outfit, "name" | "prompt"> & { trial?: string };

// Poses (ADR-0094, docs/ui-api.md "ポーズ").

/** `GET /api/poses`: the one list the agent and the owner grow, and the outfit a trial is drawn in. */
export type PosesResponse = { outfit: OutfitRef | null; poses: Sampled<Pose>[] };
/** `POST /api/poses`: a pose the owner adds (`by: "owner"`). `trial` makes that trial's picture its sample. */
export type PoseCreateRequest = PoseUpdateRequest & { id?: string };
/** `PUT /api/poses/<id>`: the pose in full; a mark left out takes its default. */
export type PoseUpdateRequest = PoseDraft & { trial?: string };
/** `POST /api/trials` (docs/ui-api.md "試し描き"): a proposed pose, drawn in the outfit worn now, or a proposed outfit, drawn as its sample. */
export type TrialRequest = { pose: PoseSketch; outfit?: never } | { outfit: Pick<Outfit, "prompt">; pose?: never };
/** A trial at `GET /api/trials/<id>`, with images at `GET /api/trials/<id>/<framing>` when done. */
export type Trial = { id: string } & TrialSubject & (
  | { state: "queued" | "drawing" }
  | { state: "done"; seconds: number; face: Expression | null; full_only: boolean }
  | { state: "failed" | "unavailable" | "stale" }
);
