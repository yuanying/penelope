import type { DatabaseSync } from "node:sqlite";

import type { HouseDirectEvent, HouseEvent, HouseOutingSpeechEvent, HouseUnread } from "@penelope/contract";

import { OUTING_STREAM_PREFIX, outingStream, type Agent, type Person } from "./config.ts";

export const READ_SCHEMA = `
  CREATE TABLE read_positions (
    subject TEXT NOT NULL,
    stream TEXT NOT NULL,
    seq INTEGER NOT NULL,
    PRIMARY KEY (subject, stream)
  );
  PRAGMA user_version = 6;
`;

type Conversation = { id: string; group: "rooms" | "dms" | "outing"; readers: ReadonlyMap<string, Person> };
type Counts = { total: number; badge: number };
type Speech = Extract<HouseEvent | HouseDirectEvent, { kind: "speech" }> | HouseOutingSpeechEvent;

export class Unread {
  private readonly db: DatabaseSync;
  private readonly conversations = new Map<string, Conversation>();
  private readonly totals = new Map<string, HouseUnread>();

  constructor(db: DatabaseSync, people: ReadonlyMap<string, Person>, rooms: Iterable<string>, dms: Iterable<{ agent: Agent; owner: Person; stream: string }>) {
    this.db = db;
    for (const id of rooms) this.conversations.set(id, { id, group: "rooms", readers: people });
    for (const { agent, owner, stream } of dms) {
      this.conversations.set(stream, { id: agent.actor.id, group: "dms", readers: new Map([[owner.subject, owner]]) });
    }
    for (const person of people.values()) {
      this.totals.set(person.subject, { rooms: {}, dms: {}, badge: 0 });
      this.conversations.set(outingStream(person), { id: person.actor.id, group: "outing", readers: new Map([[person.subject, person]]) });
    }
  }

  reconcile(): void {
    const remove = this.db.prepare("DELETE FROM read_positions WHERE subject = ? AND stream = ?");
    for (const { subject, stream } of this.db.prepare("SELECT subject, stream FROM read_positions").all() as { subject: string; stream: string }[]) {
      if (!stream.startsWith(OUTING_STREAM_PREFIX) && !this.conversations.get(stream)?.readers.has(subject)) remove.run(subject, stream);
    }
    const latest = this.db.prepare("SELECT coalesce(max(seq), 0) AS seq FROM events").get()!.seq as number;
    const initialize = this.db.prepare("INSERT INTO read_positions (subject, stream, seq) VALUES (?, ?, ?) ON CONFLICT DO NOTHING");
    const position = this.db.prepare("SELECT seq FROM read_positions WHERE subject = ? AND stream = ?");
    for (const [stream, conversation] of this.conversations) {
      for (const person of conversation.readers.values()) {
        if (conversation.group !== "outing") initialize.run(person.subject, stream, latest);
        const seq = position.get(person.subject, stream)?.seq as number | undefined;
        if (seq === undefined) continue;
        const { total, badge } = seq === latest ? { total: 0, badge: 0 } : this.count(person, stream, conversation, seq, latest);
        this.add(person, conversation, total, badge);
      }
    }
  }

  initializeOuting(person: Person, seq: number): void {
    if (this.of(person).outing !== undefined) return;
    this.db.prepare("INSERT INTO read_positions (subject, stream, seq) VALUES (?, ?, ?)")
      .run(person.subject, outingStream(person), seq);
  }

  outingJoined(person: Person): void {
    const unread = this.of(person);
    if (unread.outing === undefined) this.totals.set(person.subject, { ...unread, outing: 0 });
  }

  of(person: Person): HouseUnread {
    return this.totals.get(person.subject)!;
  }

  speech(stream: string, event: Speech): void {
    const conversation = this.conversations.get(stream)!;
    for (const person of conversation.readers.values()) {
      if (event.actor.kind === "person" && event.actor.id === person.actor.id) continue;
      const badge = conversation.group !== "rooms" || ("to" in event && event.to.includes(person.actor.id));
      this.add(person, conversation, 1, Number(badge));
    }
  }

  readThrough(person: Person, stream: string, id: string): boolean | undefined {
    const conversation = this.conversations.get(stream)!;
    const bounds = this.db.prepare(`
      SELECT r.seq AS previous, e.seq AS through FROM read_positions r
      JOIN events e ON e.stream = r.stream AND e.id = ? AND e.outing_owner IS ?
      WHERE r.subject = ? AND r.stream = ?
    `).get(id, conversation.group === "outing" ? person.subject : null, person.subject, stream) as
      { previous: number; through: number } | undefined;
    if (!bounds) return;
    if (bounds.through <= bounds.previous) return false;
    const { total, badge } = this.count(person, stream, conversation, bounds.previous, bounds.through);
    this.db.prepare("UPDATE read_positions SET seq = ? WHERE subject = ? AND stream = ?")
      .run(bounds.through, person.subject, stream);
    if (total > 0) this.add(person, conversation, -total, -badge);
    return total > 0;
  }

  private add(person: Person, { group, id }: Conversation, total: number, badge: number): void {
    const unread = this.of(person);
    if (group === "outing") {
      this.totals.set(person.subject, { ...unread, outing: (unread.outing ?? 0) + total, badge: unread.badge + badge });
      return;
    }
    const counts = unread[group];
    this.totals.set(person.subject, {
      ...unread, [group]: { ...counts, [id]: (Object.hasOwn(counts, id) ? counts[id]! : 0) + total }, badge: unread.badge + badge,
    });
  }

  private count(person: Person, stream: string, { group }: Conversation, after: number, through: number): Counts {
    const { id } = person.actor;
    return this.db.prepare(`
      SELECT count(*) AS total, count(*) FILTER (WHERE ? OR EXISTS (
        SELECT 1 FROM json_each(e.body, '$.to') WHERE value = ?
      )) AS badge
      FROM events e WHERE stream = ? AND outing_owner IS ? AND seq > ? AND seq <= ? AND json_extract(body, '$.kind') = 'speech'
        AND NOT (json_extract(body, '$.actor.kind') = 'person' AND json_extract(body, '$.actor.id') = ?)
    `).get(Number(group !== "rooms"), id, stream, group === "outing" ? person.subject : null, after, through, id) as Counts;
  }
}
