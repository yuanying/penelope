import { randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";

import type {
  HouseAgentStatus, HousePersonSleep, HousePersonStatus, HousePersonStatusDelivery, HousePersonStatusDeliveryEvent,
} from "@penelope/contract";

import type { Agent, Person } from "./config.ts";
import type { DeliveryQueue } from "./deliveries.ts";
import { isResident } from "./residence.ts";

export const PERSON_STATUS_SCHEMA = `
  CREATE TABLE person_status (
    subject TEXT PRIMARY KEY NOT NULL,
    sleep_state TEXT CHECK (sleep_state IN ('awake', 'asleep')),
    sleep_since_ms INTEGER,
    wake_ms INTEGER,
    note TEXT,
    note_written_ms INTEGER
  );
  CREATE TABLE person_status_pending (
    recipient TEXT NOT NULL,
    person_subject TEXT NOT NULL,
    id TEXT NOT NULL,
    occurred_ms INTEGER NOT NULL,
    changed TEXT NOT NULL CHECK (changed IN ('sleep', 'note')),
    status TEXT NOT NULL,
    PRIMARY KEY (recipient, person_subject)
  );
  PRAGMA user_version = 17;
`;

export type PersonStatusChange =
  | { changed: "sleep"; state: "awake" }
  | { changed: "sleep"; state: "asleep"; wake_ms?: number }
  | { changed: "note"; text: string | null };

type StatusRow = {
  sleep_state: HousePersonSleep["state"] | null;
  sleep_since_ms: number | null;
  wake_ms: number | null;
  note: string | null;
  note_written_ms: number | null;
};

type PendingRow = {
  person_subject: string;
  id: string;
  occurred_ms: number;
  changed: HousePersonStatusDeliveryEvent["changed"];
  status: string;
};

function statusOf(row: StatusRow | undefined): HousePersonStatus {
  let sleep: HousePersonSleep | null = null;
  if (row?.sleep_state) {
    const since = new Date(row.sleep_since_ms!).toISOString();
    sleep = row.sleep_state === "awake" || row.wake_ms === null ? { state: row.sleep_state, since }
      : { state: "asleep", since, wake_at: new Date(row.wake_ms).toISOString() };
  }
  const note = row?.note == null ? null : { text: row.note, written_at: new Date(row.note_written_ms!).toISOString() };
  return { sleep, note };
}

export class PersonStatuses implements DeliveryQueue<HousePersonStatusDelivery> {
  private readonly db: DatabaseSync;
  private readonly people: ReadonlyMap<string, Person>;
  private readonly agents: ReadonlyMap<string, Agent>;

  constructor(db: DatabaseSync, people: ReadonlyMap<string, Person>, agents: ReadonlyMap<string, Agent>) {
    this.db = db;
    this.people = people;
    this.agents = agents;
  }

  read(subject: string): HousePersonStatus {
    return statusOf(this.db.prepare("SELECT * FROM person_status WHERE subject = ?").get(subject) as StatusRow | undefined);
  }

  // The caller commits the status and its pending deliveries in the same transaction.
  change(person: Person, change: PersonStatusChange, now: number): { status: HousePersonStatus; changed: boolean } {
    const row = (change.changed === "sleep" ? this.db.prepare(`
      INSERT INTO person_status (subject, sleep_state, sleep_since_ms, wake_ms) VALUES (?, ?, ?, ?)
      ON CONFLICT (subject) DO UPDATE SET sleep_state = excluded.sleep_state, wake_ms = excluded.wake_ms,
        sleep_since_ms = CASE WHEN sleep_state IS excluded.sleep_state THEN sleep_since_ms ELSE excluded.sleep_since_ms END
      WHERE sleep_state IS NOT excluded.sleep_state OR wake_ms IS NOT excluded.wake_ms
      RETURNING *
    `).get(person.subject, change.state, now, change.state === "asleep" ? change.wake_ms ?? null : null) : this.db.prepare(`
      INSERT INTO person_status (subject, note, note_written_ms) SELECT :subject, :note, :written
      WHERE :note IS NOT NULL OR EXISTS (SELECT 1 FROM person_status WHERE subject = :subject AND note IS NOT NULL)
      ON CONFLICT (subject) DO UPDATE SET note = excluded.note, note_written_ms = excluded.note_written_ms
      WHERE note IS NOT excluded.note
      RETURNING *
    `).get({ subject: person.subject, note: change.text, written: change.text === null ? null : now })) as StatusRow | undefined;
    if (!row) return { status: this.read(person.subject), changed: false };
    const status = statusOf(row);
    this.enqueue(person, change.changed, status, now);
    return { status, changed: true };
  }

  wakeOnSpeech(person: Person, now: number): void {
    const row = this.db.prepare(`
      UPDATE person_status SET sleep_state = 'awake', sleep_since_ms = ?, wake_ms = NULL
      WHERE subject = ? AND sleep_state = 'asleep' RETURNING *
    `).get(now, person.subject) as StatusRow | undefined;
    if (row) this.enqueue(person, "sleep", statusOf(row), now);
  }

  private enqueue(person: Person, changed: HousePersonStatusDeliveryEvent["changed"], status: HousePersonStatus, now: number): void {
    const put = this.db.prepare(`
      INSERT INTO person_status_pending (recipient, person_subject, id, occurred_ms, changed, status) VALUES (?, ?, ?, ?, ?, ?)
      ON CONFLICT (recipient, person_subject) DO UPDATE SET id = excluded.id, occurred_ms = excluded.occurred_ms,
        changed = excluded.changed, status = excluded.status
    `);
    const id = randomUUID();
    const snapshot = JSON.stringify(status);
    for (const recipient of this.agents.keys()) {
      if (isResident(this.db, recipient)) put.run(recipient, person.subject, id, now, changed, snapshot);
    }
  }

  acknowledge(agent: Agent, ids: readonly string[]): [] {
    if (ids.length === 0) return [];
    const remove = this.db.prepare("DELETE FROM person_status_pending WHERE recipient = ? AND id = ?");
    for (const id of ids) remove.run(agent.subject, id);
    return [];
  }

  // A change waits, without expiring, until the agent is awake.
  pending(agent: Agent, status: HouseAgentStatus, _now: number, limit: number): HousePersonStatusDelivery[] {
    if (status.sleep.state !== "awake" || limit <= 0) return [];
    const rows = this.db.prepare(`
      SELECT person_subject, id, occurred_ms, changed, status FROM person_status_pending
      WHERE recipient = ? ORDER BY occurred_ms, id LIMIT ?
    `).all(agent.subject, limit) as PendingRow[];
    return rows.flatMap(({ person_subject, id, occurred_ms, changed, status }) => {
      const person = this.people.get(person_subject);
      if (!person) return [];
      const event = {
        id, occurred_at: new Date(occurred_ms).toISOString(), actor: person.actor, kind: "person_status", changed,
        status: JSON.parse(status),
      } as HousePersonStatusDeliveryEvent;
      return [{ kind: "person_status", event, stream: `dm.status.${person.actor.id}`, delivery: "carry", owner: agent.owner?.subject === person_subject }];
    });
  }

  reconcile(): void {
    const removePending = this.db.prepare("DELETE FROM person_status_pending WHERE recipient = ? AND person_subject = ?");
    const pending = this.db.prepare("SELECT recipient, person_subject FROM person_status_pending").all() as { recipient: string; person_subject: string }[];
    for (const { recipient, person_subject } of pending) {
      if (!this.agents.has(recipient) || !this.people.has(person_subject)) removePending.run(recipient, person_subject);
    }
    const removeStatus = this.db.prepare("DELETE FROM person_status WHERE subject = ?");
    for (const { subject } of this.db.prepare("SELECT subject FROM person_status").all() as { subject: string }[]) {
      if (!this.people.has(subject)) removeStatus.run(subject);
    }
  }
}
