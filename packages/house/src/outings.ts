import { randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";

import type { HouseLocationDelivery, HouseLocationFix, HouseLocationReadsResponse, HouseLocationSender, HouseLocationUploadResult, HouseOuting } from "@penelope/contract";

import { DIRECT_STREAM_PREFIX, type Agent, type Person, type Resident } from "./config.ts";
import type { DeliveryQueue } from "./deliveries.ts";
import type { DeviceCredential } from "./devices.ts";
import type { LocationInput } from "./input.ts";
import { isResident } from "./residence.ts";

export const LOCATION_SCHEMA = `
  CREATE TABLE location_senders (
    subject TEXT PRIMARY KEY NOT NULL REFERENCES person_profile(subject),
    device_id TEXT NOT NULL UNIQUE REFERENCES app_devices(id) ON DELETE CASCADE
  );
  CREATE TABLE owner_locations (
    subject TEXT PRIMARY KEY NOT NULL REFERENCES location_senders(subject) ON DELETE CASCADE,
    place TEXT NOT NULL,
    latitude REAL NOT NULL,
    longitude REAL NOT NULL,
    accuracy_m REAL NOT NULL,
    measured_ms INTEGER NOT NULL
  );
  CREATE INDEX owner_locations_by_measurement ON owner_locations (measured_ms);
  CREATE TABLE location_reads (
    id TEXT PRIMARY KEY NOT NULL,
    owner_subject TEXT NOT NULL REFERENCES person_profile(subject),
    agent_id TEXT NOT NULL,
    agent_name TEXT NOT NULL,
    requested_ms INTEGER NOT NULL
  );
  CREATE INDEX location_reads_by_owner ON location_reads (owner_subject, requested_ms DESC);
  CREATE INDEX location_reads_by_request ON location_reads (requested_ms);
  CREATE INDEX person_departures ON events (json_extract(body, '$.actor.id'), seq DESC)
    WHERE dm_owner IS NULL AND json_extract(body, '$.actor.kind') = 'person' AND json_extract(body, '$.kind') = 'leave';
  PRAGMA user_version = 9;
`;

export const LOCATION_DELIVERY_SCHEMA = `
  CREATE TABLE location_pending (
    id TEXT PRIMARY KEY NOT NULL,
    owner_subject TEXT NOT NULL REFERENCES owner_locations(subject) ON DELETE CASCADE,
    recipient TEXT NOT NULL,
    body TEXT NOT NULL,
    delivery TEXT NOT NULL CHECK (delivery IN ('now', 'batch')),
    expires_ms INTEGER NOT NULL
  );
  CREATE INDEX location_pending_by_recipient ON location_pending (recipient, owner_subject);
  CREATE INDEX location_pending_by_owner ON location_pending (owner_subject);
  CREATE INDEX location_pending_by_expiry ON location_pending (expires_ms);
  PRAGMA user_version = 10;
`;

export const COMPANION_SCHEMA = `
  CREATE TABLE outing_companions (
    owner_subject TEXT NOT NULL,
    agent_subject TEXT PRIMARY KEY NOT NULL
  );
  CREATE INDEX companions_by_owner ON outing_companions (owner_subject);
  ALTER TABLE pending ADD COLUMN joined_owner INTEGER NOT NULL DEFAULT 0 CHECK (joined_owner IN (0, 1));
  PRAGMA user_version = 11;
`;

export const OUTING_SCHEMA = `
  ALTER TABLE agent_status RENAME TO old_agent_status;
  CREATE TABLE agent_status (
    subject TEXT PRIMARY KEY NOT NULL,
    body TEXT NOT NULL,
    protocol INTEGER CHECK (protocol IN (2, 3))
  );
  INSERT INTO agent_status SELECT subject, body, protocol FROM old_agent_status;
  DROP TABLE old_agent_status;
  ALTER TABLE events ADD COLUMN outing_owner TEXT;
  DELETE FROM read_positions WHERE stream GLOB 'outing.*';
  DROP TABLE outing_companions;
  CREATE TABLE outing_companions (
    owner_subject TEXT NOT NULL,
    agent_subject TEXT PRIMARY KEY NOT NULL,
    join_seq INTEGER NOT NULL REFERENCES events(seq)
  );
  CREATE INDEX companions_by_owner ON outing_companions (owner_subject);
  PRAGMA user_version = 12;
`;

const DAY_MS = 24 * 60 * 60_000;
const LOCATION_TTL_MS = DAY_MS;
const DEPARTURE_GRACE_MS = 2 * 60_000;
const LOCATION_READ_TTL_MS = 30 * DAY_MS;

export class Outings {
  private readonly db: DatabaseSync;
  private readonly agents: ReadonlyMap<string, Agent>;

  constructor(db: DatabaseSync, agents: ReadonlyMap<string, Agent>) {
    this.db = db;
    this.agents = agents;
  }

  /** The owner's place changes, kept for each of the owner's agents. */
  readonly locations: DeliveryQueue<HouseLocationDelivery> = {
    acknowledge: (agent, ids) => {
      const owner = agent.owner?.subject;
      if (owner === undefined) return [];
      const remove = this.db.prepare("DELETE FROM location_pending WHERE id = ? AND recipient = ? AND owner_subject = ?");
      for (const id of ids) remove.run(id, agent.subject, owner);
      return [];
    },
    pending: (agent, _status, now, limit) => {
      const owner = agent.owner?.subject;
      if (owner === undefined || limit === 0) return [];
      const rows = this.db.prepare(`
        SELECT body, delivery FROM location_pending WHERE recipient = ? AND owner_subject = ? AND expires_ms > ?
        ORDER BY rowid LIMIT ?
      `).all(agent.subject, owner, now, limit) as { body: string; delivery: HouseLocationDelivery["delivery"] }[];
      return rows.map(({ body, delivery }) => {
        const event = JSON.parse(body) as HouseLocationDelivery["event"];
        return { kind: "location", event, stream: `${DIRECT_STREAM_PREFIX}location.${event.actor.id}`, delivery, owner: true };
      });
    },
  };

  locationSender(person: Person): HouseLocationSender | null {
    const row = this.db.prepare(`
      SELECT d.id, d.name FROM location_senders s JOIN app_devices d ON d.id = s.device_id AND d.subject = s.subject WHERE s.subject = ?
    `).get(person.subject) as HouseLocationSender | undefined;
    return row ?? null;
  }

  selectLocationSender({ person, id }: DeviceCredential): HouseLocationSender {
    this.db.prepare(`
      INSERT INTO location_senders (subject, device_id) VALUES (?, ?)
      ON CONFLICT (subject) DO UPDATE SET device_id = excluded.device_id WHERE device_id <> excluded.device_id
    `).run(person.subject, id);
    return this.locationSender(person)!;
  }

  unselectLocationSender({ person, id }: DeviceCredential): void {
    this.db.prepare("DELETE FROM location_senders WHERE subject = ? AND device_id = ?").run(person.subject, id);
  }

  storeLocation(person: Person, fix: LocationInput, now: number): HouseLocationUploadResult {
    if (fix.measured_ms <= now - LOCATION_TTL_MS) return { kind: "stale" };
    const leftAt = this.db.prepare(`
      SELECT json_extract(body, '$.occurred_at') AS occurred_at FROM events
      WHERE dm_owner IS NULL AND json_extract(body, '$.actor.kind') = 'person' AND json_extract(body, '$.kind') = 'leave'
        AND json_extract(body, '$.actor.id') = ?
      ORDER BY seq DESC LIMIT 1
    `).get(person.actor.id)?.occurred_at as string | undefined;
    if (leftAt !== undefined && fix.measured_ms < Date.parse(leftAt) - DEPARTURE_GRACE_MS) return { kind: "stale" };
    const { place, latitude, longitude, accuracy_m, measured_ms } = fix;
    this.db.prepare("DELETE FROM owner_locations WHERE subject = ? AND measured_ms <= ?").run(person.subject, now - LOCATION_TTL_MS);
    const previous = this.db.prepare("SELECT place, measured_ms FROM owner_locations WHERE subject = ?")
      .get(person.subject) as { place: string; measured_ms: number } | undefined;
    if (previous && measured_ms <= previous.measured_ms) return { kind: "stale" };
    this.db.prepare(`
      INSERT INTO owner_locations (subject, place, latitude, longitude, accuracy_m, measured_ms) VALUES (?, ?, ?, ?, ?, ?)
      ON CONFLICT (subject) DO UPDATE SET place = excluded.place, latitude = excluded.latitude, longitude = excluded.longitude,
        accuracy_m = excluded.accuracy_m, measured_ms = excluded.measured_ms
    `).run(person.subject, place, latitude, longitude, accuracy_m, measured_ms);
    if (previous?.place !== place) this.queueLocation(person, fix, now);
    return { kind: "stored" };
  }

  private queueLocation(person: Person, { place, measured_ms }: LocationInput, now: number): void {
    const enqueue = this.db.prepare(`
      INSERT INTO location_pending (id, owner_subject, recipient, body, delivery, expires_ms) VALUES (?, ?, ?, ?, ?, ?)
    `);
    const companions = new Set(this.companionsOf(person).map(({ subject }) => subject));
    const location = { place, measured_at: new Date(measured_ms).toISOString() };
    const occurred_at = new Date(now).toISOString();
    for (const agent of this.agents.values()) {
      if (agent.owner?.subject !== person.subject || !isResident(this.db, agent.subject)) continue;
      const event: HouseLocationDelivery["event"] = { id: randomUUID(), occurred_at, kind: "location", actor: person.actor, location };
      const delivery = companions.has(agent.subject) ? "now" : "batch";
      enqueue.run(event.id, person.subject, agent.subject, JSON.stringify(event), delivery, measured_ms + LOCATION_TTL_MS);
    }
  }

  clearLocation(subject: string): void {
    this.db.prepare("DELETE FROM owner_locations WHERE subject = ?").run(subject);
  }

  locate(owner: Person, { actor }: Agent, now: number): HouseLocationFix | undefined {
    const row = this.db.prepare(`
      SELECT latitude, longitude, accuracy_m, measured_ms FROM owner_locations WHERE subject = ? AND measured_ms > ?
    `).get(owner.subject, now - LOCATION_TTL_MS) as (Omit<HouseLocationFix, "measured_at"> & { measured_ms: number }) | undefined;
    if (!row) return;
    this.db.prepare(`
      INSERT INTO location_reads (id, owner_subject, agent_id, agent_name, requested_ms) VALUES (?, ?, ?, ?, ?)
    `).run(randomUUID(), owner.subject, actor.id, actor.name, now);
    const { measured_ms, ...fix } = row;
    return { ...fix, measured_at: new Date(measured_ms).toISOString() };
  }

  locationReads(person: Person, now: number): HouseLocationReadsResponse {
    const rows = this.db.prepare(`
      SELECT agent_id, agent_name, requested_ms FROM location_reads WHERE owner_subject = ? AND requested_ms > ?
      ORDER BY requested_ms DESC, rowid DESC
    `).all(person.subject, now - LOCATION_READ_TTL_MS) as { agent_id: string; agent_name: string; requested_ms: number }[];
    return { reads: rows.map(({ agent_id, agent_name, requested_ms }) => ({
      agent: { id: agent_id, name: agent_name, kind: "agent" }, requested_at: new Date(requested_ms).toISOString(),
    })) };
  }

  view(person: Person, now: number): HouseOuting {
    const row = this.db.prepare("SELECT place, measured_ms FROM owner_locations WHERE subject = ? AND measured_ms > ?")
      .get(person.subject, now - LOCATION_TTL_MS) as { place: string; measured_ms: number } | undefined;
    return {
      location: row ? { place: row.place, measured_at: new Date(row.measured_ms).toISOString() } : null,
      companions: this.companionsOf(person).map(({ actor }) => actor.id),
    };
  }

  companionsOf(owner: Resident): Agent[] {
    const rows = this.db.prepare("SELECT agent_subject FROM outing_companions WHERE owner_subject = ?")
      .all(owner.subject) as { agent_subject: string }[];
    return rows.map(({ agent_subject }) => this.agents.get(agent_subject)!)
      .sort((a, b) => a.actor.id < b.actor.id ? -1 : a.actor.id > b.actor.id ? 1 : 0);
  }

  isCompanion(agent: Agent): boolean {
    return this.db.prepare("SELECT 1 FROM outing_companions WHERE agent_subject = ? AND owner_subject = ?")
      .get(agent.subject, agent.owner?.subject ?? null) !== undefined;
  }

  join(owner: Person, agent: Agent, joinSeq: number): void {
    this.db.prepare("INSERT INTO outing_companions (owner_subject, agent_subject, join_seq) VALUES (?, ?, ?)")
      .run(owner.subject, agent.subject, joinSeq);
  }

  removeCompanion(agentSubject: string): { owner_subject: string; join_seq: number } | undefined {
    return this.db.prepare("DELETE FROM outing_companions WHERE agent_subject = ? RETURNING owner_subject, join_seq")
      .get(agentSubject) as { owner_subject: string; join_seq: number } | undefined;
  }

  removeCompanions(owner: Person): boolean {
    const { changes } = this.db.prepare("DELETE FROM outing_companions WHERE owner_subject = ?").run(owner.subject);
    return changes !== 0;
  }

  formerCompanions(): string[] {
    const companions = this.db.prepare("SELECT owner_subject, agent_subject FROM outing_companions")
      .all() as { owner_subject: string; agent_subject: string }[];
    return companions.filter(({ owner_subject, agent_subject }) =>
      this.agents.get(agent_subject)?.owner?.subject !== owner_subject).map(({ agent_subject }) => agent_subject);
  }

  reconcileLocations(): void {
    const removeLocationPending = this.db.prepare("DELETE FROM location_pending WHERE recipient = ? AND owner_subject = ?");
    const locationRecipients = this.db.prepare("SELECT DISTINCT recipient, owner_subject FROM location_pending").all() as { recipient: string; owner_subject: string }[];
    for (const { recipient, owner_subject } of locationRecipients) {
      if (this.agents.get(recipient)?.owner?.subject !== owner_subject) removeLocationPending.run(recipient, owner_subject);
    }
  }

  expire(now: number): void {
    this.db.prepare("DELETE FROM owner_locations WHERE measured_ms <= ?").run(now - LOCATION_TTL_MS);
    this.db.prepare("DELETE FROM location_pending WHERE expires_ms <= ?").run(now);
    this.db.prepare("DELETE FROM location_reads WHERE requested_ms <= ?").run(now - LOCATION_READ_TTL_MS);
  }
}
