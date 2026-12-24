import type { DatabaseSync } from "node:sqlite";

import type { HouseAgentStatus, HouseEvent, HouseMoveDelivery } from "@penelope/contract";

import type { Agent, Person } from "./config.ts";
import type { DeliveryQueue } from "./deliveries.ts";
import { isResident } from "./residence.ts";

export const MOVE_SCHEMA = `
  CREATE TABLE move_pending (
    recipient TEXT PRIMARY KEY NOT NULL,
    owner_subject TEXT NOT NULL,
    event_seq INTEGER NOT NULL REFERENCES events(seq),
    expires_ms INTEGER NOT NULL
  );
  PRAGMA user_version = 21;
`;

export class Moves implements DeliveryQueue<HouseMoveDelivery> {
  private readonly db: DatabaseSync;

  constructor(db: DatabaseSync) {
    this.db = db;
  }

  record(subject: string, owner: Person, seq: number, expires: number): void {
    this.db.prepare("INSERT INTO move_pending (recipient, owner_subject, event_seq, expires_ms) VALUES (?, ?, ?, ?)")
      .run(subject, owner.subject, seq, expires);
  }

  forget(subject: string): void {
    this.db.prepare("DELETE FROM move_pending WHERE recipient = ?").run(subject);
  }

  reconcile(agents: ReadonlyMap<string, Agent>): void {
    const rows = this.db.prepare(`
      SELECT p.recipient, p.owner_subject, json_extract(e.body, '$.actor.id') AS agent_id, e.stream, m.room
      FROM move_pending p LEFT JOIN events e ON e.seq = p.event_seq LEFT JOIN room_members m ON m.subject = p.recipient
    `).all();
    for (const { recipient, owner_subject, agent_id, stream, room } of rows) {
      const subject = recipient as string;
      const agent = agents.get(subject);
      if (!agent || agent.owner?.subject !== owner_subject || agent.actor.id !== agent_id || room !== stream || !isResident(this.db, subject)) {
        this.forget(subject);
      }
    }
  }

  expire(now: number): void {
    this.db.prepare("DELETE FROM move_pending WHERE expires_ms <= ?").run(now);
  }

  acknowledge(agent: Agent, ids: readonly string[]): [] {
    const remove = this.db.prepare("DELETE FROM move_pending WHERE recipient = ? AND event_seq = (SELECT seq FROM events WHERE id = ?)");
    for (const id of ids) remove.run(agent.subject, id);
    return [];
  }

  pending(agent: Agent, _status: HouseAgentStatus, now: number, limit: number): HouseMoveDelivery[] {
    if (limit === 0 || !agent.owner) return [];
    const row = this.db.prepare(`
      SELECT e.body FROM move_pending p JOIN events e ON e.seq = p.event_seq WHERE p.recipient = ? AND p.expires_ms > ?
    `).get(agent.subject, now);
    if (!row) return [];
    const { id, occurred_at, room, occupants } = JSON.parse(row.body as string) as Extract<HouseEvent, { kind: "enter" | "leave" }>;
    return [{
      kind: "move", stream: room.id, owner: true, delivery: "now",
      event: { kind: "move", id, occurred_at, room, occupants, actor: agent.owner.actor, agent_id: agent.actor.id },
    }];
  }
}
