import type { DatabaseSync } from "node:sqlite";

import { isRfc3339Instant, isUuid, type HouseApprovalChoice, type HouseApprovalDetail, type HouseApprovalRequest,
  type HouseApprovalRow, type HouseApprovals, type HouseApprovalState } from "@penelope/contract";

import type { Agent, Person } from "./config.ts";
import { array, InvalidInput, object, string } from "./input.ts";

export const APPROVAL_SCHEMA = `
  CREATE TABLE approvals (
    id TEXT PRIMARY KEY NOT NULL,
    agent TEXT NOT NULL, owner TEXT NOT NULL, agent_id TEXT NOT NULL,
    room_id TEXT NOT NULL, relay TEXT NOT NULL, server TEXT NOT NULL, tool TEXT NOT NULL,
    request TEXT NOT NULL, state TEXT NOT NULL,
    work TEXT CHECK (work IN ('poll', 'verify', 'ack'))
  );
  CREATE INDEX approval_work ON approvals(work) WHERE work IS NOT NULL;
  CREATE TABLE approval_pending (
    seq INTEGER PRIMARY KEY,
    approval_id TEXT NOT NULL UNIQUE, event_id TEXT NOT NULL UNIQUE,
    expires_ms INTEGER NOT NULL, event TEXT NOT NULL
  );
  CREATE INDEX approval_expiry ON approval_pending(expires_ms);
  PRAGMA user_version = 19;
`;

function utc(value: unknown): string {
  if (!isRfc3339Instant(value) || !/(?:z|\+00:00)$/i.test(value)) throw new InvalidInput("invalid approval time");
  return value;
}

function choiceOf(value: unknown): HouseApprovalChoice {
  if (value === "once" || value === "always" || value === "deny") return value;
  throw new InvalidInput("invalid approval choice");
}

function requestOf(data: unknown): HouseApprovalRequest {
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

type Row = {
  id: string; agent: string; owner: string; agent_id: string; room_id: string; relay: string; server: string; tool: string;
  request: string; state: string; work: "poll" | "verify" | "ack" | null;
};

function detail({ request, agent_id, room_id, tool, state }: Row): HouseApprovalDetail {
  return { ...JSON.parse(request) as HouseApprovalRequest, agent_id, room_id, tool, state: JSON.parse(state) as HouseApprovalState };
}

function historyTime({ state }: HouseApprovalRow): number {
  return "answered_at" in state ? Date.parse(state.answered_at) : state.status === "expired" ? Date.parse(state.finished_at) : 0;
}

export class Approvals {
  private readonly db: DatabaseSync;
  private readonly agents: ReadonlyMap<string, Agent>;

  constructor(db: DatabaseSync, agents: ReadonlyMap<string, Agent>) {
    this.db = db;
    this.agents = agents;
  }

  record(agent: Agent, room: string, relay: string, server: string, name: string, data: unknown): string {
    if (!agent.owner) throw new InvalidInput("owner not configured");
    const request = requestOf(data);
    this.db.prepare(`
      INSERT INTO approvals (id, agent, owner, agent_id, room_id, relay, server, tool, request, state, work)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, '{"status":"pending"}', 'poll')
    `).run(request.id, agent.subject, agent.owner.subject, agent.actor.id, room, relay, server, `${server}__${name}`, JSON.stringify(request));
    return request.id;
  }

  private current(row: Row): boolean {
    const agent = this.agents.get(row.agent);
    return agent?.actor.id === row.agent_id && agent.owner?.subject === row.owner;
  }

  list(person: Person, enabled: boolean): HouseApprovals {
    const pending: HouseApprovalRow[] = [];
    const history: HouseApprovalRow[] = [];
    const rows = this.db.prepare("SELECT * FROM approvals WHERE owner = ?").iterate(person.subject);
    for (const row of rows as Iterable<Row>) {
      if (!this.current(row)) continue;
      const { id, source, title, summary, requested_at, expires_at, agent_id, room_id, tool, state } = detail(row);
      const list = state.status === "pending" ? pending : history;
      list.push({ id, source, title, summary, requested_at, expires_at, agent_id, room_id, tool, state });
    }
    pending.sort((a, b) => Date.parse(a.expires_at) - Date.parse(b.expires_at));
    history.sort((a, b) => historyTime(b) - historyTime(a));
    return { enabled, pending, history };
  }

  get(person: Person, id: string): HouseApprovalDetail | undefined {
    const row = this.db.prepare("SELECT * FROM approvals WHERE id = ? AND owner = ?").get(id, person.subject) as Row | undefined;
    return row && this.current(row) ? detail(row) : undefined;
  }
}
