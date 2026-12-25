import type { AccessApproval } from "../access.ts";

export type HouseApprovalChoice = "once" | "always" | "deny";
export type HouseApprovalAnswer = { choice: HouseApprovalChoice; answered_at: string };

export type HouseApprovalDeliveryState = { status: "pending" } | { status: "delivered" | "expired"; at: string };

type Allowed = { choice: "once" | "always"; answered_at: string };
export type HouseApprovalState =
  | { status: "pending" }
  | ({ status: "running" } & Allowed)
  | ({ finished_at: string; delivery: HouseApprovalDeliveryState } & (
    | ({ status: "succeeded" } & Allowed)
    | ({ status: "failed" | "unknown"; reason: string } & Allowed)
    | { status: "denied"; choice: "deny"; answered_at: string }
    | { status: "expired" }
  ));

export type HouseApprovalRequest = {
  id: string;
  source: { kind: "house-tool"; name: string; asker: string };
  requested_at: string;
  expires_at: string;
  title: string;
  summary: string;
  question: string;
  fields: { label: string; value: string }[];
  effect: string;
  choices: HouseApprovalChoice[];
  always: { scope: string } | { unavailable: string };
};

export type HouseApprovalRow = Pick<HouseApprovalRequest, "id" | "source" | "requested_at" | "expires_at" | "title" | "summary"> & {
  agent_id: string;
  room_id: string;
  tool: string;
  state: HouseApprovalState;
};
export type HouseApprovalDetail = HouseApprovalRow & HouseApprovalRequest;
export type HouseAccessDetail = AccessApproval & { agent_id: string; request_id: string };
export type HouseAccessRow = Omit<HouseAccessDetail, "fields">;
export type HouseApprovals = {
  enabled: boolean;
  pending: HouseApprovalRow[];
  history: HouseApprovalRow[];
  access: { pending: HouseAccessRow[]; history: HouseAccessRow[]; unavailable: string[] };
};

export type HouseToolResult = { content: unknown[]; structuredContent?: Record<string, unknown>; isError?: boolean };
export type HouseApprovalOutcome =
  | { status: "succeeded"; result: HouseToolResult }
  | { status: "failed"; reason: string; result?: HouseToolResult }
  | { status: "unknown"; reason: string }
  | { status: "denied" | "expired" };

export type HouseApprovalDelivery = {
  kind: "approval";
  stream: "dm.approvals";
  delivery: "now";
  owner: false;
  event: HouseApprovalOutcome & {
    id: string; occurred_at: string; kind: "approval"; approval_id: string; agent_id: string; tool: string;
  };
};
