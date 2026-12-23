import type { ConsoleApproval } from "./access.ts";
import type { FromAgent } from "./sandbox.ts";
import type { ModelSelection, SettingsResponse } from "./settings.ts";
import type { AgentStatus } from "./status.ts";
import type { RecordActivity, RecordFlowItem, RecordTurn, SubAgent } from "./ui.ts";

export const CONSOLE_RECENT_TURNS = 3;
export const CONSOLE_RECENT_MESSAGES = 20;
export const CONSOLE_TEXT_MAX = 20_000;
export const CONSOLE_PARTIAL_BLOCKS = 65_536;

export type ConsoleAvailability = { enabled: boolean };
export type ConsolePartialDiscard = FromAgent & { turn_id: string; block: number };
export type ConsolePartial = ConsolePartialDiscard & { n: number; kind: "thinking" | "message"; text: string };
export type PartialsRequest = FromAgent & { parts: Omit<ConsolePartial, "agent">[] };

export type ConsoleSettingsRequest = ModelSelection;
export type ConsoleSettingsResponse = Pick<SettingsResponse, "models" | "default" | "selection">;

export type ConsoleMessageRequest = { text: string };
export type ConsolePayload = ConsoleMessageRequest;
export type ConsoleMessageResponse = { seq: number; held: boolean };
export type ConsoleMessage = ConsolePayload & { seq: number; at: string; turn_id: string | null };
export type ConsoleTurnClosed = FromAgent & { turn_id: string; console_seqs: number[] };

export type ConsoleSnapshot = {
  name: string;
  status: AgentStatus;
  agents: SubAgent[];
  live: RecordActivity[];
  partials: ConsolePartial[];
  recent: (FromAgent & { turn: RecordTurn; flow: RecordFlowItem[] })[];
  messages: ConsoleMessage[];
  approvals: ConsoleApproval[] | null;
};

export type ConsoleEventData = {
  snapshot: ConsoleSnapshot;
  approvals: { items: ConsoleApproval[] };
  activity: RecordActivity;
  partial: ConsolePartial;
  partial_discard: ConsolePartialDiscard;
  message: ConsoleMessage;
  turn_closed: ConsoleTurnClosed;
  status: AgentStatus;
  agents: SubAgent[];
};

export type ConsoleEvent = { [K in keyof ConsoleEventData]: { event: K; data: ConsoleEventData[K] } }[keyof ConsoleEventData];
