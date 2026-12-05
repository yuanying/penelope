import { createHash, randomUUID } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { isDeepStrictEqual } from "node:util";

import type {
  Framing, HouseActor, HouseAgentIdentity, HouseAgentStatus, HouseApnsRegistrationRequest, HouseAppDevicesResponse, HouseCameraResident,
  HouseCameraShot, HouseConversationDelivery,
  HouseConversationSyncResult, HouseConversationViewRequest, HouseDelivery,
  HouseDirectAvailability, HouseDirectDeliveryStatus, HouseDirectEvent, HouseDirectHistoryWithOutfit, HouseEvent, HouseExpression, HouseImage,
  HouseLocationDelivery, HouseLocationFix, HouseLocationReadsResponse, HouseLocationSender, HouseLocationSenderConflict,
  HouseLocationSharing, HouseLocationUploadResult, HouseOutfitChange, HouseOutfitEvent, HouseOuting, HouseOutingChat, HouseOutingDelivery, HouseOutingEvent, HouseOutingHistoryWithOutfit,
  HouseOutingSpeechEvent, HousePersonDirectEvent, HousePersonEvent, HousePersonFloor, HousePersonIdentity, HousePersonOccupant, HousePersonOutingEvent,
  HouseReactionState, HouseReactionUpdate, HouseReactRequest, HouseReactResult, HouseReplyResult,
  HouseOwnerStock, HouseResident, HouseRoom, HouseRoomHistoryWithOutfit, HouseSpeechResult, HouseStockOrder, HouseStockOrderDraft,
  HouseStockProgress, HouseStockProgressWithOrders, HouseStockWithOrders, HouseSyncResult, HouseUnread, HouseView,
  HouseWakeAccepted, HouseWakeDelivery, HouseWardrobeCatalog,
} from "@penelope/contract";

import { DIRECT_STREAM_PREFIX, outingStream, type Agent, type HouseConfig, type Person, type Resident } from "./config.ts";
import { InvalidInput, PENDING_LIMIT, toOf, type ImageInput, type LocationInput, type MessageInput, type ReplyInput, type SpeechInput,
  type StockUpload, type SyncInput } from "./input.ts";
import { PERSON_STATUS_SCHEMA, PersonStatuses, type PersonStatusChange } from "./person-status.ts";
import { REACTION_SCHEMA, Reactions, reactionConversation, reactionStateFor, speechAuthor, type ReactionSnapshot, type ReactionSpeech } from "./reactions.ts";
import { ORDER_SCHEMA, STOCK_SCHEMA, Stock, type CameraDemand } from "./stock.ts";
import { READ_SCHEMA, Unread } from "./unread.ts";
import { CATALOG_SCHEMA, WARDROBE_SCHEMA, Wardrobes } from "./wardrobes.ts";

const STATUS_LEASE_MS = 15_000;
const WAKE_TTL_MS = 30_000;
const DAY_MS = 24 * 60 * 60_000;
const DELIVERY_TTL_MS = DAY_MS;
const LOCATION_TTL_MS = DAY_MS;
const DEPARTURE_GRACE_MS = 2 * 60_000;
const LOCATION_READ_TTL_MS = 30 * DAY_MS;

const SCHEMA = `
  CREATE TABLE room_members (
    subject TEXT PRIMARY KEY NOT NULL,
    room TEXT NOT NULL
  );
  CREATE INDEX members_by_room ON room_members (room);
  CREATE TABLE room_events (
    seq INTEGER PRIMARY KEY,
    id TEXT NOT NULL UNIQUE,
    room TEXT NOT NULL,
    body TEXT NOT NULL
  );
  CREATE INDEX history_by_room ON room_events (room, seq);
  CREATE TABLE pending (
    recipient TEXT NOT NULL,
    event_seq INTEGER NOT NULL REFERENCES room_events(seq),
    expires_ms INTEGER NOT NULL,
    delivery TEXT NOT NULL CHECK (delivery IN ('now', 'batch')),
    answer INTEGER NOT NULL CHECK (answer IN (0, 1)),
    PRIMARY KEY (recipient, event_seq)
  );
  CREATE INDEX pending_by_expiry ON pending (expires_ms);
  CREATE TABLE agent_status (
    subject TEXT PRIMARY KEY NOT NULL,
    body TEXT NOT NULL
  );
  PRAGMA user_version = 1;
`;

const PEOPLE_SCHEMA = `
  CREATE TABLE person_profile (
    subject TEXT PRIMARY KEY NOT NULL,
    avatar_url TEXT,
    return_room TEXT
  );
  CREATE INDEX latest_speech_by_room ON room_events (room, seq DESC) WHERE json_extract(body, '$.kind') = 'speech';
  PRAGMA user_version = 2;
`;

const SESSION_SCHEMA = `
  ALTER TABLE person_profile ADD COLUMN github_user_id INTEGER;
  CREATE TABLE person_sessions (
    token_hash TEXT PRIMARY KEY NOT NULL,
    subject TEXT NOT NULL REFERENCES person_profile(subject),
    expires_ms INTEGER NOT NULL
  );
  CREATE INDEX person_sessions_by_subject ON person_sessions (subject);
  PRAGMA user_version = 3;
`;

const DIRECT_SCHEMA = `
  ALTER TABLE room_events RENAME TO events;
  ALTER TABLE events RENAME COLUMN room TO stream;
  ALTER TABLE events ADD COLUMN dm_owner TEXT;
  ALTER TABLE events ADD COLUMN dm_agent TEXT;
  ALTER TABLE events ADD COLUMN delivery_status TEXT CHECK (delivery_status IN ('pending', 'delivered', 'expired'));
  CREATE TABLE images (
    id TEXT PRIMARY KEY NOT NULL,
    event_seq INTEGER NOT NULL REFERENCES events(seq),
    mime_type TEXT NOT NULL,
    bytes BLOB NOT NULL
  );
  PRAGMA user_version = 4;
`;

const PROTOCOL_SCHEMA = `
  ALTER TABLE agent_status ADD COLUMN protocol INTEGER CHECK (protocol = 2);
  PRAGMA user_version = 5;
`;

const DEVICE_SCHEMA = `
  CREATE TABLE app_devices (
    id TEXT PRIMARY KEY NOT NULL,
    token_hash TEXT NOT NULL UNIQUE,
    subject TEXT NOT NULL REFERENCES person_profile(subject),
    name TEXT NOT NULL,
    created_ms INTEGER NOT NULL,
    last_used_ms INTEGER
  );
  CREATE INDEX app_devices_by_subject ON app_devices (subject, created_ms DESC);
  PRAGMA user_version = 7;
`;

const PUSH_SCHEMA = `
  CREATE TABLE app_push (
    id TEXT PRIMARY KEY NOT NULL,
    device_id TEXT NOT NULL UNIQUE REFERENCES app_devices(id),
    environment TEXT NOT NULL CHECK (environment IN ('sandbox', 'production')),
    device_token TEXT NOT NULL,
    public_key TEXT NOT NULL,
    UNIQUE (environment, device_token)
  );
  PRAGMA user_version = 8;
`;

const LOCATION_SCHEMA = `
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

const LOCATION_DELIVERY_SCHEMA = `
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

const COMPANION_SCHEMA = `
  CREATE TABLE outing_companions (
    owner_subject TEXT NOT NULL,
    agent_subject TEXT PRIMARY KEY NOT NULL
  );
  CREATE INDEX companions_by_owner ON outing_companions (owner_subject);
  ALTER TABLE pending ADD COLUMN joined_owner INTEGER NOT NULL DEFAULT 0 CHECK (joined_owner IN (0, 1));
  PRAGMA user_version = 11;
`;

const OUTING_SCHEMA = `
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

const HISTORY_LIMIT = 50;
const DEVICE_USE_INTERVAL_MS = 5 * 60_000;

export type PersonSession = { kind: "cookie"; id: string; person: Person; expires: number };
type DeviceCredential = { kind: "bearer"; id: string; person: Person };
export type PersonCredential = PersonSession | DeviceCredential;
export type PersonEvent = HousePersonEvent | HousePersonDirectEvent | HousePersonOutingEvent;
export type PersonStreamEvent = PersonEvent | HouseOutfitEvent;
export type ReactionChange = {
  audience: string | null;
  update: Omit<HouseReactionUpdate, keyof HouseReactionState>;
  snapshot: ReactionSnapshot;
};
export type PushRegistration = HouseApnsRegistrationRequest & { id: string };

function agentIdentity({ actor, avatar_url, avatar_urls, personal_url, chat_url }: Agent): HouseAgentIdentity {
  return { ...actor, avatar_url, avatar_urls, personal_url, chat_url };
}

function directEvent({ seq, body, delivery_status }: DirectRow): HousePersonDirectEvent {
  return { ...(JSON.parse(body) as HouseDirectEvent), seq, ...(delivery_status === null ? {} : { delivery_status }) };
}

export class Conflict extends Error {}
export class NotFound extends Error {}

type Activity = { kind: "enter" | "leave" } | ({ kind: "speech" } & SpeechInput);
type Occupant = { resident: Resident; status: HouseAgentStatus | null; avatar: string | null };
type LatestExpression = { seq: number; expression: HouseExpression };
type DirectPair = { agent: Agent; owner: Person; stream: string };
type DirectRow = { seq: number; body: string; delivery_status: HouseDirectDeliveryStatus | null };
type PendingRow = { body: string; stream: string; delivery: HouseDelivery["delivery"]; answer: number; joined_owner: number; outing_owner: string | null };
type SaveScope = { authorSubject?: string } & (
  | { pair: DirectPair; pending?: boolean; outingOwner?: never }
  | { pair?: never; pending?: never; outingOwner?: string }
);
type OutfitDestination = { room: HouseRoom } | { pair: DirectPair } | { outingOwner: Person };
type OutfitContext = { token: string; until: number; destination: OutfitDestination };
type Conversation = NonNullable<HouseConversationViewRequest["conversation"]>;
type CompanionshipEnd = { kind: "leave"; agentSubject: string } | { kind: "return"; owner: Person };
type ImageCopy = { mime_type: HouseImage["mime_type"]; bytes: Uint8Array };

function conversationDelivery({ body, stream, delivery, answer, joined_owner }: PendingRow, person: Person | undefined): HouseConversationDelivery {
  const event = JSON.parse(body) as HouseEvent | HouseDirectEvent;
  const owner = event.actor.kind === "person" && event.actor.id === person?.actor.id;
  return {
    event, stream, delivery, owner,
    ...(answer === 1 ? { answer_via: { tool: "reply" } } : {}),
    ...(owner && joined_owner === 1 ? { joined_owner: true } : {}),
  };
}

function outingDelivery({ body, stream, answer }: PendingRow): HouseOutingDelivery {
  const event = JSON.parse(body) as HouseOutingSpeechEvent;
  return {
    event, stream, delivery: "now", owner: event.actor.kind === "person" && event.actor.id === event.outing.owner_id,
    ...(answer === 1 ? { answer_via: { tool: "reply" } } : {}),
  };
}

function legacyDelivery({ body, delivery, answer }: PendingRow): HouseDelivery {
  let event = JSON.parse(body) as HouseEvent;
  if (event.kind === "speech") {
    const { images: _images, expression: _expression, ...legacy } = event;
    event = legacy;
  }
  return { event, delivery, ...(answer === 1 ? { answer_via: { command: "house say" } } : {}) };
}

export class House {
  private readonly db: DatabaseSync;
  private readonly name: string;
  private readonly rooms: Map<string, HouseRoom>;
  private readonly agents: Map<string, Agent>;
  private readonly people: Map<string, Person>;
  private readonly residents: Map<string, Resident>;
  private readonly ids: Set<string>;
  private readonly directByAgent = new Map<string, DirectPair>();
  private readonly unread: Unread;
  private readonly reactions: Reactions;
  private readonly personStatuses: PersonStatuses;
  private readonly wardrobes: Wardrobes;
  private readonly stock: Stock;
  private readonly outfitContexts = new Map<string, OutfitContext>();
  private readonly roomExpressions = new Map<string, LatestExpression>();
  private readonly directExpressions = new Map<string, LatestExpression>();
  private readonly outingExpressions = new Map<string, Map<string, LatestExpression>>();
  private readonly owners = new Set<string>();
  private readonly seen = new Map<string, { at: number; supportsWake: boolean; photoStatus: boolean }>();
  private readonly wakes = new Map<string, HouseWakeDelivery>();

  constructor(config: HouseConfig, now: number) {
    this.name = config.name;
    this.rooms = new Map(config.rooms.map((room) => [room.id, room]));
    this.agents = new Map(config.agents.map((agent) => [agent.subject, agent]));
    this.people = new Map(config.people.map((person) => [person.subject, person]));
    this.residents = new Map<string, Resident>([...this.agents, ...this.people]);
    this.ids = new Set([...this.residents.values()].map(({ actor }) => actor.id));
    for (const agent of config.agents) {
      const { owner } = agent;
      if (!owner) continue;
      this.owners.add(owner.subject);
      const hash = createHash("sha256").update(JSON.stringify([owner.subject, agent.subject])).digest("hex");
      this.directByAgent.set(agent.actor.id, { agent, owner, stream: `${DIRECT_STREAM_PREFIX}${hash}` });
    }
    this.db = new DatabaseSync(config.database);
    try {
      this.unread = new Unread(this.db, this.people, this.rooms.keys(), this.directByAgent.values());
      this.reactions = new Reactions(this.db);
      this.personStatuses = new PersonStatuses(this.db, this.people, this.agents);
      this.wardrobes = new Wardrobes(this.db, config.stock.dir);
      this.stock = new Stock(this.db, config.stock, (run) => this.transaction(run));
      this.db.exec("PRAGMA journal_mode = WAL");
      const version = this.db.prepare("PRAGMA user_version").get()?.user_version;
      if (typeof version !== "number" || !Number.isInteger(version) || version < 0 || version > 17) throw new Error("unknown house database version");
      this.transaction(() => {
        if (version === 0) this.db.exec(SCHEMA);
        if (version < 2) this.db.exec(PEOPLE_SCHEMA);
        if (version < 3) this.db.exec(SESSION_SCHEMA);
        if (version < 4) this.db.exec(DIRECT_SCHEMA);
        if (version < 5) this.db.exec(PROTOCOL_SCHEMA);
        if (version < 6) this.db.exec(READ_SCHEMA);
        if (version < 7) this.db.exec(DEVICE_SCHEMA);
        if (version < 8) this.db.exec(PUSH_SCHEMA);
        if (version < 9) this.db.exec(LOCATION_SCHEMA);
        if (version < 10) this.db.exec(LOCATION_DELIVERY_SCHEMA);
        if (version < 11) this.db.exec(COMPANION_SCHEMA);
        if (version < 12) this.db.exec(OUTING_SCHEMA);
        if (version < 13) this.db.exec(WARDROBE_SCHEMA);
        if (version < 14) this.db.exec(STOCK_SCHEMA);
        if (version < 15) this.db.exec(`${CATALOG_SCHEMA}${ORDER_SCHEMA}PRAGMA user_version = 15;`);
        if (version < 16) this.db.exec(REACTION_SCHEMA);
        if (version < 17) this.db.exec(PERSON_STATUS_SCHEMA);
        this.reconcileConfig(now);
        this.personStatuses.reconcile();
        this.unread.reconcile();
      });
      const ownedAgents = new Set(config.agents.filter(({ owner }) => owner).map(({ subject }) => subject));
      this.wardrobes.reconcile(ownedAgents);
      this.stock.reconcile(ownedAgents, now);
      this.loadExpressions();
    } catch (error) {
      this.db.close();
      throw error;
    }
  }

  close(): void {
    this.db.close();
  }

  agent(subject: string): Agent | undefined {
    return this.agents.get(subject);
  }

  person(login: string): Person | undefined {
    return this.people.get(`github:${login.toLowerCase()}`);
  }

  hasRoom(id: string): boolean {
    return this.rooms.has(id);
  }

  isOwner(person: Person): boolean {
    return this.owners.has(person.subject);
  }

  pinPerson(person: Person, profile: { id: number; avatar: string | null }): boolean {
    return this.db.prepare(`
      INSERT INTO person_profile (subject, github_user_id, avatar_url) VALUES (?, ?, ?)
      ON CONFLICT (subject) DO UPDATE SET github_user_id = excluded.github_user_id, avatar_url = excluded.avatar_url
      WHERE person_profile.github_user_id IS NULL OR person_profile.github_user_id = excluded.github_user_id
    `).run(person.subject, profile.id, profile.avatar).changes !== 0;
  }

  createPersonSession({ person, id, expires }: PersonSession, profile: { id: number; avatar: string | null }, now: number): boolean {
    return this.transaction(() => {
      if (!this.pinPerson(person, profile)) return false;
      this.db.prepare("DELETE FROM person_sessions WHERE expires_ms <= ?").run(now);
      this.db.prepare("INSERT INTO person_sessions (token_hash, subject, expires_ms) VALUES (?, ?, ?)").run(id, person.subject, expires);
      return true;
    });
  }

  personSession(tokenHash: string, now: number): PersonSession | undefined {
    const row = this.db.prepare("SELECT subject, expires_ms FROM person_sessions WHERE token_hash = ? AND expires_ms > ?")
      .get(tokenHash, now) as { subject: string; expires_ms: number } | undefined;
    if (!row) return;
    const person = this.people.get(row.subject);
    if (person) return { kind: "cookie", id: tokenHash, person, expires: row.expires_ms };
  }

  revokePersonSession(tokenHash: string): void {
    this.db.prepare("DELETE FROM person_sessions WHERE token_hash = ?").run(tokenHash);
  }

  createAppDevice(person: Person, githubId: number, tokenHash: string, name: string, now: number): boolean {
    if (!this.isOwner(person)) return false;
    return this.db.prepare(`
      INSERT INTO app_devices (id, token_hash, subject, name, created_ms)
      SELECT ?, ?, subject, ?, ? FROM person_profile WHERE subject = ? AND github_user_id = ?
    `).run(randomUUID(), tokenHash, name, now, person.subject, githubId).changes !== 0;
  }

  appDevice(tokenHash: string): DeviceCredential | undefined {
    const row = this.db.prepare("SELECT id, subject FROM app_devices WHERE token_hash = ?")
      .get(tokenHash) as { id: string; subject: string } | undefined;
    if (!row) return;
    const person = this.people.get(row.subject);
    // Ownership changes only at startup; check it again even after reconciliation.
    if (person && this.isOwner(person)) return { kind: "bearer", id: row.id, person };
  }

  noteDeviceUse(id: string, now: number): void {
    this.db.prepare(`
      UPDATE app_devices SET last_used_ms = ? WHERE id = ? AND (last_used_ms IS NULL OR last_used_ms <= ?)
    `).run(now, id, now - DEVICE_USE_INTERVAL_MS);
  }

  appDevices(person: Person): HouseAppDevicesResponse {
    const sender = this.locationSender(person);
    const rows = this.db.prepare(`
      SELECT id, name, created_ms, last_used_ms FROM app_devices WHERE subject = ?
      ORDER BY created_ms DESC, rowid DESC
    `).all(person.subject) as { id: string; name: string; created_ms: number; last_used_ms: number | null }[];
    return { devices: rows.map(({ id, name, created_ms, last_used_ms }) => ({
      id, name, created_at: new Date(created_ms).toISOString(),
      last_used_at: last_used_ms === null ? null : new Date(last_used_ms).toISOString(),
      location_sender: id === sender?.id,
    })) };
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

  storeLocation({ person, id }: DeviceCredential, fix: LocationInput, now: number): HouseLocationUploadResult | HouseLocationSenderConflict {
    return this.transaction(() => {
      const sender = this.locationSender(person);
      if (sender?.id !== id) return { error: "not-location-sender", sender };
      if (this.roomOf(person) !== undefined) return { kind: "in-room" };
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
    });
  }

  private queueLocation(person: Person, { place, measured_ms }: LocationInput, now: number): void {
    const enqueue = this.db.prepare(`
      INSERT INTO location_pending (id, owner_subject, recipient, body, delivery, expires_ms) VALUES (?, ?, ?, ?, ?, ?)
    `);
    const companions = new Set(this.companionsOf(person).map(({ subject }) => subject));
    const location = { place, measured_at: new Date(measured_ms).toISOString() };
    const occurred_at = new Date(now).toISOString();
    for (const agent of this.agents.values()) {
      if (agent.owner?.subject !== person.subject) continue;
      const event: HouseLocationDelivery["event"] = { id: randomUUID(), occurred_at, kind: "location", actor: person.actor, location };
      const delivery = companions.has(agent.subject) ? "now" : "batch";
      enqueue.run(event.id, person.subject, agent.subject, JSON.stringify(event), delivery, measured_ms + LOCATION_TTL_MS);
    }
  }

  locationSharing(credential: PersonCredential, now: number): HouseLocationSharing | undefined {
    const { person } = credential;
    if (!this.isOwner(person)) return;
    const sender = this.locationSender(person);
    const device = credential.kind === "bearer" ? { is_sender: credential.id === sender?.id } : {};
    return { sender, ...device, outing: this.outing(person, now) };
  }

  private outing(person: Person, now: number): HouseOuting | null {
    if (this.roomOf(person) !== undefined) return null;
    const row = this.db.prepare("SELECT place, measured_ms FROM owner_locations WHERE subject = ? AND measured_ms > ?")
      .get(person.subject, now - LOCATION_TTL_MS) as { place: string; measured_ms: number } | undefined;
    return {
      location: row ? { place: row.place, measured_at: new Date(row.measured_ms).toISOString() } : null,
      companions: this.companionsOf(person).map(({ actor }) => actor.id),
    };
  }

  private companionsOf(owner: Resident): Agent[] {
    const rows = this.db.prepare("SELECT agent_subject FROM outing_companions WHERE owner_subject = ?")
      .all(owner.subject) as { agent_subject: string }[];
    return rows.map(({ agent_subject }) => this.agents.get(agent_subject)!)
      .sort((a, b) => a.actor.id < b.actor.id ? -1 : a.actor.id > b.actor.id ? 1 : 0);
  }

  requestWake(owner: Person, agentId: string, wakeMs: number, now: number): HouseWakeAccepted {
    const { agent } = this.directPair(owner, agentId);
    const deployment = this.deployment(agent);
    if (!deployment || !this.agentConnected(agent, now)) throw new Conflict("wake-status-unavailable");
    const { sleep } = JSON.parse(deployment.body) as HouseAgentStatus;
    if (sleep.state !== "asleep" || Date.parse(sleep.wake_at) !== wakeMs || wakeMs <= now) {
      throw new Conflict("wake-sleep-changed");
    }
    if (!this.seen.get(agent.subject)?.supportsWake) throw new Conflict("deployment-unsupported");
    const wake_at = new Date(wakeMs).toISOString();
    const queued = this.wakes.get(agent.subject);
    if (queued?.wake_at === wake_at && Date.parse(queued.expires_at) > now) return { expires_at: queued.expires_at };
    const expires_at = new Date(Math.min(now + WAKE_TTL_MS, wakeMs)).toISOString();
    this.wakes.set(agent.subject, { id: randomUUID(), wake_at, expires_at });
    return { expires_at };
  }

  setCompanion(owner: Person, agentId: string, together: boolean, now: number): PersonEvent[] {
    const { agent } = this.directPair(owner, agentId);
    const event = this.transaction(() => {
      if (!together) return this.endCompanionship({ kind: "leave", agentSubject: agent.subject }, now);
      if (this.roomOf(owner) !== undefined || this.roomOf(agent) !== undefined) throw new Conflict("not-away");
      if (this.deployment(agent)?.protocol !== 3) throw new Conflict("deployment-unsupported");
      if (this.isCompanion(agent)) return;
      const joined = this.save(outingStream(owner), {
        id: randomUUID(), occurred_at: new Date(now).toISOString(), kind: "join", actor: agent.actor, outing: { owner_id: owner.actor.id },
      }, [], { outingOwner: owner.subject });
      this.db.prepare("INSERT INTO outing_companions (owner_subject, agent_subject, join_seq) VALUES (?, ?, ?)")
        .run(owner.subject, agent.subject, joined.seq);
      this.unread.initializeOuting(owner, joined.seq);
      return joined;
    });
    if (!event) return [];
    this.outfitContexts.delete(agent.subject);
    if (event.kind === "join") this.unread.outingJoined(owner);
    return [event];
  }

  private isCompanion(agent: Agent): boolean {
    return this.db.prepare("SELECT 1 FROM outing_companions WHERE agent_subject = ? AND owner_subject = ?")
      .get(agent.subject, agent.owner?.subject ?? null) !== undefined;
  }

  private clearOutingPending(agentSubject: string): void {
    this.db.prepare(`
      DELETE FROM pending WHERE recipient = ? AND EXISTS (
        SELECT 1 FROM events WHERE seq = pending.event_seq AND outing_owner IS NOT NULL
      )
    `).run(agentSubject);
  }

  private endCompanionship(end: CompanionshipEnd, now: number): HousePersonOutingEvent | undefined {
    const base = { id: randomUUID(), occurred_at: new Date(now).toISOString() };
    if (end.kind === "return") {
      const { owner } = end;
      const { changes } = this.db.prepare("DELETE FROM outing_companions WHERE owner_subject = ?").run(owner.subject);
      if (!changes) return;
      return this.save(outingStream(owner), {
        ...base, kind: "return", actor: owner.actor, outing: { owner_id: owner.actor.id },
      }, [], { outingOwner: owner.subject });
    }
    const removed = this.db.prepare("DELETE FROM outing_companions WHERE agent_subject = ? RETURNING owner_subject, join_seq")
      .get(end.agentSubject) as { owner_subject: string; join_seq: number } | undefined;
    if (!removed) return;
    this.clearOutingPending(end.agentSubject);
    const { stream, body } = this.db.prepare("SELECT stream, body FROM events WHERE seq = ?")
      .get(removed.join_seq) as { stream: string; body: string };
    const { outing, actor } = JSON.parse(body) as HouseOutingEvent;
    return this.save(stream, { ...base, kind: "leave", outing, actor }, [], { outingOwner: removed.owner_subject });
  }

  locate({ actor, owner }: Agent, now: number): HouseLocationFix {
    return this.transaction(() => {
      if (!owner || this.roomOf(owner) !== undefined) throw new NotFound("location-unavailable");
      const row = this.db.prepare(`
        SELECT latitude, longitude, accuracy_m, measured_ms FROM owner_locations WHERE subject = ? AND measured_ms > ?
      `).get(owner.subject, now - LOCATION_TTL_MS) as (Omit<HouseLocationFix, "measured_at"> & { measured_ms: number }) | undefined;
      if (!row) throw new NotFound("location-unavailable");
      this.db.prepare(`
        INSERT INTO location_reads (id, owner_subject, agent_id, agent_name, requested_ms) VALUES (?, ?, ?, ?, ?)
      `).run(randomUUID(), owner.subject, actor.id, actor.name, now);
      const { measured_ms, ...fix } = row;
      return { ...fix, measured_at: new Date(measured_ms).toISOString() };
    });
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

  private locationSender(person: Person): HouseLocationSender | null {
    const row = this.db.prepare(`
      SELECT d.id, d.name FROM location_senders s JOIN app_devices d ON d.id = s.device_id AND d.subject = s.subject WHERE s.subject = ?
    `).get(person.subject) as HouseLocationSender | undefined;
    return row ?? null;
  }

  revokeAppDevice(person: Person, id: string): boolean {
    return this.transaction(() => this.deleteAppDevices(person.subject, id));
  }

  registerPush(deviceId: string, { device_token, environment, public_key }: HouseApnsRegistrationRequest): void {
    this.transaction(() => {
      this.db.prepare("DELETE FROM app_push WHERE device_id = ? OR (environment = ? AND device_token = ?)")
        .run(deviceId, environment, device_token);
      this.db.prepare("INSERT INTO app_push (id, device_id, environment, device_token, public_key) VALUES (?, ?, ?, ?, ?)")
        .run(randomUUID(), deviceId, environment, device_token, public_key);
    });
  }

  unregisterPush(deviceId: string): void {
    this.db.prepare("DELETE FROM app_push WHERE device_id = ?").run(deviceId);
  }

  dropPushRegistration(id: string): void {
    this.db.prepare("DELETE FROM app_push WHERE id = ?").run(id);
  }

  pushRegistrations(person: Person): PushRegistration[] {
    if (!this.isOwner(person)) return [];
    return this.db.prepare(`
      SELECT p.id, p.environment, p.device_token, p.public_key
      FROM app_push p JOIN app_devices d ON p.device_id = d.id WHERE d.subject = ?
    `).all(person.subject) as PushRegistration[];
  }

  changePersonStatus(person: Person, change: PersonStatusChange, now: number) {
    return this.transaction(() => this.personStatuses.change(person, change, now));
  }

  identity(person: Person): HousePersonIdentity {
    const avatar = this.db.prepare("SELECT avatar_url FROM person_profile WHERE subject = ?").get(person.subject)?.avatar_url as string | null | undefined;
    return { ...person.actor, person_status: this.personStatuses.read(person.subject), ...(avatar ? { avatar_url: avatar } : {}) };
  }

  view(agent: Agent, now: number): HouseView {
    const rooms = [...this.rooms.values()].map((room) => ({ ...room, occupants: this.visibleIn(room.id, now) }));
    const owner = agent.owner;
    const outing = owner ? this.outing(owner, now) : null;
    return {
      name: this.name, you: agent.actor.id, owner: owner?.actor.id ?? null, rooms, away: this.away(rooms).map(({ actor }) => actor),
      person_statuses: Object.fromEntries([...this.people.values()].map(({ actor, subject }) => [actor.id, this.personStatuses.read(subject)])),
      ...(owner && outing && (outing.companions.length > 0 || this.locationSender(owner)) ? { owner_outing: outing } : {}),
    };
  }

  personFloor(now: number, connectedPeople: ReadonlySet<string>): HousePersonFloor {
    const latest = this.db.prepare("SELECT body FROM events WHERE stream = ? AND json_extract(body, '$.kind') = 'speech' ORDER BY seq DESC LIMIT 1");
    const rooms = [...this.rooms.values()].map((room) => {
      const occupants = this.inRoom(room.id).map(({ resident, status, avatar }): HousePersonOccupant => {
        const agent = this.agents.get(resident.subject);
        if (agent) {
          const connected = this.agentConnected(agent, now);
          const outfit = connected ? this.wardrobes.outfit(agent.subject) : undefined;
          return { ...agentIdentity(agent), ...this.roomExpression(agent.actor.id), connected, status: connected ? status : null, ...(outfit ? { outfit } : {}) };
        }
        return { ...resident.actor, kind: "person", connected: connectedPeople.has(resident.subject),
          person_status: this.personStatuses.read(resident.subject), ...(avatar ? { avatar_url: avatar } : {}) };
      });
      const row = latest.get(room.id);
      let last_speech = null;
      if (row) {
        const { id, actor, occurred_at, text } = JSON.parse(row.body as string) as Extract<HouseEvent, { kind: "speech" }>;
        const chars = [...text.trim().split(/\r?\n/, 1)[0]!];
        const preview = chars.length <= 200 ? chars.join("") : `${chars.slice(0, 199).join("")}…`;
        last_speech = { id, actor, occurred_at, text: preview };
      }
      return { ...room, occupants, last_speech };
    });
    const away = this.away(rooms).map(({ subject }) => {
      const agent = this.agents.get(subject);
      return agent
        ? { ...agentIdentity(agent), ...this.roomExpression(agent.actor.id) }
        : { ...this.identity(this.people.get(subject)!), connected: connectedPeople.has(subject) };
    });
    return { name: this.name, rooms, away };
  }

  floorFor(person: Person, floor: HousePersonFloor, now: number): HousePersonFloor {
    const outing = this.unread.of(person).outing === undefined ? undefined : this.outingExpressions.get(person.subject);
    if (!outing && !this.isOwner(person)) return floor;
    const owned = (id: string) => {
      const pair = this.directByAgent.get(id);
      return pair?.owner.subject === person.subject ? pair : undefined;
    };
    const expressionOf = (id: string, pair: DirectPair | undefined) => {
      const direct = pair && this.directExpressions.get(pair.stream);
      const outside = outing?.get(id);
      const latest = outside && outside.seq > (direct?.seq ?? 0) ? outside : direct;
      return latest && latest.seq > (this.roomExpressions.get(id)?.seq ?? 0) ? { expression: latest.expression } : {};
    };
    return {
      ...floor,
      rooms: floor.rooms.map((room) => ({
        ...room,
        occupants: room.occupants.map((resident) => resident.kind === "agent"
          ? { ...resident, ...expressionOf(resident.id, owned(resident.id)) } : resident),
      })),
      away: floor.away.map((resident) => {
        if (resident.kind !== "agent") return resident;
        const pair = owned(resident.id);
        const deployment = pair && this.agentConnected(pair.agent, now) ? this.deployment(pair.agent) : undefined;
        const outfit = deployment && pair ? this.wardrobes.outfit(pair.agent.subject) : undefined;
        return { ...resident, ...expressionOf(resident.id, pair), ...(deployment ? { status: JSON.parse(deployment.body) as HouseAgentStatus } : {}), ...(outfit ? { outfit } : {}) };
      }),
    };
  }

  private roomExpression(id: string): { expression?: HouseExpression } {
    const latest = this.roomExpressions.get(id);
    return latest ? { expression: latest.expression } : {};
  }

  private loadExpressions(): void {
    const rows = this.db.prepare(`
      SELECT seq, stream, dm_owner, outing_owner,
        json_extract(body, '$.actor.id') AS actor_id,
        json_extract(body, '$.expression') AS expression
      FROM events WHERE json_extract(body, '$.kind') = 'speech' AND json_extract(body, '$.actor.kind') = 'agent'
      ORDER BY seq
    `).iterate();
    for (const { seq, stream, dm_owner, outing_owner, actor_id, expression } of rows) {
      const id = actor_id as string;
      const latest = { seq: Number(seq), expression: (expression as HouseExpression | null) ?? "neutral" };
      if (typeof stream !== "string") continue;
      if (typeof outing_owner === "string") {
        this.rememberOutingExpression(outing_owner, id, latest);
      } else if (dm_owner === null) {
        if (this.rooms.has(stream)) this.roomExpressions.set(id, latest);
      } else if (this.directByAgent.get(id)?.stream === stream) this.directExpressions.set(stream, latest);
    }
  }

  private rememberExpression(stream: string, event: PersonEvent): void {
    if (event.kind !== "speech" || event.actor.kind !== "agent") return;
    const latest = { seq: event.seq, expression: event.expression ?? "neutral" };
    if ("outing" in event) {
      const owner = this.person(event.outing.owner_id);
      if (owner) this.rememberOutingExpression(owner.subject, event.actor.id, latest);
    } else if ("dm" in event) this.directExpressions.set(stream, latest);
    else this.roomExpressions.set(event.actor.id, latest);
  }

  private rememberOutingExpression(owner: string, id: string, latest: LatestExpression): void {
    let expressions = this.outingExpressions.get(owner);
    if (!expressions) this.outingExpressions.set(owner, expressions = new Map());
    expressions.set(id, latest);
  }

  directAvailability(person: Person, now: number, companions: readonly string[]): HouseDirectAvailability[] {
    return [...this.directByAgent.values()].filter(({ owner }) => owner.subject === person.subject).map(({ agent }) => {
      const connected = this.agentConnected(agent, now);
      const deployment = this.deployment(agent);
      const modern = deployment?.protocol != null;
      const inRoom = this.roomOf(agent) !== undefined;
      const send = inRoom ? "in-room" : modern ? "ready" : "deployment-unsupported";
      const status = connected && !inRoom && modern ? JSON.parse(deployment.body) as HouseAgentStatus : undefined;
      const sleeping = status !== undefined && status.sleep.state !== "awake";
      const activity = sleeping ? undefined : status?.activity;
      return {
        agent_id: agent.actor.id, send, sleeping, connected,
        ...(companions.includes(agent.actor.id) ? { outing: true as const } : {}),
        ...(activity === undefined ? {} : { activity }),
      };
    });
  }

  unreadOf(person: Person): HouseUnread {
    return this.unread.of(person);
  }

  outingChat(person: Person): HouseOutingChat | undefined {
    if (this.unread.of(person).outing === undefined) return;
    return { owner_id: person.actor.id, open: this.roomOf(person) === undefined && this.companionsOf(person).length > 0 };
  }

  conversationStream(person: Person, conversation: Conversation): string {
    if (conversation.kind === "room") return this.room(conversation.room_id).id;
    if (conversation.kind === "dm") return this.directPair(person, conversation.agent_id).stream;
    if (this.unread.of(person).outing === undefined) throw new NotFound("outing conversation not found");
    return outingStream(person);
  }

  readThrough(person: Person, conversation: Conversation, through: string): boolean {
    const stream = this.conversationStream(person, conversation);
    const changed = this.unread.readThrough(person, stream, through);
    if (changed === undefined) throw new NotFound("event not found in conversation");
    return changed;
  }

  react(caller: { agent: Agent } | { person: Person; conversation: Conversation }, { id, emoji, remove = false }: HouseReactRequest, now: number): {
    result: HouseReactResult; change?: ReactionChange;
  } {
    return this.transaction(() => {
      const speech = this.reactions.speech(id);
      if (!speech) throw new NotFound("speech-not-found");
      const author = speechAuthor(speech);
      const recipient = author !== null && speech.event.actor.kind === "agent" ? this.agents.get(author) : undefined;
      let actor: Resident;
      if ("agent" in caller) {
        actor = caller.agent;
        if (!this.agentCanAccessSpeech(caller.agent, speech) || (author !== actor.subject && !this.reactions.received(speech, actor.subject))) {
          throw new NotFound("speech-not-found");
        }
      } else {
        actor = caller.person;
        let stream: string;
        try {
          stream = this.conversationStream(caller.person, caller.conversation);
        } catch (error) {
          if (error instanceof NotFound) throw new NotFound("speech-not-found");
          throw error;
        }
        if (speech.stream !== stream || (speech.dm_owner ?? speech.outing_owner ?? actor.subject) !== actor.subject) {
          throw new NotFound("speech-not-found");
        }
        if (caller.conversation.kind === "room") this.requireInRoom(actor, caller.conversation.room_id);
      }
      const deliverTo = recipient && recipient.subject !== actor.subject && this.agentCanAccessSpeech(recipient, speech) ? recipient.subject : undefined;
      const status = this.reactions.change(speech.seq, actor, emoji, remove, deliverTo, now, now + DELIVERY_TTL_MS);
      if (status === "limit") throw new Conflict("reaction-limit");
      const result = { id, emoji, added: !remove, changed: status === "changed" };
      if (!result.changed) return { result };
      return { result, change: {
        audience: speech.dm_owner ?? speech.outing_owner,
        update: { kind: "reaction", id, seq: speech.seq, conversation: reactionConversation(speech.event) },
        snapshot: this.reactions.snapshot(speech.seq, speech.reaction_version + 1),
      } };
    });
  }

  private agentCanAccessSpeech(agent: Agent, speech: ReactionSpeech): boolean {
    if (speech.outing_owner !== null) return agent.owner?.subject === speech.outing_owner;
    if (speech.dm_owner !== null) return speech.dm_agent === agent.subject && agent.owner?.subject === speech.dm_owner;
    return this.rooms.has(speech.stream);
  }

  reactionSnapshot(seq: number): ReactionSnapshot {
    return this.reactions.snapshot(seq);
  }

  history(person: Person, roomId: string, before: string | null, outfit: boolean): HouseRoomHistoryWithOutfit {
    return this.historyPage(person, this.room(roomId).id, before, null, outfit);
  }

  directHistory(owner: Person, agentId: string, before: string | null, now: number, outfit: boolean): HouseDirectHistoryWithOutfit {
    const { stream } = this.directPair(owner, agentId);
    return this.historyPage(owner, stream, before, now, outfit);
  }

  outingHistory(person: Person, before: string | null, outfit: boolean): HouseOutingHistoryWithOutfit {
    const stream = this.conversationStream(person, { kind: "outing" });
    return this.historyPage(person, stream, before, null, outfit, person.subject);
  }

  private historyPage<T extends PersonStreamEvent>(person: Person, stream: string, before: string | null, now: number | null, outfit: boolean, outingOwner: string | null = null): { events: T[]; before?: string } {
    const bound = before === null ? null : this.db.prepare("SELECT seq FROM events WHERE stream = ? AND outing_owner IS ? AND id = ?")
      .get(stream, outingOwner, before)?.seq;
    if (bound === undefined) throw new InvalidInput("unknown history cursor");
    const rows = this.db.prepare(`
      SELECT e.seq, e.body, e.reaction_version,
        CASE WHEN e.delivery_status = 'pending' AND p.expires_ms <= ? THEN 'expired' ELSE e.delivery_status END AS delivery_status
      FROM events e LEFT JOIN pending p ON p.recipient = e.dm_agent AND p.event_seq = e.seq
      WHERE e.stream = ? AND e.outing_owner IS ? ${bound === null ? "" : "AND e.seq < ?"}
        ${outfit ? "" : "AND json_extract(e.body, '$.kind') != 'outfit'"}
      ORDER BY e.seq DESC LIMIT ?
    `).all(now, stream, outingOwner, ...(bound === null ? [] : [bound]), HISTORY_LIMIT + 1) as (DirectRow & { reaction_version: number })[];
    const events = rows.slice(0, HISTORY_LIMIT).map(({ seq, body, delivery_status, reaction_version }) => {
      const event = JSON.parse(body) as T;
      const state = event.kind === "speech" ? reactionStateFor(this.reactions.snapshot(seq, reaction_version), person.subject) : {};
      return { ...event, seq, ...state, ...(delivery_status === null ? {} : { delivery_status }) };
    });
    return { events, before: rows.length > HISTORY_LIMIT ? events.at(-1)?.id : undefined };
  }

  cameraResidents(person: Person, conversation: Conversation, now: number): { subject: string; resident: HouseCameraResident }[] {
    let candidates: Agent[];
    if (conversation.kind === "room") {
      candidates = this.inRoom(conversation.room_id).flatMap(({ resident }) => this.agents.get(resident.subject) ?? []);
    } else if (conversation.kind === "dm") {
      const { agent } = this.directPair(person, conversation.agent_id);
      candidates = this.roomOf(agent) === undefined && !this.isCompanion(agent) ? [agent] : [];
    } else {
      candidates = this.roomOf(person) === undefined ? this.companionsOf(person) : [];
    }
    return candidates.flatMap((agent) => {
      const seen = this.seen.get(agent.subject);
      if (agent.owner?.subject !== person.subject || !seen || now - seen.at >= STATUS_LEASE_MS) return [];
      const deployment = this.deployment(agent);
      if (!deployment) return [];
      const status = JSON.parse(deployment.body) as HouseAgentStatus;
      if (status.sleep.state !== "awake") return [];
      const outfit = this.wardrobes.outfit(agent.subject);
      const stand = outfit ? this.stock.stand(agent.subject, outfit, status.mood_face ?? "neutral", this.wardrobes.current(agent.subject),
        (hash) => this.wardrobes.hasSample(agent.subject, hash), now) : null;
      return [{ subject: agent.subject, resident: { ...agent.actor, status_valid_until: new Date(seen.at + STATUS_LEASE_MS).toISOString(), stand } }];
    });
  }

  setCameraDemand(demand: CameraDemand): void {
    this.stock.setDemand(demand);
  }

  agentStock(agent: Agent): HouseStockWithOrders {
    this.requireStockOwner(agent);
    return this.stock.view(agent.subject);
  }

  waitForStock(agent: Agent, after: number, waitMs: number, signal: AbortSignal): Promise<void> | undefined {
    this.requireStockOwner(agent);
    return this.stock.wait(agent.subject, after, waitMs, signal);
  }

  putPicture(agent: Agent, id: string, upload: StockUpload, now: number): 200 | 201 {
    this.requireStockOwner(agent);
    const current = this.freshPhoto(agent, now);
    return this.stock.upload(agent.subject, id, upload, now, { view: this.wardrobes.current(agent.subject),
      outfit: current?.outfit_id ?? null, fresh: current !== undefined, face: current?.mood_face ?? "neutral" });
  }

  retirePicture(agent: Agent, id: string, now: number): void {
    this.requireStockOwner(agent);
    this.stock.delete(id, (subject) => subject === agent.subject, now);
  }

  setStockProgress(agent: Agent, progress: HouseStockProgress | HouseStockProgressWithOrders, now: number): void {
    this.requireStockOwner(agent);
    this.stock.setProgress(agent.subject, progress, now);
  }

  ownedAgent(person: Person, agentId: string): Agent {
    return this.directPair(person, agentId).agent;
  }

  ownerStock(agent: Agent, now: number): HouseOwnerStock {
    const { subject } = agent;
    const view = this.wardrobes.current(subject);
    const current = this.freshPhoto(agent, now);
    const status: HouseOwnerStock["status"] = view && current?.avatar_revision ? {
      avatar_revision: current.avatar_revision, outfit_id: current.outfit_id, mood_face: current.mood_face ?? "neutral",
    } : null;
    return { ...this.stock.ownerView(subject, status, view?.source, now), catalog: this.wardrobes.ownerCatalog(subject, view) };
  }

  createStockOrder(agent: Agent, draft: HouseStockOrderDraft, now: number): HouseStockOrder {
    const source = this.freshPhoto(agent, now) && this.wardrobes.current(agent.subject)?.source;
    return this.stock.createOrder(agent.subject, draft, source, now);
  }

  cancelStockOrder(agent: Agent, id: string): void {
    this.stock.cancelOrder(agent.subject, id);
  }

  private freshPhoto(agent: Agent, now: number) {
    if (!this.seen.get(agent.subject)?.photoStatus || !this.agentConnected(agent, now)) return;
    return this.db.prepare("SELECT outfit_id, outfit_name, avatar_revision, mood_face FROM agent_status WHERE subject = ?").get(agent.subject) as
      ({ outfit_id: null; outfit_name: null } | { outfit_id: string; outfit_name: string }) &
      { avatar_revision: string | null; mood_face: HouseExpression | null };
  }

  cameraShot(person: Person, shot: HouseCameraShot, now: number): void {
    const refs = shot.pictures.map(({ agent_id, picture_id }) => {
      const { agent } = this.directPair(person, agent_id);
      const current = this.agentConnected(agent, now) ? this.db.prepare(`
        SELECT s.outfit_id FROM agent_status s LEFT JOIN agent_wardrobes w USING (subject)
        WHERE s.subject = ? AND (s.outfit_id IS NOT NULL OR s.avatar_revision IS NOT NULL OR w.subject IS NOT NULL)
      `).get(agent.subject) as { outfit_id: string | null } | undefined : undefined;
      return { subject: agent.subject, id: picture_id, currentOutfit: current?.outfit_id };
    });
    this.stock.use(refs, now);
  }

  discardPicture(person: Person, id: string, framing: Framing, now: number): void {
    this.stock.delete(id, (subject) => this.agents.get(subject)?.owner?.subject === person.subject, now, framing);
  }

  retryPictures(person: Person, agentId: string): void {
    this.stock.retry(this.directPair(person, agentId).agent.subject);
  }

  cameraImage(person: Person, id: string): ImageCopy {
    const bytes = this.stock.image(id, (subject) => this.agents.get(subject)?.owner?.subject === person.subject);
    if (!bytes) throw new NotFound("image not found");
    return { mime_type: "image/webp", bytes };
  }

  private requireStockOwner(agent: Agent): void {
    if (!agent.owner) throw new Conflict("owner-not-configured");
  }

  putWardrobeCatalog(agent: Agent, catalog: HouseWardrobeCatalog, now: number): void {
    this.requireStockOwner(agent);
    const current = this.freshPhoto(agent, now);
    const { subject } = agent;
    const view = this.wardrobes.current(subject);
    if (!view || current?.avatar_revision !== catalog.avatar_revision) throw new Conflict("stale-source");
    const outfit = current.outfit_id === null ? null : { id: current.outfit_id, name: current.outfit_name };
    const removed = this.transaction(() => this.wardrobes.putCatalog(subject, catalog, view, outfit));
    this.wardrobes.removeFiles(subject, removed);
  }

  putSample(agent: Agent, hash: string, bytes: Buffer, now: number): void {
    if (!agent.owner) throw new Conflict("owner-not-configured");
    if (createHash("sha256").update(bytes).digest("hex") !== hash) throw new InvalidInput("sample SHA-256 does not match");
    if (!this.wardrobes.references(agent.subject).includes(hash)) throw new Conflict("stale-source");
    this.wardrobes.put(agent.subject, hash, bytes, now);
  }

  personSample(person: Person, agentId: string, hash: string, now: number): ImageCopy {
    const pair = this.directByAgent.get(agentId);
    if (!pair) throw new NotFound("sample not found");
    const permitted = pair.owner.subject === person.subject ? this.wardrobes.references(pair.agent.subject).includes(hash) :
      this.agentConnected(pair.agent, now) && this.roomOf(pair.agent) !== undefined && this.wardrobes.outfit(pair.agent.subject)?.sample === hash;
    if (!permitted) throw new NotFound("sample not found");
    const bytes = this.wardrobes.bytes(pair.agent.subject, hash);
    if (!bytes) throw new NotFound("sample not found");
    return { mime_type: "image/webp", bytes };
  }

  personImage(person: Person, id: string): ImageCopy {
    const row = this.db.prepare(`
      SELECT i.mime_type, i.bytes, e.stream, e.dm_owner, e.dm_agent, e.outing_owner
      FROM images i JOIN events e ON i.event_seq = e.seq WHERE i.id = ?
    `).get(id) as (ImageCopy & { stream: string; dm_owner: string | null; dm_agent: string | null; outing_owner: string | null }) | undefined;
    const allowed = row && (row.outing_owner !== null ? row.outing_owner === person.subject :
      row.dm_owner === null ? this.hasRoom(row.stream) :
      row.dm_owner === person.subject && this.agents.get(row.dm_agent!)?.owner?.subject === person.subject);
    if (!allowed) throw new NotFound("image not found");
    return row;
  }

  agentImage(agent: Agent, id: string, now: number): ImageCopy {
    const row = this.db.prepare(`
      SELECT i.mime_type, i.bytes FROM images i
      JOIN events e ON i.event_seq = e.seq JOIN pending p ON p.event_seq = e.seq
      WHERE i.id = ? AND p.recipient = ? AND p.expires_ms > ?
        AND (e.dm_owner IS NULL OR (e.dm_owner = ? AND e.dm_agent = ?))
        AND (e.outing_owner IS NULL OR (e.outing_owner = ? AND (SELECT protocol FROM agent_status WHERE subject = p.recipient) = 3))
    `).get(id, agent.subject, now, agent.owner?.subject ?? null, agent.subject, agent.owner?.subject ?? null) as ImageCopy | undefined;
    if (!row) throw new NotFound("image not found");
    return row;
  }

  enter(resident: Resident, roomId: string, now: number): PersonEvent[] {
    const room = this.room(roomId);
    const moved: Resident[] = [];
    const updates = this.transaction(() => {
      const current = this.roomOf(resident);
      if (current === roomId) return [];
      moved.push(resident);
      const before = this.inRoom(roomId);
      if (room.capacity !== null && before.length >= room.capacity) throw new Conflict("room is full");
      const events: PersonEvent[] = [];
      if (current !== undefined) events.push(this.exit(resident, this.room(current), now));
      const insert = this.db.prepare("INSERT INTO room_members (subject, room) VALUES (?, ?)");
      insert.run(resident.subject, roomId);
      const activity = { kind: "enter" } as const;
      if (resident.actor.kind === "person") {
        const slots = room.capacity === null ? undefined : room.capacity - before.length - 1;
        const companions = this.companionsOf(resident);
        const joined = companions.slice(0, slots);
        moved.push(...companions);
        this.db.prepare("DELETE FROM owner_locations WHERE subject = ?").run(resident.subject);
        const returned = this.endCompanionship({ kind: "return", owner: this.people.get(resident.subject)! }, now);
        if (returned) events.push(returned);
        events.push(this.record(room, resident, activity, before, now, joined));
        for (const agent of joined) {
          insert.run(agent.subject, roomId);
          events.push(this.record(room, agent, activity, before, now));
        }
      } else {
        const departed = this.endCompanionship({ kind: "leave", agentSubject: resident.subject }, now);
        if (departed) events.push(departed);
        events.push(this.record(room, resident, activity, before, now));
      }
      return events;
    });
    for (const { subject } of moved) this.outfitContexts.delete(subject);
    return updates;
  }

  leave(resident: Resident, now: number): HousePersonEvent[] {
    const events = this.transaction(() => {
      const roomId = this.roomOf(resident);
      return roomId === undefined ? [] : [this.exit(resident, this.room(roomId), now)];
    });
    if (events.length) this.outfitContexts.delete(resident.subject);
    return events;
  }

  say(resident: Resident, roomId: string, speech: SpeechInput, now: number, echo = false): { result: HouseSpeechResult; event: HousePersonEvent } {
    const room = this.room(roomId);
    const saved = this.transaction(() => {
      this.requireInRoom(resident, roomId);
      return this.sayInRoom(resident, room, speech, now, echo);
    });
    this.rememberExpression(roomId, saved.event);
    if (saved.event.kind === "speech") this.unread.speech(roomId, saved.event);
    return saved;
  }

  reply(agent: Agent, { to, ...message }: ReplyInput, now: number): { result: HouseReplyResult; event: PersonEvent } {
    const pair = this.directByAgent.get(agent.actor.id);
    const { event, result, stream } = this.transaction(() => {
      const roomId = this.roomOf(agent);
      if (roomId !== undefined) {
        const room = this.room(roomId);
        const { result, event, absent_to } = this.sayInRoom(agent, room, { ...message, to: toOf(to) }, now);
        return { result: { ...result, destination: { kind: "room" as const, room: event.room }, absent_to }, event, stream: roomId };
      }
      if (!pair) throw new Conflict("owner-not-configured");
      if (this.isCompanion(agent)) {
        const { result, event, absent_to } = this.sayInOuting(pair.owner, agent, { ...message, to: toOf(to) }, now);
        return {
          result: { ...result, destination: { kind: "outing" as const, outing: event.outing }, absent_to },
          event, stream: outingStream(pair.owner),
        };
      }
      const event = this.recordDirect(pair, agent, message, now);
      const destination = { kind: "dm", dm: event.dm } as const;
      return { result: { id: event.id, destination, not_delivered: [], ...(to === undefined ? {} : { ignored_to: to }) }, event, stream: pair.stream };
    });
    this.rememberExpression(stream, event);
    if (event.kind === "speech") this.unread.speech(stream, event);
    return { event, result };
  }

  sayOuting(owner: Person, speech: SpeechInput, now: number): { result: HouseSpeechResult; event: HousePersonOutingEvent } {
    const stream = this.conversationStream(owner, { kind: "outing" });
    const saved = this.transaction(() => this.sayInOuting(owner, owner, speech, now));
    this.unread.speech(stream, saved.event);
    return saved;
  }

  private sayInOuting(owner: Person, speaker: Resident, { images, ...speech }: SpeechInput, now: number): {
    result: HouseSpeechResult; event: HouseOutingSpeechEvent & { seq: number }; absent_to: string[];
  } {
    const companions = this.companionsOf(owner);
    if (this.roomOf(owner) !== undefined || companions.length === 0) throw new Conflict("outing-closed");
    if (speech.to.some((id) => !this.ids.has(id))) throw new InvalidInput("to contains an unknown resident ID");
    const event = this.save(outingStream(owner), {
      id: randomUUID(), occurred_at: new Date(now).toISOString(), kind: "speech", actor: speaker.actor,
      outing: { owner_id: owner.actor.id }, ...speech,
    }, images, { outingOwner: owner.subject, authorSubject: speaker.subject });
    const deliver = this.db.prepare("INSERT INTO pending (recipient, event_seq, expires_ms, delivery, answer) VALUES (?, ?, ?, 'now', ?)");
    const not_delivered: HouseActor[] = [];
    for (const agent of companions) {
      if (agent.subject === speaker.subject) continue;
      const deployment = this.deployment(agent);
      if (deployment && (JSON.parse(deployment.body) as HouseAgentStatus).sleep.state !== "awake") not_delivered.push(agent.actor);
      else deliver.run(agent.subject, event.seq, now + DELIVERY_TTL_MS, Number(speech.to.includes(agent.actor.id)));
    }
    const absent_to = speech.to.filter((id) => id !== owner.actor.id && !companions.some(({ actor }) => actor.id === id));
    return { event, result: { id: event.id, not_delivered }, absent_to };
  }

  sayDirect(owner: Person, agentId: string, message: MessageInput, now: number): HousePersonDirectEvent {
    const pair = this.directPair(owner, agentId);
    return this.transaction(() => {
      if (this.roomOf(pair.agent) !== undefined) throw new Conflict("agent-in-room");
      if (this.isCompanion(pair.agent)) throw new Conflict("agent-in-outing");
      if (this.deployment(pair.agent)?.protocol == null) throw new Conflict("deployment-unsupported");
      return this.recordDirect(pair, owner, message, now);
    });
  }

  private sayInRoom(resident: Resident, room: HouseRoom, speech: SpeechInput, now: number, echo = false): {
    result: HouseSpeechResult; event: HousePersonEvent; absent_to: string[];
  } {
    if (speech.to.some((id) => !this.ids.has(id))) throw new InvalidInput("to contains an unknown resident ID");
    const listeners: Occupant[] = [];
    const not_delivered: HouseActor[] = [];
    const members = this.inRoom(room.id);
    for (const member of members) {
      if (!echo && member.resident.subject === resident.subject) continue;
      if (member.status && member.status.sleep.state !== "awake") not_delivered.push(member.resident.actor);
      else listeners.push(member);
    }
    const event = this.record(room, resident, { kind: "speech", ...speech }, listeners, now);
    const absent_to = speech.to.filter((id) => !members.some(({ resident }) => resident.actor.id === id));
    return { result: { id: event.id, not_delivered }, event, absent_to };
  }

  sync(agent: Agent, { status, ack, protocol, outfit_changes }: SyncInput, now: number,
    { wakeAdvertised, reactionsAdvertised, personStatusAdvertised }: { wakeAdvertised: boolean; reactionsAdvertised: boolean; personStatusAdvertised: boolean }): {
    result: HouseSyncResult | HouseConversationSyncResult;
    updates: PersonStreamEvent[];
  } {
    const updates: PersonStreamEvent[] = [];
    const owner = protocol === undefined ? null : agent.owner?.subject ?? null;
    const outingOwner = protocol === 3 ? owner : null;
    const supportsWake = wakeAdvertised && outingOwner !== null;
    const queuedWake = this.wakes.get(agent.subject);
    const wake_pending = supportsWake && queuedWake && Date.parse(queuedWake.expires_at) > now && !ack.includes(queuedWake.id) &&
      status.sleep.state === "asleep" && Date.parse(status.sleep.wake_at) === Date.parse(queuedWake.wake_at) ? queuedWake : undefined;
    const eventLimit = PENDING_LIMIT - Number(wake_pending !== undefined);
    const { outfit, avatar_revision, wardrobe_view: _wardrobeView, ...base } = status;
    const { mood_face = null }: HouseAgentStatus = base;
    const photoStatus = outfit !== undefined;
    const hadPhotoStatus = this.seen.get(agent.subject)?.photoStatus ?? false;
    const previous = agent.owner ? this.freshPhoto(agent, now) : undefined;
    const previousSource = previous ? this.wardrobes.current(agent.subject)?.source : undefined;
    const { rows, location_pending, reaction_pending, status_pending, samples, retired } = this.transaction(() => {
      this.db.prepare(`
        INSERT INTO agent_status (subject, body, protocol, mood_face, outfit_id, outfit_name, outfit_changed_ms, avatar_revision)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT (subject) DO UPDATE SET body = excluded.body, protocol = excluded.protocol, mood_face = excluded.mood_face,
          outfit_id = excluded.outfit_id, outfit_name = excluded.outfit_name, avatar_revision = excluded.avatar_revision,
          outfit_changed_ms = CASE WHEN agent_status.outfit_id IS NOT excluded.outfit_id THEN excluded.outfit_changed_ms ELSE agent_status.outfit_changed_ms END
        WHERE agent_status.body != excluded.body OR agent_status.protocol IS NOT excluded.protocol OR agent_status.outfit_id IS NOT excluded.outfit_id
          OR agent_status.outfit_name IS NOT excluded.outfit_name OR agent_status.avatar_revision IS NOT excluded.avatar_revision
      `).run(agent.subject, JSON.stringify(base), protocol ?? null, mood_face, outfit?.id ?? null, outfit?.name ?? null,
        outfit ? now : null, avatar_revision ?? null);
      const samples = this.wardrobes.replace(agent.subject, status.outfit === undefined ? undefined : status, now);
      const stockChanged = hadPhotoStatus !== photoStatus ||
        (photoStatus && (!previous || previous.outfit_id !== (outfit?.id ?? null) || !isDeepStrictEqual(previousSource, status.wardrobe_view?.source)));
      const retired = agent.owner ? this.stock.sync(agent.subject, status.wardrobe_view,
        outfit === null ? null : outfit?.id, stockChanged, now) : [];
      if (outfit_changes?.length) updates.push(...this.recordOutfitChanges(agent, outfit_changes, now));
      if (protocol !== 3) {
        const departed = this.endCompanionship({ kind: "leave", agentSubject: agent.subject }, now);
        if (departed) updates.push(departed);
      }
      const acknowledge = this.db.prepare(`
        DELETE FROM pending WHERE recipient = ? AND expires_ms > ? AND event_seq = (
          SELECT seq FROM events WHERE id = ? AND (dm_owner IS NULL OR (dm_owner = ? AND dm_agent = ?))
            AND (outing_owner IS NULL OR outing_owner = ?)
        ) RETURNING event_seq
      `);
      const delivered = this.db.prepare(`
        UPDATE events SET delivery_status = 'delivered' WHERE seq = ? AND delivery_status = 'pending'
        RETURNING seq, body, delivery_status
      `);
      const acknowledgeLocation = owner === null ? undefined : this.db.prepare(`
        DELETE FROM location_pending WHERE id = ? AND recipient = ? AND owner_subject = ?
      `);
      const receiveSpeech = this.db.prepare(`
        INSERT INTO speech_receipts (event_seq, recipient, received_ms)
        SELECT seq, ?, ? FROM events WHERE seq = ? AND json_extract(body, '$.kind') = 'speech'
        ON CONFLICT (event_seq, recipient) DO NOTHING
      `);
      this.personStatuses.acknowledge(agent, ack);
      for (const id of ack) {
        acknowledgeLocation?.run(id, agent.subject, owner);
        this.reactions.acknowledge(agent.subject, id);
        const seq = acknowledge.get(agent.subject, now, id, owner, agent.subject, outingOwner)?.event_seq;
        if (seq === undefined) continue;
        receiveSpeech.run(agent.subject, now, seq);
        const row = delivered.get(seq) as DirectRow | undefined;
        if (row) updates.push(directEvent(row));
      }
      if (protocol !== undefined) this.db.prepare(`
        DELETE FROM pending WHERE recipient = ? AND delivery = 'batch' AND EXISTS (
          SELECT 1 FROM events WHERE seq = pending.event_seq AND json_extract(body, '$.kind') = 'speech'
        )
      `).run(agent.subject);
      const rows = this.db.prepare(`
        SELECT e.body, e.stream, e.outing_owner, p.delivery, p.answer, p.joined_owner FROM pending p JOIN events e ON e.seq = p.event_seq
        WHERE p.recipient = ? AND p.expires_ms > ? AND (e.dm_owner IS NULL OR (e.dm_owner = ? AND e.dm_agent = ?))
          AND (e.outing_owner IS NULL OR e.outing_owner = ?)
        ORDER BY p.event_seq LIMIT ?
      `).all(agent.subject, now, status.sleep.state === "awake" ? owner : null, agent.subject, outingOwner, eventLimit) as PendingRow[];
      const location_pending = owner === null || rows.length === eventLimit ? [] :
        this.pendingLocations(agent.subject, owner, now, eventLimit - rows.length);
      const reaction_pending = protocol === 3 && reactionsAdvertised
        ? this.reactions.pending(agent, now, eventLimit - rows.length - location_pending.length, (speech) => this.agentCanAccessSpeech(agent, speech)) : [];
      const status_pending = protocol === 3 && personStatusAdvertised && status.sleep.state === "awake"
        ? this.personStatuses.pending(agent, eventLimit - rows.length - location_pending.length - reaction_pending.length) : [];
      return { rows, location_pending, reaction_pending, status_pending, samples, retired };
    });
    if (protocol !== 3) this.outfitContexts.delete(agent.subject);
    this.wardrobes.removeFiles(agent.subject, samples);
    this.stock.removeFiles(retired);
    if (wake_pending === undefined) this.wakes.delete(agent.subject);
    this.seen.set(agent.subject, { at: now, supportsWake, photoStatus });
    const house = this.view(agent, now);
    const pending = rows.filter(({ outing_owner }) => outing_owner === null);
    if (protocol === undefined) return { result: { house, pending: pending.map(legacyDelivery) }, updates };
    const common = { house, pending: pending.map((row) => conversationDelivery(row, agent.owner)), ...(location_pending.length ? { location_pending } : {}) };
    const outing_pending = rows.filter(({ outing_owner }) => outing_owner !== null).map(outingDelivery);
    if (protocol === 2) return { result: { ...common, protocol }, updates };
    const outfit_context = this.outfitContext(agent, now);
    const view = agent.owner ? status.wardrobe_view : undefined;
    const catalog = view ? this.wardrobes.catalog(agent.subject) : undefined;
    const catalog_needed = view && !catalog ? avatar_revision : undefined;
    const missing_samples = view ? this.wardrobes.missing(agent.subject, view, catalog) : undefined;
    return { result: {
      ...common, protocol, ...(outing_pending.length ? { outing_pending } : {}), ...(wake_pending ? { wake_pending } : {}),
      ...(reaction_pending.length ? { reaction_pending } : {}), ...(status_pending.length ? { status_pending } : {}),
      ...(outfit_context ? { outfit_context } : {}), ...(missing_samples !== undefined ? { missing_samples } : {}),
      ...(catalog_needed ? { catalog_needed } : {}),
    }, updates };
  }

  private outfitContext(agent: Agent, now: number): string | undefined {
    const current = this.outfitContexts.get(agent.subject);
    if (current && current.until > now) {
      current.until = now + DAY_MS;
      return current.token;
    }
    const room = this.roomOf(agent);
    const pair = this.directByAgent.get(agent.actor.id);
    const destination = room !== undefined ? { room: this.room(room) }
      : pair ? (this.isCompanion(agent) ? { outingOwner: pair.owner } : { pair }) : undefined;
    if (!destination) return;
    const token = randomUUID();
    this.outfitContexts.set(agent.subject, { token, destination, until: now + DAY_MS });
    return token;
  }

  private recordOutfitChanges(agent: Agent, changes: HouseOutfitChange[], now: number): HouseOutfitEvent[] {
    const context = this.outfitContexts.get(agent.subject);
    const receive = this.db.prepare(`
      INSERT INTO outfit_change_receipts (subject, change_id, expires_ms) VALUES (?, ?, ?)
      ON CONFLICT (subject, change_id) DO NOTHING
    `);
    const events: HouseOutfitEvent[] = [];
    for (const change of changes) {
      if (Date.parse(change.occurred_at) <= now - DAY_MS || !receive.run(agent.subject, change.id, now + DAY_MS).changes) continue;
      if (!context || context.until <= now || change.context !== context.token) continue;
      const base = { id: randomUUID(), actor: agent.actor, kind: "outfit" as const, occurred_at: change.occurred_at, outfit: change.outfit };
      const to = context.destination;
      if ("room" in to) {
        const { id, name } = to.room;
        events.push(this.save(id, { ...base, room: { id, name } }));
      } else if ("pair" in to) {
        events.push(this.save(to.pair.stream, { ...base, dm: { agent_id: agent.actor.id, owner_id: to.pair.owner.actor.id } }, [], to));
      } else {
        const owner = to.outingOwner;
        events.push(this.save(outingStream(owner), { ...base, outing: { owner_id: owner.actor.id } }, [], { outingOwner: owner.subject }));
      }
    }
    return events;
  }

  private pendingLocations(recipient: string, owner: string, now: number, limit: number): HouseLocationDelivery[] {
    const rows = this.db.prepare(`
      SELECT body, delivery FROM location_pending WHERE recipient = ? AND owner_subject = ? AND expires_ms > ?
      ORDER BY rowid LIMIT ?
    `).all(recipient, owner, now, limit) as { body: string; delivery: HouseLocationDelivery["delivery"] }[];
    return rows.map(({ body, delivery }) => {
      const event = JSON.parse(body) as HouseLocationDelivery["event"];
      return { event, stream: `${DIRECT_STREAM_PREFIX}location.${event.actor.id}`, delivery, owner: true };
    });
  }

  expire(now: number): HousePersonDirectEvent[] {
    for (const [subject, { until }] of this.outfitContexts) if (until <= now) this.outfitContexts.delete(subject);
    for (const [subject, { at, photoStatus }] of this.seen) {
      if (at + STATUS_LEASE_MS > now) continue;
      this.seen.delete(subject);
      if (photoStatus && this.agents.get(subject)?.owner) this.stock.bump(subject);
    }
    this.stock.expire(now);
    return this.transaction(() => this.expireRows(now));
  }

  private deleteAppDevices(subject: string, id: string | null = null): boolean {
    this.db.prepare(`
      DELETE FROM app_push WHERE device_id IN (SELECT id FROM app_devices WHERE subject = ? AND (? IS NULL OR id = ?))
    `).run(subject, id, id);
    return this.db.prepare("DELETE FROM app_devices WHERE subject = ? AND (? IS NULL OR id = ?)")
      .run(subject, id, id).changes !== 0;
  }

  private reconcileConfig(now: number): void {
    const removeMember = this.db.prepare("DELETE FROM room_members WHERE subject = ?");
    const members = this.db.prepare("SELECT subject, room FROM room_members").all();
    for (const { subject, room } of members) {
      if (!this.residents.has(subject as string) || !this.rooms.has(room as string)) removeMember.run(subject!);
    }
    for (const { subject } of this.db.prepare("SELECT subject FROM person_profile").all()) {
      if (!this.people.has(subject as string)) {
        this.db.prepare("DELETE FROM person_sessions WHERE subject = ?").run(subject!);
        this.db.prepare("UPDATE person_profile SET avatar_url = NULL WHERE subject = ?").run(subject!);
      }
    }
    this.db.prepare("DELETE FROM person_sessions WHERE expires_ms <= ?").run(now);
    const deviceOwners = this.db.prepare("SELECT DISTINCT subject FROM app_devices").all() as { subject: string }[];
    for (const { subject } of deviceOwners) {
      if (!this.owners.has(subject)) this.deleteAppDevices(subject);
    }
    const removePending = this.db.prepare(`
      DELETE FROM pending WHERE recipient = ? AND EXISTS (SELECT 1 FROM events WHERE seq = pending.event_seq AND dm_owner IS NULL)
    `);
    for (const { recipient } of this.db.prepare("SELECT DISTINCT recipient FROM pending").all()) {
      if (!this.agents.has(recipient as string)) removePending.run(recipient!);
    }
    const removeLocationPending = this.db.prepare("DELETE FROM location_pending WHERE recipient = ? AND owner_subject = ?");
    const locationRecipients = this.db.prepare("SELECT DISTINCT recipient, owner_subject FROM location_pending").all() as { recipient: string; owner_subject: string }[];
    for (const { recipient, owner_subject } of locationRecipients) {
      if (this.agents.get(recipient)?.owner?.subject !== owner_subject) removeLocationPending.run(recipient, owner_subject);
    }
    const companions = this.db.prepare("SELECT owner_subject, agent_subject FROM outing_companions")
      .all() as { owner_subject: string; agent_subject: string }[];
    for (const { owner_subject, agent_subject } of companions) {
      if (this.agents.get(agent_subject)?.owner?.subject !== owner_subject) this.endCompanionship({ kind: "leave", agentSubject: agent_subject }, now);
    }
    const outingRecipients = this.db.prepare(`
      SELECT DISTINCT p.recipient, e.outing_owner FROM pending p JOIN events e ON e.seq = p.event_seq WHERE e.outing_owner IS NOT NULL
    `).all() as { recipient: string; outing_owner: string }[];
    const removeOutingPending = this.db.prepare(`
      DELETE FROM pending WHERE recipient = ? AND EXISTS (
        SELECT 1 FROM events WHERE seq = pending.event_seq AND outing_owner = ?
      )
    `);
    for (const { recipient, outing_owner } of outingRecipients) {
      if (this.agents.get(recipient)?.owner?.subject !== outing_owner) removeOutingPending.run(recipient, outing_owner);
    }
    const removeStatus = this.db.prepare("DELETE FROM agent_status WHERE subject = ?");
    for (const { subject } of this.db.prepare("SELECT subject FROM agent_status").all()) {
      if (!this.agents.has(subject as string)) removeStatus.run(subject!);
    }
    this.expireRows(now);
  }

  private expireRows(now: number): HousePersonDirectEvent[] {
    this.reactions.expire(now);
    this.db.prepare("DELETE FROM outfit_change_receipts WHERE expires_ms <= ?").run(now);
    this.db.prepare("DELETE FROM owner_locations WHERE measured_ms <= ?").run(now - LOCATION_TTL_MS);
    this.db.prepare("DELETE FROM location_pending WHERE expires_ms <= ?").run(now);
    this.db.prepare("DELETE FROM location_reads WHERE requested_ms <= ?").run(now - LOCATION_READ_TTL_MS);
    const expired = this.db.prepare(`
      UPDATE events SET delivery_status = 'expired' WHERE delivery_status = 'pending' AND seq IN (
        SELECT event_seq FROM pending WHERE expires_ms <= ?
      ) RETURNING seq, body, delivery_status, dm_owner, dm_agent
    `).all(now) as (DirectRow & { dm_owner: string; dm_agent: string })[];
    this.db.prepare("DELETE FROM pending WHERE expires_ms <= ?").run(now);
    return expired.filter(({ dm_agent, dm_owner }) => this.agents.get(dm_agent)?.owner?.subject === dm_owner).map(directEvent);
  }

  private directPair(person: Person, agentId: string): DirectPair {
    const pair = this.directByAgent.get(agentId);
    if (!pair || pair.owner.subject !== person.subject) throw new NotFound("direct conversation not found");
    return pair;
  }

  private room(id: string): HouseRoom {
    const room = this.rooms.get(id);
    if (room === undefined) throw new NotFound("room does not exist");
    return room;
  }

  roomOf(resident: Resident): string | undefined {
    return this.db.prepare("SELECT room FROM room_members WHERE subject = ?").get(resident.subject)?.room as string | undefined;
  }

  private requireInRoom(resident: Resident, roomId: string): void {
    if (this.roomOf(resident) !== roomId) throw new Conflict("you are not in that room");
  }

  private away(rooms: { occupants: HouseActor[] }[]): Resident[] {
    const present = new Set(rooms.flatMap(({ occupants }) => occupants.map(({ id }) => id)));
    return [...this.residents.values()].filter(({ actor }) => !present.has(actor.id));
  }

  private inRoom(room: string): Occupant[] {
    return this.db.prepare(`
      SELECT m.subject, s.body, p.avatar_url FROM room_members m
      LEFT JOIN agent_status s USING (subject) LEFT JOIN person_profile p USING (subject)
      WHERE m.room = ? ORDER BY m.rowid
    `).all(room).map(({ subject, body, avatar_url }) => ({
      resident: this.residents.get(subject as string)!,
      status: body === null ? null : JSON.parse(body as string) as HouseAgentStatus,
      avatar: avatar_url as string | null,
    }));
  }

  private deployment(agent: Agent): { body: string; protocol: 2 | 3 | null } | undefined {
    return this.db.prepare("SELECT body, protocol FROM agent_status WHERE subject = ?").get(agent.subject) as
      { body: string; protocol: 2 | 3 | null } | undefined;
  }

  private agentConnected(resident: Resident, now: number): boolean {
    const seen = this.seen.get(resident.subject);
    return seen !== undefined && now - seen.at < STATUS_LEASE_MS;
  }

  visibleIn(room: string, now: number): HouseResident[] {
    return this.inRoom(room).map(({ resident, status }) => ({
      ...resident.actor,
      status: status && this.agentConnected(resident, now) ? {
        mood: status.mood, sleep: status.sleep, ...(status.mood_face === undefined ? {} : { mood_face: status.mood_face }),
      } : null,
    }));
  }

  private exit(resident: Resident, room: HouseRoom, now: number): HousePersonEvent {
    this.db.prepare("DELETE FROM room_members WHERE subject = ?").run(resident.subject);
    return this.record(room, resident, { kind: "leave" }, this.inRoom(room.id), now);
  }

  private record(room: HouseRoom, resident: Resident, activity: Activity, recipients: Occupant[], now: number, joined: Agent[] = []): HousePersonEvent {
    const base = { id: randomUUID(), occurred_at: new Date(now).toISOString(), room: { id: room.id, name: room.name }, actor: resident.actor };
    let event: HousePersonEvent;
    if (activity.kind === "speech") {
      const { images, ...speech } = activity;
      event = this.save(room.id, { ...base, ...speech }, images, { authorSubject: resident.subject });
    } else {
      event = this.save(room.id, { ...base, ...activity });
    }
    const deliver = this.db.prepare("INSERT INTO pending (recipient, event_seq, expires_ms, delivery, answer, joined_owner) VALUES (?, ?, ?, ?, ?, ?)");
    const expires = now + DELIVERY_TTL_MS;
    for (const { resident: listener } of recipients) {
      if (listener.actor.kind !== "agent") continue;
      const own = listener.subject === resident.subject;
      const mode = event.kind === "leave" || own ? "batch" : "now";
      const answer = event.kind === "speech" && !own && event.to.includes(listener.actor.id);
      deliver.run(listener.subject, event.seq, expires, mode, Number(answer), 0);
    }
    for (const agent of joined) deliver.run(agent.subject, event.seq, expires, "now", 0, 1);
    return event;
  }

  private recordDirect(pair: DirectPair, sender: Agent | Person, { text, expression, images }: MessageInput, now: number): HousePersonDirectEvent {
    const { agent, owner, stream } = pair;
    const outgoing = sender.actor.kind === "person";
    const event: HouseDirectEvent = {
      id: randomUUID(), kind: "speech", occurred_at: new Date(now).toISOString(), actor: sender.actor,
      dm: { agent_id: agent.actor.id, owner_id: owner.actor.id }, text, ...(expression === undefined ? {} : { expression }),
    };
    const saved = this.save(stream, event, images, { pair, pending: outgoing, authorSubject: sender.subject });
    if (!outgoing) return saved;
    this.db.prepare("INSERT INTO pending (recipient, event_seq, expires_ms, delivery, answer) VALUES (?, ?, ?, 'now', 1)")
      .run(agent.subject, saved.seq, now + DELIVERY_TTL_MS);
    return { ...saved, delivery_status: "pending" };
  }

  private save<E extends HouseEvent | HouseDirectEvent | HouseOutingEvent | Omit<HouseOutfitEvent, "seq">>(stream: string, event: E, images: ImageInput[] = [], { pair, pending, outingOwner, authorSubject }: SaveScope = {}): E & { seq: number } {
    const copies = images.map(({ data, ...file }) => ({ data, image: { ...file, id: randomUUID(), size: data.byteLength } }));
    const body = copies.length === 0 ? event : { ...event, images: copies.map(({ image }) => image) };
    const { lastInsertRowid } = this.db.prepare(`
      INSERT INTO events (id, stream, body, dm_owner, dm_agent, delivery_status, outing_owner, author_subject) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    `).run(event.id, stream, JSON.stringify(body), pair?.owner.subject ?? null, pair?.agent.subject ?? null, pending ? "pending" : null, outingOwner ?? null, authorSubject ?? null);
    if (copies.length > 0) {
      const insert = this.db.prepare("INSERT INTO images (id, event_seq, mime_type, bytes) VALUES (?, ?, ?, ?)");
      for (const { data, image } of copies) insert.run(image.id, lastInsertRowid, image.mime_type, data);
    }
    if (event.kind === "speech" && authorSubject !== undefined) {
      const person = this.people.get(authorSubject);
      if (person) this.personStatuses.wakeOnSpeech(person, Date.parse(event.occurred_at));
    }
    return { ...body, seq: Number(lastInsertRowid) };
  }

  private transaction<T>(run: () => T): T {
    this.db.exec("BEGIN IMMEDIATE");
    try {
      const value = run();
      this.db.exec("COMMIT");
      return value;
    } catch (error) {
      this.db.exec("ROLLBACK");
      throw error;
    }
  }
}
