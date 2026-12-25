import { randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";

import type { HouseAgentStatus, HouseApprovalDelivery, HouseApprovalDetail, HouseApprovalRequest, HouseApprovalRow,
  HouseApprovals, HouseApprovalState } from "@penelope/contract";

import { AccessCopies } from "./access-copies.ts";
import { requestOf, type RelayUpdate } from "./approval-input.ts";
import type { Agent, Person } from "./config.ts";
import type { DeliveryQueue } from "./deliveries.ts";
import { InvalidInput } from "./input.ts";

export const APPROVAL_SCHEMA = `
  CREATE TABLE approvals (
    id TEXT PRIMARY KEY NOT NULL,
    agent TEXT NOT NULL, owner TEXT NOT NULL, agent_id TEXT NOT NULL,
    room_id TEXT NOT NULL, relay TEXT NOT NULL, server TEXT NOT NULL, tool TEXT NOT NULL,
    request TEXT NOT NULL, state TEXT NOT NULL,
    work TEXT CHECK (work IN ('poll', 'verify', 'closed', 'ack'))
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

const WITH_DEADLINE = "SELECT a.*, p.expires_ms FROM approvals a LEFT JOIN approval_pending p ON a.id = p.approval_id";

export type NewApproval = { id: string; owner: Person; agent: string; source: string; expires_at: string };

export type ApprovalNotice = { kind: "approvals"; owner: string };

export type ApprovalRow = {
  id: string; agent: string; owner: string; agent_id: string; room_id: string; relay: string; server: string; tool: string;
  expires_ms?: number | null; request: string; state: string;
  work: "poll" | "verify" | "closed" | "ack" | null;
};

export type ApprovalIdentity = Pick<ApprovalRow, "agent" | "agent_id" | "owner">;

export function detail(row: ApprovalRow, now?: number): HouseApprovalDetail {
  const { request, agent_id, room_id, tool } = row;
  const state = JSON.parse(row.state) as HouseApprovalState;
  if (now !== undefined && row.expires_ms != null && row.expires_ms <= now && "delivery" in state) {
    state.delivery = { status: "expired", at: new Date(row.expires_ms).toISOString() };
  }
  return { ...JSON.parse(request) as HouseApprovalRequest, agent_id, room_id, tool, state };
}

function historyTime({ state }: HouseApprovalRow): number {
  return "answered_at" in state ? Date.parse(state.answered_at) : state.status === "expired" ? Date.parse(state.finished_at) : 0;
}

export class Approvals implements DeliveryQueue<HouseApprovalDelivery> {
  readonly access = new AccessCopies(row => this.current(row));
  private readonly db: DatabaseSync;
  private readonly agents: ReadonlyMap<string, Agent>;
  private readonly transaction: <T>(run: () => T) => T;
  private readonly ttl: number;

  constructor(db: DatabaseSync, agents: ReadonlyMap<string, Agent>, transaction: <T>(run: () => T) => T, ttl: number) {
    this.transaction = transaction;
    this.ttl = ttl;
    this.db = db;
    this.agents = agents;
  }

  record(agent: Agent, room: string, relay: string, server: string, name: string, data: unknown): NewApproval {
    if (!agent.owner) throw new InvalidInput("owner not configured");
    const request = requestOf(data);
    this.db.prepare(`
      INSERT INTO approvals (id, agent, owner, agent_id, room_id, relay, server, tool, request, state, work)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, '{"status":"pending"}', 'poll')
    `).run(request.id, agent.subject, agent.owner.subject, agent.actor.id, room, relay, server, `${server}__${name}`, JSON.stringify(request));
    return { id: request.id, owner: agent.owner, agent: agent.actor.name, source: request.source.name, expires_at: request.expires_at };
  }

  pendingCount(person: Person, now: number): number {
    const rows = this.db.prepare(`
      SELECT agent, agent_id, owner FROM approvals
      WHERE owner = ? AND work IS NOT NULL AND json_extract(state, '$.status') = 'pending'
    `).iterate(person.subject);
    let count = this.access.list(person, now).pending.length;
    for (const row of rows as Iterable<ApprovalIdentity>) {
      if (this.current(row)) count++;
    }
    return count;
  }

  current(row: ApprovalIdentity): boolean {
    const agent = this.agents.get(row.agent);
    return agent?.actor.id === row.agent_id && agent.owner?.subject === row.owner;
  }

  list(person: Person, enabled: boolean, now: number): HouseApprovals {
    const pending: HouseApprovalRow[] = [];
    const history: HouseApprovalRow[] = [];
    const rows = this.db.prepare(`${WITH_DEADLINE} WHERE owner = ?`).iterate(person.subject);
    for (const row of rows as Iterable<ApprovalRow>) {
      if (!this.current(row)) continue;
      const { id, source, title, summary, requested_at, expires_at, agent_id, room_id, tool, state } = detail(row, now);
      const list = state.status === "pending" ? pending : history;
      list.push({ id, source, title, summary, requested_at, expires_at, agent_id, room_id, tool, state });
    }
    pending.sort((a, b) => Date.parse(a.expires_at) - Date.parse(b.expires_at));
    history.sort((a, b) => historyTime(b) - historyTime(a));
    return { enabled, pending, history, access: this.access.list(person, now) };
  }

  owned(person: Person, id: string): ApprovalRow | undefined {
    const row = this.db.prepare(`${WITH_DEADLINE} WHERE a.id = ? AND owner = ?`).get(id, person.subject) as ApprovalRow | undefined;
    return row && this.current(row) ? row : undefined;
  }

  work(relay: string, includePending: boolean): string[] {
    return this.db.prepare(`
      SELECT id FROM approvals WHERE work IS NOT NULL AND relay = ?
        AND (? OR work != 'poll' OR json_extract(state, '$.status') = 'running')
    `).all(relay, Number(includePending)).map(({ id }) => String(id));
  }

  find(id: string): ApprovalRow | undefined {
    return this.db.prepare("SELECT * FROM approvals WHERE id = ?").get(id) as ApprovalRow | undefined;
  }

  awaitState(id: string, work: "verify" | "closed"): void {
    this.db.prepare("UPDATE approvals SET work = ? WHERE id = ?").run(work, id);
  }

  acknowledged(id: string): void {
    this.db.prepare("UPDATE approvals SET work = NULL WHERE id = ? AND work = 'ack'").run(id);
  }

  apply(row: ApprovalRow, update: RelayUpdate, now: number): boolean {
    const before = JSON.parse(row.state) as HouseApprovalState;
    const { state, outcome } = update;
    if (before.status === "running" && (!("choice" in state) || state.choice !== before.choice || state.answered_at !== before.answered_at)) return false;
    if (before.status === state.status && row.work !== "verify") return false;
    return this.transaction(() => {
      const changed = this.db.prepare(`
        UPDATE approvals SET state = ?, work = ? WHERE id = ? AND state = ? AND work = ?
      `).run(JSON.stringify(state), outcome ? "ack" : "poll", row.id, row.state, row.work);
      if (!changed.changes) return false;
      if (outcome) {
        const event: HouseApprovalDelivery["event"] = {
          kind: "approval", id: randomUUID(), occurred_at: state.finished_at, approval_id: row.id,
          agent_id: row.agent_id, tool: row.tool, ...outcome,
        };
        this.db.prepare("INSERT INTO approval_pending (approval_id, event_id, expires_ms, event) VALUES (?, ?, ?, ?)")
          .run(row.id, event.id, now + this.ttl, JSON.stringify(event));
      }
      return true;
    });
  }

  pending(agent: Agent, status: HouseAgentStatus, now: number, limit: number): HouseApprovalDelivery[] {
    if (!agent.owner || status.sleep.state !== "awake" || !limit) return [];
    const rows = this.db.prepare(`
      SELECT p.event FROM approval_pending p JOIN approvals a ON a.id = p.approval_id
      WHERE a.agent = ? AND a.agent_id = ? AND a.owner = ? AND p.expires_ms > ? ORDER BY p.seq LIMIT ?
    `).all(agent.subject, agent.actor.id, agent.owner.subject, now, limit);
    return rows.map(({ event }) => ({ kind: "approval", stream: "dm.approvals", delivery: "now", owner: false,
      event: JSON.parse(String(event)) as HouseApprovalDelivery["event"] }));
  }

  acknowledge(agent: Agent, ids: readonly string[], now: number): ApprovalNotice[] {
    if (!agent.owner || !ids.length) return [];
    const remove = this.db.prepare(`
      DELETE FROM approval_pending WHERE event_id = ? AND expires_ms > ? AND EXISTS
        (SELECT 1 FROM approvals WHERE id = approval_id AND agent = ? AND agent_id = ? AND owner = ?) RETURNING approval_id
    `);
    let changed = false;
    for (const id of ids) {
      const row = remove.get(id, now, agent.subject, agent.actor.id, agent.owner.subject);
      if (!row) continue;
      this.delivery(String(row.approval_id), "delivered", now);
      changed = true;
    }
    return changed ? [{ kind: "approvals", owner: agent.owner.subject }] : [];
  }

  expire(now: number): ApprovalNotice[] {
    const expired = this.db.prepare("DELETE FROM approval_pending WHERE expires_ms <= ? RETURNING approval_id, expires_ms").all(now);
    const notices = this.access.expire(now);
    for (const { approval_id, expires_ms } of expired) {
      const id = String(approval_id);
      this.delivery(id, "expired", Number(expires_ms));
      const row = this.find(id)!;
      if (this.current(row)) notices.push({ kind: "approvals", owner: row.owner });
    }
    return notices;
  }

  private delivery(id: string, status: "delivered" | "expired", ms: number): void {
    this.db.prepare("UPDATE approvals SET state = json_set(state, '$.delivery', json(?)) WHERE id = ?")
      .run(JSON.stringify({ status, at: new Date(ms).toISOString() }), id);
  }
}
