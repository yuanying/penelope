import { randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";

import {
  HOUSE_REACTION_LIMIT_PER_USER, type HouseActor, type HouseAgentStatus, type HouseDirectDeliveryStatus, type HouseDirectEvent,
  type HouseEvent, type HouseOutingSpeechEvent, type HouseReactionDelivery, type HouseReactionGroup, type HouseReactionState, type HouseRoom,
} from "@penelope/contract";

import type { Agent, Resident } from "./config.ts";
import type { DeliveryQueue } from "./deliveries.ts";
import { isResident } from "./residence.ts";

export const REACTION_SCHEMA = `
  ALTER TABLE events ADD COLUMN author_subject TEXT;
  ALTER TABLE events ADD COLUMN reaction_version INTEGER NOT NULL DEFAULT 0;
  CREATE TABLE speech_receipts (
    event_seq INTEGER NOT NULL REFERENCES events(seq),
    recipient TEXT NOT NULL,
    received_ms INTEGER NOT NULL,
    PRIMARY KEY (event_seq, recipient)
  );
  CREATE TABLE reactions (
    id TEXT PRIMARY KEY NOT NULL,
    event_seq INTEGER NOT NULL REFERENCES events(seq),
    reactor_subject TEXT NOT NULL,
    actor TEXT NOT NULL,
    emoji TEXT NOT NULL,
    added_ms INTEGER NOT NULL,
    UNIQUE (event_seq, reactor_subject, emoji)
  );
  CREATE TABLE reaction_pending (
    reaction_id TEXT NOT NULL REFERENCES reactions(id),
    recipient TEXT NOT NULL,
    expires_ms INTEGER NOT NULL,
    PRIMARY KEY (reaction_id, recipient)
  );
  CREATE INDEX reaction_pending_by_recipient ON reaction_pending (recipient);
  CREATE INDEX reaction_pending_by_expiry ON reaction_pending (expires_ms);
  CREATE TRIGGER remove_reaction_pending BEFORE DELETE ON reactions BEGIN
    DELETE FROM reaction_pending WHERE reaction_id = OLD.id;
  END;
  CREATE TRIGGER remove_speech_reactions BEFORE DELETE ON events BEGIN
    DELETE FROM reactions WHERE event_seq = OLD.seq;
    DELETE FROM speech_receipts WHERE event_seq = OLD.seq;
  END;
  PRAGMA user_version = 16;
`;

type Speech = Extract<HouseEvent, { kind: "speech" }> | HouseDirectEvent | HouseOutingSpeechEvent;
type SpeechRow = {
  seq: number;
  reaction_version: number;
  body: string;
  stream: string;
  author_subject: string | null;
  dm_agent: string | null;
  dm_owner: string | null;
  outing_owner: string | null;
  delivery_status: HouseDirectDeliveryStatus | null;
};
export type ReactionSpeech = Omit<SpeechRow, "body"> & { event: Speech };
type ReactionRow = { emoji: string; actor: string; reactor_subject: string };
export type ReactionSnapshot = { reaction_version: number; rows: (Omit<ReactionRow, "actor"> & { actor: HouseActor })[] };

function speechOf({ body, ...row }: SpeechRow): ReactionSpeech {
  return { ...row, event: JSON.parse(body) as Speech };
}

export function speechAuthor(speech: ReactionSpeech): string | null {
  return speech.author_subject ?? (speech.event.actor.kind === "agent" ? speech.dm_agent : speech.dm_owner);
}

function excerptOf({ text, images }: Speech): string {
  const normalized = text.replace(/[\s\p{Cc}]+/gu, " ").trim();
  if (normalized) {
    const points = [...normalized];
    return points.length <= 80 ? normalized : `${points.slice(0, 79).join("")}…`;
  }
  const pdf = images?.some(({ mime_type }) => mime_type === "application/pdf");
  const image = images?.some(({ mime_type }) => mime_type !== "application/pdf");
  return pdf ? (image ? "[image and PDF]" : "[PDF]") : image ? "[image]" : "[no text]";
}

export function reactionStateFor({ reaction_version, rows }: ReactionSnapshot, viewer: string): HouseReactionState {
  const groups = new Map<string, HouseReactionGroup>();
  for (const { emoji, actor, reactor_subject } of rows) {
    let group = groups.get(emoji);
    if (!group) groups.set(emoji, group = { emoji, count: 0, actors: [], mine: false });
    group.actors.push(actor);
    group.count++;
    group.mine ||= reactor_subject === viewer;
  }
  return { reaction_version, reactions: [...groups.values()] };
}

export class Reactions implements DeliveryQueue<HouseReactionDelivery> {
  private readonly db: DatabaseSync;
  private readonly rooms: ReadonlyMap<string, HouseRoom>;

  constructor(db: DatabaseSync, rooms: ReadonlyMap<string, HouseRoom>) {
    this.db = db;
    this.rooms = rooms;
  }

  canAccess(agent: Agent, speech: ReactionSpeech): boolean {
    if (speech.dm_owner === null && !isResident(this.db, agent.subject)) return false;
    if (speech.outing_owner !== null) return agent.owner?.subject === speech.outing_owner;
    if (speech.dm_owner !== null) return speech.dm_agent === agent.subject && agent.owner?.subject === speech.dm_owner;
    return this.rooms.has(speech.stream);
  }

  speech(id: string): ReactionSpeech | undefined {
    const row = this.db.prepare(`
      SELECT seq, stream, body, author_subject, dm_agent, dm_owner, outing_owner, delivery_status, reaction_version
      FROM events WHERE id = ? AND json_extract(body, '$.kind') = 'speech'
    `).get(id) as SpeechRow | undefined;
    if (row) return speechOf(row);
  }

  received(speech: ReactionSpeech, recipient: string): boolean {
    if (speech.author_subject === null && speech.dm_agent === recipient && speech.event.actor.kind === "person" && speech.delivery_status === "delivered") return true;
    return this.db.prepare("SELECT 1 FROM speech_receipts WHERE event_seq = ? AND recipient = ?").get(speech.seq, recipient) !== undefined;
  }

  snapshot(seq: number, reaction_version?: number): ReactionSnapshot {
    if (reaction_version === undefined) {
      reaction_version = this.db.prepare("SELECT reaction_version FROM events WHERE seq = ?").get(seq)!.reaction_version as number;
    }
    const rows = reaction_version === 0 ? [] : this.db.prepare(`
      SELECT emoji, actor, reactor_subject FROM reactions WHERE event_seq = ? ORDER BY emoji, added_ms, id
    `).all(seq) as ReactionRow[];
    return { reaction_version, rows: rows.map(({ actor, ...row }) => ({ ...row, actor: JSON.parse(actor) as HouseActor })) };
  }

  change(seq: number, actor: Resident, emoji: string, remove: boolean, recipient: string | undefined, now: number, expires: number): "changed" | "unchanged" | "limit" {
    if (remove) {
      if (!this.db.prepare("DELETE FROM reactions WHERE event_seq = ? AND reactor_subject = ? AND emoji = ?").run(seq, actor.subject, emoji).changes) return "unchanged";
    } else {
      const { count, present } = this.db.prepare(`
        SELECT count(*) AS count, max(emoji = ?) AS present FROM reactions WHERE event_seq = ? AND reactor_subject = ?
      `).get(emoji, seq, actor.subject)!;
      if (present) return "unchanged";
      if (Number(count) >= HOUSE_REACTION_LIMIT_PER_USER) return "limit";
      const id = randomUUID();
      this.db.prepare("INSERT INTO reactions (id, event_seq, reactor_subject, actor, emoji, added_ms) VALUES (?, ?, ?, ?, ?, ?)")
        .run(id, seq, actor.subject, JSON.stringify(actor.actor), emoji, now);
      if (recipient !== undefined) this.db.prepare("INSERT INTO reaction_pending (reaction_id, recipient, expires_ms) VALUES (?, ?, ?)").run(id, recipient, expires);
    }
    this.db.prepare("UPDATE events SET reaction_version = reaction_version + 1 WHERE seq = ?").run(seq);
    return "changed";
  }

  acknowledge(agent: Agent, ids: readonly string[]): [] {
    const remove = this.db.prepare("DELETE FROM reaction_pending WHERE reaction_id = ? AND recipient = ?");
    for (const id of ids) remove.run(id, agent.subject);
    return [];
  }

  expire(now: number): void {
    this.db.prepare("DELETE FROM reaction_pending WHERE expires_ms <= ?").run(now);
  }

  pending(agent: Agent, _status: HouseAgentStatus, now: number, limit: number): HouseReactionDelivery[] {
    if (limit === 0) return [];
    const rows = this.db.prepare(`
      SELECT e.seq, e.stream, e.body, e.author_subject, e.dm_agent, e.dm_owner, e.outing_owner, e.delivery_status, e.reaction_version,
        r.id AS reaction_id, r.actor, r.reactor_subject, r.emoji, r.added_ms
      FROM reaction_pending p JOIN reactions r ON r.id = p.reaction_id JOIN events e ON e.seq = r.event_seq
      WHERE p.recipient = ? AND p.expires_ms > ? AND json_extract(e.body, '$.kind') = 'speech'
      ORDER BY p.rowid
    `).iterate(agent.subject, now) as Iterable<SpeechRow & ReactionRow & { reaction_id: string; added_ms: number }>;
    const delivery: HouseReactionDelivery[] = [];
    for (const { reaction_id, actor, reactor_subject, emoji, added_ms, ...row } of rows) {
      const speech = speechOf(row);
      const { event } = speech;
      if (event.actor.kind !== "agent" || speechAuthor(speech) !== agent.subject || !this.canAccess(agent, speech)) continue;
      const conversation = "room" in event ? { room: event.room } : "dm" in event ? { dm: event.dm } : { outing: event.outing };
      delivery.push({
        kind: "reaction", stream: speech.stream, owner: reactor_subject === agent.owner?.subject, delivery: "carry",
        event: {
          kind: "reaction", id: reaction_id, actor: JSON.parse(actor) as HouseActor, occurred_at: new Date(added_ms).toISOString(),
          reaction: emoji, added: true, ...conversation,
          target: { id: event.id, actor: { ...event.actor, kind: "agent" }, occurred_at: event.occurred_at, excerpt: excerptOf(event) },
        },
      });
      if (delivery.length === limit) break;
    }
    return delivery;
  }
}
