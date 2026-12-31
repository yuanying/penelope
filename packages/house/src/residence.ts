import { randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";

import type { HouseAgentStatus, HousePauseAccepted, HousePauseDelivery, HouseResidenceDelivery } from "@penelope/contract";

import type { Agent, HouseConfig, Person } from "./config.ts";
import type { DeliveryQueue } from "./deliveries.ts";

export const RESIDENCE_SCHEMA = `
  CREATE TABLE agent_departures (
    agent_subject TEXT PRIMARY KEY NOT NULL,
    departed_ms INTEGER NOT NULL
  );
  CREATE TABLE residence_pending (
    recipient TEXT PRIMARY KEY NOT NULL,
    id TEXT NOT NULL,
    occurred_ms INTEGER NOT NULL,
    expires_ms INTEGER NOT NULL,
    body TEXT NOT NULL
  );
  CREATE TABLE pause_holds (
    agent_subject TEXT PRIMARY KEY NOT NULL,
    hold_until_ms INTEGER NOT NULL
  );
  ALTER TABLE agent_status ADD COLUMN paused INTEGER CHECK (paused IN (0, 1));
  PRAGMA user_version = 20;
`;

export function isResident(db: DatabaseSync, subject: string): boolean {
  return !db.prepare("SELECT 1 FROM agent_departures WHERE agent_subject = ?").get(subject);
}

const PAUSE_TTL_MS = 30_000;
const CLOCK_SKEW_MS = 5_000;

export class Residence implements DeliveryQueue<HouseResidenceDelivery> {
  private readonly db: DatabaseSync;
  private readonly requests = new Map<string, HousePauseDelivery>();

  constructor(db: DatabaseSync) {
    this.db = db;
  }

  initialize(agents: HouseConfig["agents"], newDatabase: boolean, now: number): void {
    // compat(until: v0.65.0): Older databases lack agent_residence_initialized. Its presence marks a completed upgrade.
    if (!this.db.prepare("SELECT 1 FROM sqlite_schema WHERE type = 'table' AND name = 'agent_residence_initialized'").get()) {
      if (!newDatabase && agents.some(agent => !agent.initialResident)) {
        throw new Error("Start the house with the original registrations before adding agents with initial_resident: false");
      }
      this.db.exec(`
        CREATE TABLE agent_residence_initialized (agent_subject TEXT PRIMARY KEY NOT NULL) STRICT;
        INSERT INTO agent_residence_initialized (agent_subject) SELECT agent_subject FROM agent_departures;
      `);
    }
    const register = this.db.prepare(`
      INSERT INTO agent_residence_initialized (agent_subject) VALUES (?) ON CONFLICT (agent_subject) DO NOTHING
    `);
    const depart = this.db.prepare(`
      INSERT INTO agent_departures (agent_subject, departed_ms) VALUES (?, ?) ON CONFLICT (agent_subject) DO NOTHING
    `);
    for (const { subject, initialResident } of agents) {
      const { changes } = register.run(subject);
      if (changes && !initialResident) depart.run(subject, now);
    }
  }

  request(agent: Agent, paused: boolean, current: boolean, now: number): HousePauseAccepted {
    if (current === paused) {
      this.requests.delete(agent.subject);
      return { expires_at: new Date(now).toISOString() };
    }
    const queued = this.requests.get(agent.subject);
    if (queued?.paused === paused && Date.parse(queued.expires_at) > now) return { expires_at: queued.expires_at };
    const expires = now + PAUSE_TTL_MS;
    // A request in flight can still take effect after a resume replaces it or the house restarts.
    if (paused) this.db.prepare(`
      INSERT INTO pause_holds (agent_subject, hold_until_ms) VALUES (?, ?)
      ON CONFLICT (agent_subject) DO UPDATE SET hold_until_ms = max(hold_until_ms, excluded.hold_until_ms)
    `).run(agent.subject, expires + CLOCK_SKEW_MS);
    const expires_at = new Date(expires).toISOString();
    this.requests.set(agent.subject, { kind: "pause", id: randomUUID(), paused, expires_at });
    return { expires_at };
  }

  held(agent: Agent, now: number): boolean {
    return !!this.db.prepare("SELECT 1 FROM pause_holds WHERE agent_subject = ? AND hold_until_ms > ?").get(agent.subject, now);
  }

  pause(agent: Agent, paused: boolean, ack: readonly string[], now: number): HousePauseDelivery | undefined {
    const request = this.requests.get(agent.subject);
    if (request && request.paused !== paused && !ack.includes(request.id) && Date.parse(request.expires_at) > now) return request;
  }

  forgetPause(agent: Agent): void {
    this.requests.delete(agent.subject);
  }

  depart({ subject }: Agent, now: number): void {
    this.db.prepare("INSERT INTO agent_departures (agent_subject, departed_ms) VALUES (?, ?)").run(subject, now);
    this.db.prepare(`
      DELETE FROM pending WHERE recipient = ? AND EXISTS (SELECT 1 FROM events WHERE seq = pending.event_seq AND dm_owner IS NULL)
    `).run(subject);
    this.db.prepare(`
      DELETE FROM reaction_pending WHERE recipient = ? AND EXISTS (
        SELECT 1 FROM reactions r JOIN events e ON e.seq = r.event_seq WHERE r.id = reaction_pending.reaction_id AND e.dm_owner IS NULL
      )
    `).run(subject);
    this.db.prepare("DELETE FROM location_pending WHERE recipient = ?").run(subject);
    this.db.prepare("DELETE FROM person_status_pending WHERE recipient = ?").run(subject);
    this.db.prepare("DELETE FROM widget_action_pending WHERE recipient = ?").run(subject);
    this.db.prepare("DELETE FROM widget_input_pending WHERE recipient = ?").run(subject);
  }

  returnHome(agent: Agent): void {
    this.db.prepare("DELETE FROM agent_departures WHERE agent_subject = ?").run(agent.subject);
  }

  notify(agent: Agent, owner: Person, resident: boolean, now: number, expires: number): void {
    const event: HouseResidenceDelivery["event"] = {
      id: randomUUID(), occurred_at: new Date(now).toISOString(), actor: owner.actor, kind: "residence", resident,
    };
    this.db.prepare(`
      INSERT OR REPLACE INTO residence_pending (recipient, id, occurred_ms, expires_ms, body) VALUES (?, ?, ?, ?, ?)
    `).run(agent.subject, event.id, now, expires, JSON.stringify(event));
  }

  acknowledge(agent: Agent, ids: readonly string[]): [] {
    const remove = this.db.prepare("DELETE FROM residence_pending WHERE recipient = ? AND id = ?");
    for (const id of ids) remove.run(agent.subject, id);
    return [];
  }

  pending(agent: Agent, _status: HouseAgentStatus, now: number, limit: number): HouseResidenceDelivery[] {
    if (!limit || !agent.owner) return [];
    const row = this.db.prepare("SELECT body FROM residence_pending WHERE recipient = ? AND expires_ms > ?").get(agent.subject, now);
    if (!row) return [];
    const event = JSON.parse(row.body as string) as HouseResidenceDelivery["event"];
    if (event.actor.id !== agent.owner.actor.id) return [];
    return [{ kind: "residence", event, stream: "dm.residence", delivery: "batch", owner: true }];
  }

  expire(now: number): void {
    this.db.prepare("DELETE FROM residence_pending WHERE expires_ms <= ?").run(now);
    this.db.prepare("DELETE FROM pause_holds WHERE hold_until_ms <= ?").run(now);
  }
}
