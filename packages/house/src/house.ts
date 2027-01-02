import { createHash, randomUUID } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { isDeepStrictEqual } from "node:util";

import type {
  Expression, Framing, HouseActor, HouseAgentIdentity, HouseAgentStatus, HouseAppDevicesResponse,
  HouseCameraResident, HouseCameraShot,
  HouseAppearance, HouseConversationDelivery, HouseConversationSyncResult, HouseDelivery,
  HouseConversationRef, HouseDirectAvailability, HouseDirectDeliveryStatus, HouseDirectEvent, HouseDirectHistory, HouseDirectMessageResult, HouseEvent, HouseHistory, HouseImage,
  HouseLocationFix, HouseLocationReadsResponse, HouseLocationSender, HouseLocationSenderConflict,
  HouseLocationSharing, HouseLocationUploadResult, HouseOutfitChange, HouseOutfitDelivery, HouseOutfitEvent, HouseOuting, HouseOutingChat, HouseOutingDelivery, HouseOutingEvent, HouseOutingHistory,
  HouseOutingSpeechEvent, HousePersonFloor, HousePersonIdentity, HousePersonOccupant,
  HouseReactionState, HouseReactionUpdate, HouseReactRequest, HouseReactResult, HouseReplyResult,
  HouseOwnerStock, HouseResident, HouseRoom, HouseRoomDescription, HouseSpeechResult, HouseStock, HouseStockOrder, HouseStreamEvents,
  HouseStockOrderDraft, HouseStockProgress, HouseUnread, HouseView,
  HousePauseAccepted, HouseSleepAccepted, HouseWakeAccepted, WardrobeCatalog,
} from "@penelope/contract";
import { HOUSE_APPEARANCE_TEXT_MAX, HOUSE_DELIVERIES_MAX, HOUSE_ERRORS, houseConversationOf } from "@penelope/contract";

import { APPROVAL_SCHEMA, Approvals, type ApprovalNotice } from "./approvals.ts";
import { DIRECT_STREAM_PREFIX, outingStream, type Agent, type HouseConfig, type Person, type Resident } from "./config.ts";
import { InvalidInput, toOf, type ImageInput, type LocationInput, type MessageInput, type ReplyInput, type SpeechInput,
  type StockUpload, type SyncInput } from "./input.ts";
import { syncDeliveries, type DeliveryQueue, type DeliveryUpdate } from "./deliveries.ts";
import { DEVICE_SCHEMA, PUSH_SCHEMA, SESSION_SCHEMA, Devices, type DeviceCredential, type PersonCredential } from "./devices.ts";
import { MOVE_SCHEMA, Moves } from "./moves.ts";
import { COMPANION_SCHEMA, LOCATION_DELIVERY_SCHEMA, LOCATION_SCHEMA, OUTING_SCHEMA, Outings } from "./outings.ts";
import { PERSON_STATUS_SCHEMA, PersonStatuses, type PersonStatusChange } from "./person-status.ts";
import { REACTION_SCHEMA, Reactions, reactionStateFor, speechAuthor, type ReactionSnapshot } from "./reactions.ts";
import { isResident, Residence, RESIDENCE_SCHEMA } from "./residence.ts";
import { ORDER_SCHEMA, STOCK_SCHEMA, Stock, type CameraDemand } from "./stock.ts";
import { READ_SCHEMA, Unread } from "./unread.ts";
import { CATALOG_SCHEMA, WARDROBE_SCHEMA, Wardrobes } from "./wardrobes.ts";
import { SleepRequests } from "./sleep-requests.ts";
import { WIDGET_SCHEMA, WIDGET_ACTION_SCHEMA, WIDGET_INPUT_SCHEMA, WIDGET_IMAGE_SCHEMA, Widgets } from "./widgets.ts";

const STATUS_LEASE_MS = 15_000;
const RESTART_LEASE_MS = 15 * 60_000;
// agent_status.protocol records support for DMs and outings, not the sync wire version.
const SYNCED = 3;
const DAY_MS = 24 * 60 * 60_000;
const DELIVERY_TTL_MS = DAY_MS;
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

const OUTFIT_DELIVERY_SCHEMA = `
  CREATE TABLE next_pending (
    recipient TEXT NOT NULL,
    event_seq INTEGER NOT NULL REFERENCES events(seq),
    expires_ms INTEGER NOT NULL,
    delivery TEXT NOT NULL CHECK (delivery IN ('now', 'batch', 'carry')),
    answer INTEGER NOT NULL CHECK (answer IN (0, 1)),
    joined_owner INTEGER NOT NULL DEFAULT 0 CHECK (joined_owner IN (0, 1)),
    PRIMARY KEY (recipient, event_seq)
  );
  INSERT INTO next_pending SELECT recipient, event_seq, expires_ms, delivery, answer, joined_owner FROM pending;
  DROP TABLE pending;
  ALTER TABLE next_pending RENAME TO pending;
  CREATE INDEX pending_by_expiry ON pending (expires_ms);
  PRAGMA user_version = 18;
`;

const HISTORY_LIMIT = 50;
// Where an agent's last face is kept: one place for every room, and the stream of each direct conversation and outing.
const ROOMS = "rooms";
const expressionKey = (place: string, agentId: string) => `${place}\n${agentId}`;

export type { PersonCredential } from "./devices.ts";
type RecordedRoomEvent = HouseEvent & { seq: number };
export type RecordedDirectEvent = HouseDirectEvent & { seq: number; delivery_status?: HouseDirectDeliveryStatus };
type RecordedOutingEvent = HouseOutingEvent & { seq: number };
export type PersonEvent = RecordedRoomEvent | RecordedDirectEvent | RecordedOutingEvent;
export type PersonStreamEvent = PersonEvent | HouseOutfitEvent;
export type ReactionChange = {
  audience: string | null;
  update: Omit<HouseReactionUpdate, keyof HouseReactionState>;
  snapshot: ReactionSnapshot;
};

function appearanceText(value: string | null): string | null {
  if (value === null) return null;
  const chars = [...value];
  return chars.length > HOUSE_APPEARANCE_TEXT_MAX ? chars.slice(0, HOUSE_APPEARANCE_TEXT_MAX - 1).join("") + "…" : value;
}

function appearanceOf({ id, name, kind, status }: HouseResident, house: HouseView): HouseAppearance {
  if (kind === "person") {
    const { sleep, note } = house.person_statuses[id]!;
    return { id, name, kind, status: {
      sleep: sleep === null ? null : sleep.state === "awake" ? { state: "awake" }
        : { state: "asleep", ...(sleep.wake_at ? { wake_at: sleep.wake_at } : {}) },
      note: appearanceText(note?.text ?? null),
    } };
  }
  if (!status) return { id, name, kind, status: null };
  const sleep = status.sleep.state;
  const outfit_name = status.outfit_name ?? null;
  return { id, name, kind, status: sleep === "awake"
    ? { sleep, outfit_name, mood: appearanceText(status.mood), mood_face: status.mood_face ?? "neutral" }
    : { sleep, outfit_name } };
}

/** Takes the outfit names out of a view for an agent, which gets them only in `appearance`. */
function withoutOutfitNames(house: HouseView): HouseView {
  for (const room of house.rooms) {
    for (const { status } of room.occupants) if (status) delete status.outfit_name;
  }
  return house;
}

function agentIdentity({ actor, avatar_url, avatar_urls, personal_url }: Agent): HouseAgentIdentity {
  return { ...actor, avatar_url, avatar_urls, personal_url };
}

function directEvent({ seq, body, delivery_status }: DirectRow): RecordedDirectEvent {
  return { ...(JSON.parse(body) as HouseDirectEvent), seq, ...(delivery_status === null ? {} : { delivery_status }) };
}

export class Conflict extends Error {}
export class RoomAccessDenied extends Error {}
export class NotFound extends Error {}

type Activity = { kind: "enter" | "leave" } | ({ kind: "speech" } & SpeechInput);
type Occupant = { resident: Resident; status: HouseAgentStatus | null; avatar: string | null; outfit_name: string | null };
type LatestExpression = { seq: number; expression: Expression };
type DirectPair = { agent: Agent; owner: Person; stream: string };
type DirectRow = { seq: number; body: string; delivery_status: HouseDirectDeliveryStatus | null };
type PendingRow = { body: string; stream: string; delivery: HouseConversationDelivery["delivery"]; answer: number; joined_owner: number; outing_owner: string | null };
type SaveScope = { authorSubject?: string } & (
  | { pair: DirectPair; pending?: boolean; outingOwner?: never }
  | { pair?: never; pending?: never; outingOwner?: string }
);
type OutfitDestination = { room: HouseRoom } | { pair: DirectPair } | { outingOwner: Person };
type OutfitContext = { token: string; until: number; destination: OutfitDestination };
type CompanionshipEnd = { kind: "leave"; agentSubject: string } | { kind: "return"; owner: Person };
type ImageCopy = { mime_type: HouseImage["mime_type"]; bytes: Uint8Array };

function conversationDelivery({ body, stream, delivery, answer, joined_owner }: PendingRow, person: Person | undefined): HouseConversationDelivery {
  const event = JSON.parse(body) as HouseEvent | HouseDirectEvent;
  const owner = event.actor.kind === "person" && event.actor.id === person?.actor.id;
  return {
    kind: "conversation", event, stream, delivery, owner,
    ...(answer === 1 ? { answer_via: { tool: "dm" in event ? "dm" : "reply" } } : {}),
    ...(owner && joined_owner === 1 ? { joined_owner: true } : {}),
  };
}

function outingDelivery({ body, stream, answer }: PendingRow): HouseOutingDelivery {
  const event = JSON.parse(body) as HouseOutingSpeechEvent;
  return {
    kind: "conversation", event, stream, delivery: "now", owner: event.actor.kind === "person" && event.actor.id === event.outing.owner_id,
    ...(answer === 1 ? { answer_via: { tool: "reply" } } : {}),
  };
}

/** Room, direct and outing conversation events, kept in `pending` for each recipient until it acknowledges them. */
class ConversationDeliveries implements DeliveryQueue<HouseConversationDelivery | HouseOutingDelivery> {
  private readonly db: DatabaseSync;

  constructor(db: DatabaseSync) {
    this.db = db;
  }

  acknowledge(agent: Agent, ids: readonly string[], now: number): RecordedDirectEvent[] {
    const owner = agent.owner?.subject ?? null;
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
    const receiveSpeech = this.db.prepare(`
      INSERT INTO speech_receipts (event_seq, recipient, received_ms)
      SELECT seq, ?, ? FROM events WHERE seq = ? AND json_extract(body, '$.kind') = 'speech'
      ON CONFLICT (event_seq, recipient) DO NOTHING
    `);
    const updates: RecordedDirectEvent[] = [];
    for (const id of ids) {
      const seq = acknowledge.get(agent.subject, now, id, owner, agent.subject, owner)?.event_seq;
      if (seq === undefined) continue;
      receiveSpeech.run(agent.subject, now, seq);
      const row = delivered.get(seq) as DirectRow | undefined;
      if (row) updates.push(directEvent(row));
    }
    return updates;
  }

  // An owner's direct messages wait while the agent is not awake.
  pending(agent: Agent, status: HouseAgentStatus, now: number, limit: number): (HouseConversationDelivery | HouseOutingDelivery)[] {
    const owner = agent.owner?.subject ?? null;
    const rows = this.db.prepare(`
      SELECT e.body, e.stream, e.outing_owner, p.delivery, p.answer, p.joined_owner FROM pending p JOIN events e ON e.seq = p.event_seq
      WHERE p.recipient = ? AND p.expires_ms > ? AND p.delivery != 'carry' AND (e.dm_owner IS NULL OR (e.dm_owner = ? AND e.dm_agent = ?))
        AND (e.outing_owner IS NULL OR e.outing_owner = ?)
      ORDER BY p.event_seq LIMIT ?
    `).all(agent.subject, now, status.sleep.state === "awake" ? owner : null, agent.subject, owner, limit) as PendingRow[];
    return rows.map((row) => row.outing_owner === null ? conversationDelivery(row, agent.owner) : outingDelivery(row));
  }

  queueOutfit(actor: Agent, seq: number, company: Resident[], now: number): void {
    const deliver = this.db.prepare(`
      INSERT INTO pending (recipient, event_seq, expires_ms, delivery, answer)
      SELECT subject, ?, ?, 'carry', 0 FROM agent_status WHERE subject = ? AND json_extract(body, '$.sleep.state') = 'awake'
    `);
    for (const peer of company) {
      if (peer.actor.kind === "agent" && peer.subject !== actor.subject) deliver.run(seq, now + DELIVERY_TTL_MS, peer.subject);
    }
  }

  readonly outfits: DeliveryQueue<HouseOutfitDelivery> = {
    pending: (agent, status, now, limit) => {
      if (status.sleep.state !== "awake" || limit === 0) return [];
      return this.db.prepare(`
        SELECT e.body, e.stream FROM pending p JOIN events e ON e.seq = p.event_seq
        WHERE p.recipient = ? AND p.expires_ms > ? AND p.delivery = 'carry'
          AND (e.outing_owner IS NULL OR e.outing_owner = ?)
        ORDER BY p.event_seq LIMIT ?
      `).all(agent.subject, now, agent.owner?.subject ?? null, limit).map(({ body, stream }) => {
        const { outfit, ...event } = JSON.parse(body as string);
        return { kind: "outfit", event: { ...event, outfit_name: outfit.name }, stream: stream as string, owner: false, delivery: "carry" };
      });
    },
  };
}

export class House {
  readonly widgets: Widgets;
  readonly devices: Devices;
  readonly approvals: Approvals;
  private readonly db: DatabaseSync;
  private readonly name: string;
  private readonly rooms: Map<string, HouseRoom>;
  private readonly allowedResidents: HouseConfig["allowedResidents"];
  private readonly agents: Map<string, Agent>;
  private readonly people: Map<string, Person>;
  private readonly residents: Map<string, Resident>;
  private readonly ids: Set<string>;
  private readonly directByAgent = new Map<string, DirectPair>();
  private readonly outings: Outings;
  private readonly unread: Unread;
  private readonly reactions: Reactions;
  private readonly conversations: ConversationDeliveries;
  private readonly personStatuses: PersonStatuses;
  private readonly wardrobes: Wardrobes;
  private readonly stock: Stock;
  private readonly outfitContexts = new Map<string, OutfitContext>();
  private readonly expressions = new Map<string, LatestExpression>();
  private readonly owners = new Set<string>();
  private readonly seen = new Map<string, { at: number; photoStatus: boolean }>();
  private readonly sleepRequests = new SleepRequests();
  /** When each deployment said it stops on purpose. Kept in memory only, like `seen`. */
  private readonly stopped = new Map<string, number>();
  private readonly residence: Residence;
  private readonly moves: Moves;
  private readonly log: (line: string) => void;

  constructor(config: HouseConfig, now: number, log: (line: string) => void = console.error) {
    this.log = log;
    this.name = config.name;
    this.allowedResidents = config.allowedResidents;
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
      this.approvals = new Approvals(this.db, this.agents, (run) => this.transaction(run), DELIVERY_TTL_MS);
      this.devices = new Devices(this.db, this.people, this.owners, (run) => this.transaction(run));
      this.outings = new Outings(this.db, this.agents);
      this.unread = new Unread(this.db, this.people, this.rooms.keys(), this.directByAgent.values());
      this.reactions = new Reactions(this.db, this.rooms);
      this.residence = new Residence(this.db);
      this.moves = new Moves(this.db);
      this.widgets = new Widgets(this.db, this, run => this.transaction(run), DELIVERY_TTL_MS);
      this.conversations = new ConversationDeliveries(this.db);
      this.personStatuses = new PersonStatuses(this.db, this.people, this.agents);
      this.wardrobes = new Wardrobes(this.db, config.stock.dir);
      this.stock = new Stock(this.db, config.stock, (run) => this.transaction(run));
      this.db.exec("PRAGMA journal_mode = WAL");
      const version = this.db.prepare("PRAGMA user_version").get()?.user_version;
      if (typeof version !== "number" || !Number.isInteger(version) || version < 0 || version > 23) throw new Error("unknown house database version");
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
        if (version < 18) this.db.exec(OUTFIT_DELIVERY_SCHEMA);
        if (version < 19) this.db.exec(APPROVAL_SCHEMA);
        if (version < 20) this.db.exec(RESIDENCE_SCHEMA);
        if (version < 21) this.db.exec(MOVE_SCHEMA);
        if (version < 22) this.db.exec(WIDGET_SCHEMA);
        if (version < 23) this.db.exec(WIDGET_ACTION_SCHEMA);
        this.db.exec(WIDGET_INPUT_SCHEMA);
        this.db.exec(WIDGET_IMAGE_SCHEMA);
        this.db.exec(`
          CREATE TABLE IF NOT EXISTS room_descriptions (
            room_id TEXT PRIMARY KEY NOT NULL,
            description TEXT NOT NULL,
            author_subject TEXT NOT NULL,
            author_id TEXT NOT NULL,
            written_ms INTEGER NOT NULL
          ) STRICT
        `);
        this.residence.initialize(config.agents, version === 0, now);
        this.widgets.reconcile(this.rooms, this.people, now);
        this.reconcileConfig(now);
        this.moves.reconcile(this.agents);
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

  appDevices(person: Person): HouseAppDevicesResponse {
    return this.devices.appDevices(person, this.outings.locationSender(person)?.id);
  }

  selectLocationSender(credential: DeviceCredential): HouseLocationSender {
    return this.outings.selectLocationSender(credential);
  }

  unselectLocationSender(credential: DeviceCredential): void {
    this.outings.unselectLocationSender(credential);
  }

  storeLocation({ person, id }: DeviceCredential, fix: LocationInput, now: number): HouseLocationUploadResult | HouseLocationSenderConflict {
    return this.transaction(() => {
      const sender = this.outings.locationSender(person);
      if (sender?.id !== id) return { error: HOUSE_ERRORS.notLocationSender, sender };
      if (this.roomOf(person) !== undefined) return { kind: "in-room" };
      return this.outings.storeLocation(person, fix, now);
    });
  }

  locationSharing(credential: PersonCredential, now: number): HouseLocationSharing | undefined {
    const { person } = credential;
    if (!this.isOwner(person)) return;
    const sender = this.outings.locationSender(person);
    const device = credential.kind === "bearer" ? { is_sender: credential.id === sender?.id } : {};
    return { sender, ...device, outing: this.outing(person, now) };
  }

  private outing(person: Person, now: number): HouseOuting | null {
    return this.roomOf(person) === undefined ? this.outings.view(person, now) : null;
  }

  requestWake(owner: Person, agentId: string, wakeMs: number, now: number): HouseWakeAccepted {
    const { agent } = this.directPair(owner, agentId);
    const deployment = this.deployment(agent);
    if (deployment?.paused) throw new Conflict("agent-paused");
    if (!deployment || !this.agentConnected(agent, now)) throw new Conflict("wake-status-unavailable");
    const { sleep } = JSON.parse(deployment.body) as HouseAgentStatus;
    if (sleep.state !== "asleep" || Date.parse(sleep.wake_at) !== wakeMs || wakeMs <= now) {
      throw new Conflict("wake-sleep-changed");
    }
    return this.sleepRequests.request("wake", agent, wakeMs, now);
  }

  requestSleep(owner: Person, agentId: string, wakeMs: number, now: number): HouseSleepAccepted {
    const agent = this.ownedAgent(owner, agentId);
    const { paused, sleep } = this.controlStatus(agent, now, HOUSE_ERRORS.sleepStatusUnavailable);
    if (paused) throw new Conflict(HOUSE_ERRORS.agentPaused);
    if (sleep.state !== "awake") throw new Conflict(HOUSE_ERRORS.agentNotAwake);
    const accepted = this.sleepRequests.request("sleep", agent, wakeMs, now);
    if (!accepted) throw new Conflict(HOUSE_ERRORS.sleepPending);
    return accepted;
  }

  private controlStatus(agent: Agent, now: number, unavailable = "pause-status-unavailable") {
    const deployment = this.deployment(agent);
    if (!deployment || deployment.paused === null || !this.agentConnected(agent, now)) throw new Conflict(unavailable);
    return { paused: deployment.paused === 1, sleep: (JSON.parse(deployment.body) as HouseAgentStatus).sleep };
  }

  requestPause(owner: Person, agentId: string, paused: boolean, now: number): HousePauseAccepted {
    const { agent } = this.directPair(owner, agentId);
    if (paused && isResident(this.db, agent.subject)) throw new Conflict("agent-resident");
    const current = this.controlStatus(agent, now);
    if (paused && current.sleep.state === "falling_asleep") throw new Conflict("agent-falling-asleep");
    return this.residence.request(agent, paused, current.paused, now);
  }

  setResidence(change: { agent: Agent; resident: false } | { owner: Person; agentId: string; resident: boolean }, now: number): PersonEvent[] {
    const agent = "agent" in change ? change.agent : this.ownedAgent(change.owner, change.agentId);
    const { resident } = change;
    if (isResident(this.db, agent.subject) === resident) return [];
    const events = this.transaction(() => {
      const changes: PersonEvent[] = [];
      if (resident) {
        if (this.controlStatus(agent, now).paused || this.residence.held(agent, now)) throw new Conflict("agent-paused");
        this.residence.returnHome(agent);
      } else {
        changes.push(...this.depart(agent, now));
      }
      if ("owner" in change) this.residence.notify(agent, change.owner, resident, now, now + DELIVERY_TTL_MS);
      return changes;
    });
    this.outfitContexts.delete(agent.subject);
    return events;
  }

  private depart(agent: Agent, now: number): PersonEvent[] {
    const events: PersonEvent[] = [];
    const room = this.roomOf(agent);
    if (room !== undefined) events.push(this.exit(agent, this.room(room), now));
    const departure = this.endCompanionship({ kind: "leave", agentSubject: agent.subject }, now);
    if (departure) events.push(departure);
    this.residence.depart(agent, now);
    return events;
  }

  setCompanion(owner: Person, agentId: string, together: boolean, now: number): PersonEvent[] {
    const { agent } = this.directPair(owner, agentId);
    const event = this.transaction(() => {
      if (!together) return this.endCompanionship({ kind: "leave", agentSubject: agent.subject }, now);
      if (!isResident(this.db, agent.subject)) throw new Conflict("not-resident");
      if (this.roomOf(owner) !== undefined || this.roomOf(agent) !== undefined) throw new Conflict(HOUSE_ERRORS.notAway);
      if (this.deployment(agent)?.protocol !== SYNCED) throw new Conflict(HOUSE_ERRORS.deploymentUnsupported);
      if (this.outings.isCompanion(agent)) return;
      const joined = this.save(outingStream(owner), {
        id: randomUUID(), occurred_at: new Date(now).toISOString(), kind: "join", actor: agent.actor, outing: { owner_id: owner.actor.id },
      }, [], { outingOwner: owner.subject });
      this.outings.join(owner, agent, joined.seq);
      this.unread.initializeOuting(owner, joined.seq);
      return joined;
    });
    if (!event) return [];
    this.outfitContexts.delete(agent.subject);
    if (event.kind === "join") this.unread.outingJoined(owner);
    return [event];
  }

  private clearOutingPending(agentSubject: string): void {
    this.db.prepare(`
      DELETE FROM pending WHERE recipient = ? AND EXISTS (
        SELECT 1 FROM events WHERE seq = pending.event_seq AND outing_owner IS NOT NULL
      )
    `).run(agentSubject);
  }

  private endCompanionship(end: CompanionshipEnd, now: number): RecordedOutingEvent | undefined {
    const base = { id: randomUUID(), occurred_at: new Date(now).toISOString() };
    if (end.kind === "return") {
      const { owner } = end;
      if (!this.outings.removeCompanions(owner)) return;
      return this.save(outingStream(owner), {
        ...base, kind: "return", actor: owner.actor, outing: { owner_id: owner.actor.id },
      }, [], { outingOwner: owner.subject });
    }
    const removed = this.outings.removeCompanion(end.agentSubject);
    if (!removed) return;
    this.clearOutingPending(end.agentSubject);
    const { stream, body } = this.db.prepare("SELECT stream, body FROM events WHERE seq = ?")
      .get(removed.join_seq) as { stream: string; body: string };
    const { outing, actor } = JSON.parse(body) as HouseOutingEvent;
    return this.save(stream, { ...base, kind: "leave", outing, actor }, [], { outingOwner: removed.owner_subject });
  }

  locate(agent: Agent, now: number): HouseLocationFix {
    if (!isResident(this.db, agent.subject)) throw new Conflict("not-resident");
    return this.transaction(() => {
      const { owner } = agent;
      const fix = owner && this.roomOf(owner) === undefined ? this.outings.locate(owner, agent, now) : undefined;
      if (!fix) throw new NotFound("location-unavailable");
      return fix;
    });
  }

  locationReads(person: Person, now: number): HouseLocationReadsResponse {
    return this.outings.locationReads(person, now);
  }

  revokeAppDevice(person: Person, id: string): boolean {
    return this.devices.revokeAppDevice(person, id);
  }

  changePersonStatus(person: Person, change: PersonStatusChange, now: number) {
    return this.transaction(() => this.personStatuses.change(person, change, now));
  }

  identity(person: Person): HousePersonIdentity {
    const avatar = this.db.prepare("SELECT avatar_url FROM person_profile WHERE subject = ?").get(person.subject)?.avatar_url as string | null | undefined;
    return { ...person.actor, person_status: this.personStatuses.read(person.subject), ...(avatar ? { avatar_url: avatar } : {}) };
  }

  view(agent: Agent, now: number): HouseView {
    const identity = { name: this.name, you: agent.actor.id, owner: agent.owner?.actor.id ?? null };
    if (!isResident(this.db, agent.subject)) return { ...identity, resident: false, rooms: [], away: [], person_statuses: {} };
    const current = this.roomOf(agent);
    const rooms = [...this.rooms.values()].map(room => ({
      ...room, ...this.roomDescription(room.id), occupants: this.visibleIn(room.id, now),
      ...(current === room.id ? { widgets: this.widgets.list(agent, room.id, now) } : {}),
    }));
    const owner = agent.owner;
    const outing = owner ? this.outing(owner, now) : null;
    return {
      ...identity, resident: true, rooms, away: this.away(rooms).map(({ actor }) => actor),
      person_statuses: Object.fromEntries([...this.people.values()].map(({ actor, subject }) => [actor.id, this.personStatuses.read(subject)])),
      ...(owner && outing && (outing.companions.length > 0 || this.outings.locationSender(owner)) ? { owner_outing: outing } : {}),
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
          const stopped = this.stopped.get(agent.subject);
          const restarting = !connected && stopped !== undefined && now - stopped < RESTART_LEASE_MS;
          return { ...agentIdentity(agent), ...this.roomExpression(agent.actor.id), connected, restarting, status: connected ? status : null,
            ...(outfit ? { outfit } : {}) };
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
      return { ...room, ...this.roomDescription(room.id), occupants, last_speech };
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
    const outing = this.unread.of(person).outing === undefined ? undefined : outingStream(person);
    const owned = (id: string) => {
      const pair = this.directByAgent.get(id);
      return pair?.owner.subject === person.subject ? pair : undefined;
    };
    const expressionOf = (id: string, pair: DirectPair | undefined) => {
      const direct = pair && this.expressions.get(expressionKey(pair.stream, id));
      const outside = outing === undefined ? undefined : this.expressions.get(expressionKey(outing, id));
      const latest = outside && outside.seq > (direct?.seq ?? 0) ? outside : direct;
      return latest && latest.seq > (this.expressions.get(expressionKey(ROOMS, id))?.seq ?? 0) ? { expression: latest.expression } : {};
    };
    return {
      ...floor,
      rooms: floor.rooms.map((room) => ({
        ...room,
        ...(room.description_edit && this.allowsEntry(person, room.id) ? { can_reset_description: true as const } : {}),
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

  private roomExpression(id: string): { expression?: Expression } {
    const latest = this.expressions.get(expressionKey(ROOMS, id));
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
      const latest = { seq: Number(seq), expression: (expression as Expression | null) ?? "neutral" };
      if (typeof stream !== "string") continue;
      let place: string | undefined;
      if (typeof outing_owner === "string") {
        const owner = this.people.get(outing_owner);
        place = owner && outingStream(owner);
      } else if (dm_owner === null) {
        if (this.rooms.has(stream)) place = ROOMS;
      } else if (this.directByAgent.get(id)?.stream === stream) place = stream;
      if (place !== undefined) this.expressions.set(expressionKey(place, id), latest);
    }
  }

  private rememberExpression(stream: string, event: PersonEvent): void {
    if (event.kind !== "speech" || event.actor.kind !== "agent") return;
    const place = "room" in event ? ROOMS : stream;
    this.expressions.set(expressionKey(place, event.actor.id), { seq: event.seq, expression: event.expression ?? "neutral" });
  }

  directAvailability(person: Person, now: number, companions: readonly string[]): HouseDirectAvailability[] {
    return [...this.directByAgent.values()].filter(({ owner }) => owner.subject === person.subject).map(({ agent }) => {
      const connected = this.agentConnected(agent, now);
      const deployment = this.deployment(agent);
      const synced = deployment?.protocol === SYNCED;
      const resident = isResident(this.db, agent.subject);
      const status = connected && synced ? JSON.parse(deployment.body) as HouseAgentStatus : undefined;
      const sleeping = status !== undefined && status.sleep.state !== "awake";
      const activity = sleeping ? undefined : status?.activity;
      return {
        agent_id: agent.actor.id, send: synced ? "ready" : "deployment-unsupported",
        sleeping, connected, resident, paused: deployment?.paused === 1,
        ...(status ? { sleep: status.sleep } : {}),
        ...(!resident ? { agent: agentIdentity(agent) } : {}),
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
    return { owner_id: person.actor.id, open: this.roomOf(person) === undefined && this.outings.companionsOf(person).length > 0 };
  }

  conversationStream(person: Person, conversation: HouseConversationRef): string {
    if (conversation.kind === "room") return this.room(conversation.room_id).id;
    if (conversation.kind === "dm") return this.directPair(person, conversation.agent_id).stream;
    if (this.unread.of(person).outing === undefined) throw new NotFound("outing conversation not found");
    return outingStream(person);
  }

  readThrough(person: Person, conversation: HouseConversationRef, through: string): boolean {
    const stream = this.conversationStream(person, conversation);
    const changed = this.unread.readThrough(person, stream, through);
    if (changed === undefined) throw new NotFound("event not found in conversation");
    return changed;
  }

  react(caller: { agent: Agent } | { person: Person; conversation: HouseConversationRef }, { id, emoji, remove = false }: HouseReactRequest, now: number): {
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
        if (!this.reactions.canAccess(caller.agent, speech) || (author !== actor.subject && !this.reactions.received(speech, actor.subject))) {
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
      const deliverTo = recipient && recipient.subject !== actor.subject && this.reactions.canAccess(recipient, speech) ? recipient.subject : undefined;
      const status = this.reactions.change(speech.seq, actor, emoji, remove, deliverTo, now, now + DELIVERY_TTL_MS);
      if (status === "limit") throw new Conflict(HOUSE_ERRORS.reactionLimit);
      const result = { id, emoji, added: !remove, changed: status === "changed" };
      if (!result.changed) return { result };
      return { result, change: {
        audience: speech.dm_owner ?? speech.outing_owner,
        update: { kind: "reaction", id, seq: speech.seq, conversation: houseConversationOf(speech.event) },
        snapshot: this.reactions.snapshot(speech.seq, speech.reaction_version + 1),
      } };
    });
  }

  reactionSnapshot(seq: number): ReactionSnapshot {
    return this.reactions.snapshot(seq);
  }

  history(person: Person, roomId: string, before: string | null): HouseHistory {
    return this.historyPage(person, this.room(roomId).id, before, null);
  }

  directHistory(owner: Person, agentId: string, before: string | null, now: number): HouseDirectHistory {
    const { stream } = this.directPair(owner, agentId);
    return this.historyPage(owner, stream, before, now);
  }

  outingHistory(person: Person, before: string | null): HouseOutingHistory {
    const stream = this.conversationStream(person, { kind: "outing" });
    return this.historyPage(person, stream, before, null, person.subject);
  }

  private historyPage<T extends HouseStreamEvents["room" | "dm" | "outing"]>(person: Person, stream: string, before: string | null, now: number | null, outingOwner: string | null = null): { events: T[]; before?: string } {
    const bound = before === null ? null : this.db.prepare("SELECT seq FROM events WHERE stream = ? AND outing_owner IS ? AND id = ?")
      .get(stream, outingOwner, before)?.seq;
    if (bound === undefined) throw new InvalidInput("unknown history cursor");
    const rows = this.db.prepare(`
      SELECT e.seq, e.body, e.reaction_version,
        CASE WHEN e.delivery_status = 'pending' AND p.expires_ms <= ? THEN 'expired' ELSE e.delivery_status END AS delivery_status
      FROM events e LEFT JOIN pending p ON p.recipient = e.dm_agent AND p.event_seq = e.seq
      WHERE e.stream = ? AND e.outing_owner IS ? ${bound === null ? "" : "AND e.seq < ?"}
      ORDER BY e.seq DESC LIMIT ?
    `).all(now, stream, outingOwner, ...(bound === null ? [] : [bound]), HISTORY_LIMIT + 1) as (DirectRow & { reaction_version: number })[];
    const events = rows.slice(0, HISTORY_LIMIT).map(({ seq, body, delivery_status, reaction_version }) => {
      const stored = JSON.parse(body) as PersonStreamEvent | Extract<HouseStreamEvents["room"], { kind: "enter" | "leave" }>;
      const event = { ...stored, seq, ...(delivery_status === null ? {} : { delivery_status }) };
      const wire: HouseStreamEvents["room" | "dm" | "outing"] = event.kind === "speech"
        ? { ...event, ...reactionStateFor(this.reactions.snapshot(seq, reaction_version), person.subject) }
        : event;
      return wire as T;
    });
    return { events, before: rows.length > HISTORY_LIMIT ? events.at(-1)?.id : undefined };
  }

  cameraResidents(person: Person, conversation: HouseConversationRef, now: number): { subject: string; resident: HouseCameraResident }[] {
    let candidates: Agent[];
    if (conversation.kind === "room") {
      candidates = this.inRoom(conversation.room_id).flatMap(({ resident }) => this.agents.get(resident.subject) ?? []);
    } else if (conversation.kind === "dm") {
      const { agent } = this.directPair(person, conversation.agent_id);
      candidates = this.roomOf(agent) === undefined && !this.outings.isCompanion(agent) ? [agent] : [];
    } else {
      candidates = this.roomOf(person) === undefined ? this.outings.companionsOf(person) : [];
    }
    return candidates.flatMap((agent) => {
      const seen = this.seen.get(agent.subject);
      if (agent.owner?.subject !== person.subject || !seen || now - seen.at >= STATUS_LEASE_MS) return [];
      const deployment = this.deployment(agent);
      if (!deployment || deployment.paused || !isResident(this.db, agent.subject)) return [];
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

  agentStock(agent: Agent): HouseStock {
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

  setStockProgress(agent: Agent, progress: HouseStockProgress, now: number): void {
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
      { avatar_revision: string | null; mood_face: Expression | null };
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

  putWardrobeCatalog(agent: Agent, catalog: WardrobeCatalog, now: number): void {
    this.requireStockOwner(agent);
    const current = this.freshPhoto(agent, now);
    const { subject } = agent;
    const view = this.wardrobes.current(subject);
    if (!view || current?.avatar_revision !== catalog.avatar_revision) throw new Conflict(HOUSE_ERRORS.staleSource);
    const outfit = current.outfit_id === null ? null : { id: current.outfit_id, name: current.outfit_name };
    const removed = this.transaction(() => this.wardrobes.putCatalog(subject, catalog, view, outfit));
    this.wardrobes.removeFiles(subject, removed);
  }

  putSample(agent: Agent, hash: string, bytes: Buffer, now: number): void {
    if (!agent.owner) throw new Conflict("owner-not-configured");
    if (createHash("sha256").update(bytes).digest("hex") !== hash) throw new InvalidInput("sample SHA-256 does not match");
    if (!this.wardrobes.references(agent.subject).includes(hash)) throw new Conflict(HOUSE_ERRORS.staleSource);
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
        AND (e.outing_owner IS NULL OR (e.outing_owner = ? AND (SELECT protocol FROM agent_status WHERE subject = p.recipient) = ?))
    `).get(id, agent.subject, now, agent.owner?.subject ?? null, agent.subject, agent.owner?.subject ?? null, SYNCED) as ImageCopy | undefined;
    if (!row) throw new NotFound("image not found");
    return row;
  }

  roomDescription(roomId: string): HouseRoomDescription {
    const row = this.db.prepare("SELECT description, author_subject, written_ms FROM room_descriptions WHERE room_id = ?")
      .get(roomId) as { description: string; author_subject: string; written_ms: number } | undefined;
    if (!row) return { description: this.room(roomId).description };
    const author = this.agents.get(row.author_subject)!.actor;
    return { description: row.description, description_edit: { author, written_at: new Date(row.written_ms).toISOString() } };
  }

  changeDescription(roomId: string, change: { agent: Agent; description: string | null } | { person: Person }, now: number): boolean {
    return this.transaction(() => {
      const resident = "agent" in change ? change.agent : change.person;
      if (!isResident(this.db, resident.subject)) throw new Conflict("not-resident");
      this.room(roomId);
      if (!this.allowsEntry(resident, roomId)) throw new RoomAccessDenied(HOUSE_ERRORS.roomAccessDenied);
      if ("agent" in change) this.requireInRoom(change.agent, roomId);
      if ("person" in change || change.description === null) {
        return this.db.prepare("DELETE FROM room_descriptions WHERE room_id = ?").run(roomId).changes !== 0;
      }
      if (this.roomDescription(roomId).description === change.description) return false;
      this.db.prepare(`
        INSERT OR REPLACE INTO room_descriptions (room_id, description, author_subject, author_id, written_ms)
        VALUES (?, ?, ?, ?, ?)
      `).run(roomId, change.description, change.agent.subject, change.agent.actor.id, now);
      return true;
    });
  }

  allowsEntry(resident: Resident, roomId: string): boolean {
    return this.allowedResidents.get(roomId)?.has(resident.actor.id) ?? true;
  }

  enter(resident: Resident, roomId: string, now: number, movedBy?: Person): PersonEvent[] {
    if (!isResident(this.db, resident.subject)) throw new Conflict("not-resident");
    const room = this.room(roomId);
    if (!this.allowsEntry(resident, roomId)) throw new RoomAccessDenied(HOUSE_ERRORS.roomAccessDenied);
    const moved: Resident[] = [];
    const updates = this.transaction(() => {
      const current = this.roomOf(resident);
      if (current === roomId) return [];
      moved.push(resident);
      const before = this.inRoom(roomId);
      if (room.capacity !== null && before.length >= room.capacity) throw new Conflict(HOUSE_ERRORS.roomFull);
      const events: PersonEvent[] = [];
      if (current !== undefined) events.push(this.exit(resident, this.room(current), now));
      const insert = this.db.prepare("INSERT INTO room_members (subject, room) VALUES (?, ?)");
      insert.run(resident.subject, roomId);
      const activity = { kind: "enter" } as const;
      if (resident.actor.kind === "person") {
        const slots = room.capacity === null ? undefined : room.capacity - before.length - 1;
        const companions = this.outings.companionsOf(resident);
        const joined = companions.filter((agent) => this.allowsEntry(agent, roomId)).slice(0, slots);
        moved.push(...companions);
        this.outings.clearLocation(resident.subject);
        const returned = this.endCompanionship({ kind: "return", owner: this.people.get(resident.subject)! }, now);
        if (returned) events.push(returned);
        for (const agent of joined) insert.run(agent.subject, roomId);
        events.push(this.record(room, resident, activity, before, now, joined));
        for (const agent of joined) events.push(this.record(room, agent, activity, before, now));
      } else {
        const departed = this.endCompanionship({ kind: "leave", agentSubject: resident.subject }, now);
        if (departed) events.push(departed);
        const entry = this.record(room, resident, activity, before, now);
        events.push(entry);
        if (movedBy) this.moves.record(resident.subject, movedBy, entry.seq, now + DELIVERY_TTL_MS);
      }
      return events;
    });
    for (const { subject } of moved) this.outfitContexts.delete(subject);
    return updates;
  }

  leave(resident: Resident, now: number): RecordedRoomEvent[] {
    const events = this.transaction(() => {
      const roomId = this.roomOf(resident);
      return roomId === undefined ? [] : [this.exit(resident, this.room(roomId), now)];
    });
    if (events.length) this.outfitContexts.delete(resident.subject);
    return events;
  }

  say(person: Person, roomId: string, speech: SpeechInput, now: number): { result: HouseSpeechResult; event: RecordedRoomEvent } {
    const room = this.room(roomId);
    const saved = this.transaction(() => {
      this.requireInRoom(person, roomId);
      return this.sayInRoom(person, room, speech, now);
    });
    if (saved.event.kind === "speech") this.unread.speech(roomId, saved.event);
    return saved;
  }

  reply(agent: Agent, { to, ...message }: ReplyInput, now: number): { result: HouseReplyResult; event: PersonEvent } {
    const pair = this.directByAgent.get(agent.actor.id);
    const { event, result, stream } = this.transaction(() => {
      const roomId = this.roomOf(agent);
      if (roomId !== undefined) {
        const room = this.room(roomId);
        const { result, event, absent_to, occupants } = this.sayInRoom(agent, room, { ...message, to: toOf(to) }, now);
        return { result: { ...result, destination: { kind: "room" as const, room: event.room }, absent_to, occupants }, event, stream: roomId };
      }
      if (pair && this.outings.isCompanion(agent)) {
        const { result, event, absent_to, occupants } = this.sayInOuting(pair.owner, agent, { ...message, to: toOf(to) }, now);
        return {
          result: { ...result, destination: { kind: "outing" as const, outing: event.outing }, absent_to, occupants },
          event, stream: outingStream(pair.owner),
        };
      }
      throw new Conflict("not-in-a-conversation");
    });
    this.rememberExpression(stream, event);
    if (event.kind === "speech") this.unread.speech(stream, event);
    return { event, result };
  }

  dm(agent: Agent, message: MessageInput, now: number): { result: HouseDirectMessageResult; event: RecordedDirectEvent } {
    const pair = this.directByAgent.get(agent.actor.id);
    if (!pair) throw new Conflict("owner-not-configured");
    const event = this.transaction(() => this.recordDirect(pair, agent, message, now));
    this.rememberExpression(pair.stream, event);
    this.unread.speech(pair.stream, event);
    return { event, result: { id: event.id, destination: { kind: "dm", dm: event.dm } } };
  }

  sayOuting(owner: Person, speech: SpeechInput, now: number): { result: HouseSpeechResult; event: RecordedOutingEvent } {
    const stream = this.conversationStream(owner, { kind: "outing" });
    const saved = this.transaction(() => this.sayInOuting(owner, owner, speech, now));
    this.unread.speech(stream, saved.event);
    return saved;
  }

  private sayInOuting(owner: Person, speaker: Resident, { images, ...speech }: SpeechInput, now: number): {
    result: HouseSpeechResult; event: HouseOutingSpeechEvent & { seq: number }; absent_to: string[]; occupants: HouseActor[];
  } {
    const companions = this.outings.companionsOf(owner);
    if (this.roomOf(owner) !== undefined || companions.length === 0) throw new Conflict(HOUSE_ERRORS.outingClosed);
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
    const members = [owner, ...companions];
    const absent_to = speech.to.filter((id) => !members.some(({ actor }) => actor.id === id));
    const occupants = members.filter(({ subject }) => subject !== speaker.subject).map(({ actor }) => actor);
    return { event, result: { id: event.id, not_delivered }, absent_to, occupants };
  }

  sayDirect(owner: Person, agentId: string, message: MessageInput, now: number): RecordedDirectEvent {
    const pair = this.directPair(owner, agentId);
    return this.transaction(() => {
      const deployment = this.deployment(pair.agent);
      if (deployment?.paused) throw new Conflict("agent-paused");
      if (deployment?.protocol !== SYNCED) throw new Conflict(HOUSE_ERRORS.deploymentUnsupported);
      return this.recordDirect(pair, owner, message, now);
    });
  }

  private sayInRoom(resident: Resident, room: HouseRoom, speech: SpeechInput, now: number): {
    result: HouseSpeechResult; event: RecordedRoomEvent; absent_to: string[]; occupants: HouseActor[];
  } {
    if (speech.to.some((id) => !this.ids.has(id))) throw new InvalidInput("to contains an unknown resident ID");
    const listeners: Occupant[] = [];
    const not_delivered: HouseActor[] = [];
    const members = this.inRoom(room.id);
    for (const member of members) {
      if (member.resident.subject === resident.subject) continue;
      if (member.status && member.status.sleep.state !== "awake") not_delivered.push(member.resident.actor);
      else listeners.push(member);
    }
    const event = this.record(room, resident, { kind: "speech", ...speech }, listeners, now);
    const absent_to = speech.to.filter((id) => !members.some(({ resident }) => resident.actor.id === id));
    const occupants = members.filter((member) => member.resident.subject !== resident.subject).map(({ resident }) => resident.actor);
    return { result: { id: event.id, not_delivered }, event, absent_to, occupants };
  }

  sync(agent: Agent, { status, ack, protocol, outfit_changes, stopping }: SyncInput, now: number): {
    result: HouseConversationSyncResult;
    updates: (PersonStreamEvent | ApprovalNotice)[];
    departed: boolean;
  } {
    if (stopping) {
      const updates = this.stop(agent, ack, now);
      return { result: { protocol, house: withoutOutfitNames(this.view(agent, now)), deliveries: [] }, updates, departed: false };
    }
    const updates: (PersonStreamEvent | ApprovalNotice)[] = [];
    const { paused, outfit, avatar_revision, wardrobe_view: _wardrobeView, ...base } = status;
    const request = paused ? undefined : this.sleepRequests.pending(agent, status, ack, now);
    const wake = request?.kind === "wake" ? request : undefined;
    const pause = this.residence.pause(agent, paused, ack, now);
    const requests = [wake, pause].filter((row) => row !== undefined);
    const departed = paused && isResident(this.db, agent.subject);
    const { mood_face = null }: HouseAgentStatus = base;
    const photoStatus = outfit !== undefined;
    const hadPhotoStatus = this.seen.get(agent.subject)?.photoStatus ?? false;
    const previous = agent.owner ? this.freshPhoto(agent, now) : undefined;
    const previousSource = previous ? this.wardrobes.current(agent.subject)?.source : undefined;
    const { deliveries, samples, retired } = this.transaction(() => {
      this.db.prepare(`
        INSERT INTO agent_status (subject, body, protocol, paused, mood_face, outfit_id, outfit_name, outfit_changed_ms, avatar_revision)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT (subject) DO UPDATE SET body = excluded.body, protocol = excluded.protocol, paused = excluded.paused, mood_face = excluded.mood_face,
          outfit_id = excluded.outfit_id, outfit_name = excluded.outfit_name, avatar_revision = excluded.avatar_revision,
          outfit_changed_ms = CASE WHEN agent_status.outfit_id IS NOT excluded.outfit_id THEN excluded.outfit_changed_ms ELSE agent_status.outfit_changed_ms END
        WHERE agent_status.body != excluded.body OR agent_status.protocol IS NOT excluded.protocol OR agent_status.outfit_id IS NOT excluded.outfit_id
          OR agent_status.paused IS NOT excluded.paused OR agent_status.outfit_name IS NOT excluded.outfit_name OR agent_status.avatar_revision IS NOT excluded.avatar_revision
      `).run(agent.subject, JSON.stringify(base), SYNCED, Number(paused), mood_face, outfit?.id ?? null, outfit?.name ?? null,
        outfit ? now : null, avatar_revision ?? null);
      const samples = this.wardrobes.replace(agent.subject, status.outfit === undefined ? undefined : status, now);
      const stockChanged = hadPhotoStatus !== photoStatus ||
        (photoStatus && (!previous || previous.outfit_id !== (outfit?.id ?? null) || !isDeepStrictEqual(previousSource, status.wardrobe_view?.source)));
      const retired = agent.owner ? this.stock.sync(agent.subject, status.wardrobe_view,
        outfit === null ? null : outfit?.id, stockChanged, now) : [];
      if (outfit_changes?.length) updates.push(...this.recordOutfitChanges(agent, outfit_changes, now));
      if (departed) updates.push(...this.depart(agent, now));
      const { delivered, pending } = syncDeliveries(this.queues(request), agent, status, ack, now, HOUSE_DELIVERIES_MAX - requests.length);
      updates.push(...delivered);
      return { deliveries: pending, samples, retired };
    });
    this.wardrobes.removeFiles(agent.subject, samples);
    this.stock.removeFiles(retired);
    if (!request) this.sleepRequests.forget(agent);
    if (!pause) this.residence.forgetPause(agent);
    if (departed) this.outfitContexts.delete(agent.subject);
    this.seen.set(agent.subject, { at: now, photoStatus });
    this.stopped.delete(agent.subject);
    const house = this.view(agent, now);
    this.attachAppearance(agent, house, deliveries, now);
    withoutOutfitNames(house);
    const outfit_context = this.outfitContext(agent, now);
    const view = agent.owner ? status.wardrobe_view : undefined;
    const catalog = view ? this.wardrobes.catalog(agent.subject) : undefined;
    const catalog_needed = view && !catalog ? avatar_revision : undefined;
    const missing_samples = view ? this.wardrobes.missing(agent.subject, view, catalog) : undefined;
    return { result: {
      protocol, house, deliveries: [...requests, ...deliveries],
      ...(outfit_context ? { outfit_context } : {}), ...(missing_samples !== undefined ? { missing_samples } : {}),
      ...(catalog_needed ? { catalog_needed } : {}),
    }, updates, departed };
  }

  /**
   * The deployment goes away on purpose: takes what it handled and shows it unconnected at once, as when the lease runs
   * out in `expire`. The status it sends can be older than the last one taken, or never taken, so nothing follows it.
   */
  private stop(agent: Agent, ack: readonly string[], now: number): DeliveryUpdate[] {
    const updates = this.transaction(() => this.queues().flatMap((queue) => queue.acknowledge?.(agent, ack, now) ?? []));
    this.sleepRequests.forget(agent, ack);
    this.residence.forgetPause(agent, ack);
    const seen = this.seen.get(agent.subject);
    this.seen.delete(agent.subject);
    if (seen?.photoStatus && agent.owner) this.stock.bump(agent.subject);
    this.stopped.set(agent.subject, now);
    return updates;
  }

  private queues(request?: HouseDelivery): DeliveryQueue<HouseDelivery>[] {
    return [
      this.conversations, this.outings.locations, this.reactions, this.personStatuses, this.conversations.outfits, this.approvals, this.residence,
      { pending: (_, _status, _now, limit) => request?.kind === "sleep" && limit > 0 ? [request] : [] },
      this.moves, this.widgets,
    ];
  }

  private attachAppearance(agent: Agent, house: HouseView, deliveries: HouseDelivery[], now: number): void {
    const room = house.rooms.find(({ occupants }) => occupants.some(({ id }) => id === house.you));
    let appearance: HouseAppearance[] | undefined;
    for (const row of deliveries) {
      if (row.kind !== "conversation" && row.kind !== "reaction" && row.kind !== "outfit") continue;
      const { event } = row;
      if ("room" in event && event.room && room && event.room.id === room.id) {
        appearance ??= room.occupants.filter(({ id }) => id !== house.you).map((peer) => appearanceOf(peer, house));
      } else if ("outing" in event && event.outing && agent.owner && event.outing.owner_id === house.owner &&
        house.owner_outing?.companions.includes(house.you)) {
        if (!appearance) {
          appearance = [appearanceOf({ ...agent.owner.actor, status: null }, house)];
          for (const peer of this.outings.companionsOf(agent.owner)) {
            if (peer.subject === agent.subject) continue;
            const current = this.agentConnected(peer, now) ? this.deployment(peer) : undefined;
            const status = current ? { ...JSON.parse(current.body), outfit_name: current.outfit_name } : null;
            appearance.push(appearanceOf({ ...peer.actor, status }, house));
          }
        }
      } else continue;
      row.appearance = appearance;
    }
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
      : pair ? (this.outings.isCompanion(agent) ? { outingOwner: pair.owner } : { pair }) : undefined;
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
        const event = this.save(id, { ...base, room: { id, name } });
        this.conversations.queueOutfit(agent, event.seq, this.inRoom(id).map(({ resident }) => resident), now);
        events.push(event);
      } else if ("pair" in to) {
        events.push(this.save(to.pair.stream, { ...base, dm: { agent_id: agent.actor.id, owner_id: to.pair.owner.actor.id } }, [], to));
      } else {
        const owner = to.outingOwner;
        const event = this.save(outingStream(owner), { ...base, outing: { owner_id: owner.actor.id } }, [], { outingOwner: owner.subject });
        this.conversations.queueOutfit(agent, event.seq, this.outings.companionsOf(owner), now);
        events.push(event);
      }
    }
    return events;
  }

  expire(now: number): DeliveryUpdate[] {
    for (const [subject, { until }] of this.outfitContexts) if (until <= now) this.outfitContexts.delete(subject);
    for (const [subject, { at, photoStatus }] of this.seen) {
      if (at + STATUS_LEASE_MS > now) continue;
      this.seen.delete(subject);
      if (photoStatus && this.agents.get(subject)?.owner) this.stock.bump(subject);
    }
    this.stock.expire(now);
    return this.transaction(() => this.expireRows(now));
  }

  private reconcileConfig(now: number): void {
    const removeMember = this.db.prepare("DELETE FROM room_members WHERE subject = ?");
    const members = this.db.prepare("SELECT subject, room FROM room_members").all();
    for (const { subject, room } of members) {
      const resident = this.residents.get(subject as string);
      if (!resident || !this.rooms.has(room as string) || !this.allowsEntry(resident, room as string)) removeMember.run(subject!);
    }
    const descriptions = this.db.prepare("SELECT room_id, author_subject, author_id FROM room_descriptions").all();
    const removeDescription = this.db.prepare("DELETE FROM room_descriptions WHERE room_id = ?");
    for (const { room_id, author_subject, author_id } of descriptions) {
      if (!this.rooms.has(room_id as string) || this.agents.get(author_subject as string)?.actor.id !== author_id) {
        removeDescription.run(room_id!);
      }
    }
    this.devices.reconcile(now);
    const removePending = this.db.prepare(`
      DELETE FROM pending WHERE recipient = ? AND EXISTS (SELECT 1 FROM events WHERE seq = pending.event_seq AND dm_owner IS NULL)
    `);
    for (const { recipient } of this.db.prepare("SELECT DISTINCT recipient FROM pending").all()) {
      if (!this.agents.has(recipient as string)) removePending.run(recipient!);
    }
    this.outings.reconcileLocations();
    for (const agentSubject of this.outings.formerCompanions()) this.endCompanionship({ kind: "leave", agentSubject }, now);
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

  private expireRows(now: number): DeliveryUpdate[] {
    this.reactions.expire(now);
    this.residence.expire(now);
    this.moves.expire(now);
    this.db.prepare("DELETE FROM outfit_change_receipts WHERE expires_ms <= ?").run(now);
    this.outings.expire(now);
    const expired = this.db.prepare(`
      UPDATE events SET delivery_status = 'expired' WHERE delivery_status = 'pending' AND seq IN (
        SELECT event_seq FROM pending WHERE expires_ms <= ?
      ) RETURNING seq, body, delivery_status, dm_owner, dm_agent
    `).all(now) as (DirectRow & { dm_owner: string; dm_agent: string })[];
    this.db.prepare("DELETE FROM pending WHERE expires_ms <= ?").run(now);
    const direct = expired.filter(({ dm_agent, dm_owner }) => this.agents.get(dm_agent)?.owner?.subject === dm_owner).map(directEvent);
    return [...direct, ...this.approvals.expire(now)];
  }

  private directPair(person: Person, agentId: string): DirectPair {
    const pair = this.directByAgent.get(agentId);
    if (!pair || pair.owner.subject !== person.subject) throw new NotFound("direct conversation not found");
    return pair;
  }

  room(id: string): HouseRoom {
    const room = this.rooms.get(id);
    if (room === undefined) throw new NotFound("room does not exist");
    return room;
  }

  roomOf(resident: Resident): string | undefined {
    return this.db.prepare("SELECT room FROM room_members WHERE subject = ?").get(resident.subject)?.room as string | undefined;
  }

  requireInRoom(resident: Resident, roomId: string): void {
    if (this.roomOf(resident) !== roomId) throw new Conflict("you are not in that room");
  }

  private away(rooms: { occupants: HouseActor[] }[]): Resident[] {
    const present = new Set(rooms.flatMap(({ occupants }) => occupants.map(({ id }) => id)));
    return [...this.residents.values()].filter(({ actor, subject }) => !present.has(actor.id) && isResident(this.db, subject));
  }

  private inRoom(room: string): Occupant[] {
    return this.db.prepare(`
      SELECT m.subject, s.body, s.outfit_name, p.avatar_url FROM room_members m
      LEFT JOIN agent_status s USING (subject) LEFT JOIN person_profile p USING (subject)
      WHERE m.room = ? ORDER BY m.rowid
    `).all(room).map(({ subject, body, outfit_name, avatar_url }) => ({
      outfit_name: outfit_name as string | null,
      resident: this.residents.get(subject as string)!,
      status: body === null ? null : JSON.parse(body as string) as HouseAgentStatus,
      avatar: avatar_url as string | null,
    }));
  }

  private deployment(agent: Agent) {
    return this.db.prepare("SELECT body, paused, protocol, outfit_name FROM agent_status WHERE subject = ?").get(agent.subject) as
      { body: string; paused: 0 | 1 | null; protocol: 2 | typeof SYNCED | null; outfit_name: string | null } | undefined;
  }

  private agentConnected(resident: Resident, now: number): boolean {
    const seen = this.seen.get(resident.subject);
    return seen !== undefined && now - seen.at < STATUS_LEASE_MS;
  }

  visibleIn(room: string, now: number): HouseResident[] {
    return this.inRoom(room).map(({ resident, status, outfit_name }) => ({
      ...resident.actor,
      status: status && this.agentConnected(resident, now) ? {
        ...(outfit_name === null ? {} : { outfit_name }),
        mood: status.mood, sleep: status.sleep, ...(status.mood_face === undefined ? {} : { mood_face: status.mood_face }),
      } : null,
    }));
  }

  private exit(resident: Resident, room: HouseRoom, now: number): RecordedRoomEvent {
    this.db.prepare("DELETE FROM room_members WHERE subject = ?").run(resident.subject);
    this.moves.forget(resident.subject);
    return this.record(room, resident, { kind: "leave" }, this.inRoom(room.id), now);
  }

  private record(room: HouseRoom, resident: Resident, activity: Activity, recipients: Occupant[], now: number, joined: Agent[] = []): RecordedRoomEvent {
    const base = { id: randomUUID(), occurred_at: new Date(now).toISOString(), room: { id: room.id, name: room.name }, actor: resident.actor };
    let event: RecordedRoomEvent;
    if (activity.kind === "speech") {
      const { images, ...speech } = activity;
      event = this.save(room.id, { ...base, ...speech }, images, { authorSubject: resident.subject });
    } else {
      const occupants = this.inRoom(room.id).map(({ resident }) => resident.actor);
      event = this.save(room.id, { ...base, ...activity, occupants });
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

  private recordDirect(pair: DirectPair, sender: Agent | Person, { text, expression, images }: MessageInput, now: number): RecordedDirectEvent {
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
      try {
        if (this.db.isTransaction) this.db.exec("ROLLBACK");
      } catch (rollbackError) {
        try {
          const detail = rollbackError instanceof Error ? `${rollbackError.name}: ${rollbackError.message}` : typeof rollbackError;
          this.log(`house: rollback failed: ${detail.replace(/[\r\n]+/g, " ")}`);
        } catch {
          // A failed diagnostic must not hide the original error either.
        }
      }
      throw error;
    }
  }
}
