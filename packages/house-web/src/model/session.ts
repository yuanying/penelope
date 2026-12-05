// The procedure of docs/house.md (接続と居場所): each `ready` gives the
// connection to act with and has the records of the conversations on the screen read
// again; a stream the house refuses is not opened again before the session
// was checked.
import { HOUSE_REACTION_LIMIT_PER_USER, type HouseActor, type HouseConversationViewRequest, type HousePersonView, type HouseSpeech, type HouseStreamEventsWithOutfit } from "@penelope/contract";

import { type Api, OUTFIT_STREAM, Refused, Unauthorized } from "./api.ts";
import { recordEmoji } from "./emoji.ts";
import { caughtUp, type Conversation, type ConversationEvent, type ConversationLog, conversationOf, EMPTY_LOG, logKey, reachOf, resetReactions, type Speech, withEvent, withOlder, withPage, withReaction } from "./log.ts";
import { type ReactionEdits, type ReactionFailure, shownReactions } from "./reactions.ts";

/**
 * The line to the house. Only an open line has a connection, so nothing can
 * be sent with the connection of a line that dropped.
 */
export type Line =
  | { kind: "connecting" }
  | { kind: "open"; connection: string }
  /** Dropped: the browser is connecting again by itself. */
  | { kind: "down" }
  /** The house refused the stream, or could not be asked: tried again after a while. */
  | { kind: "refused" };

export type Notice =
  | { kind: "full" | "enter-failed"; room: string }
  | { kind: "companions-left-out"; room: string; agents: HouseActor[] }
  | { kind: "failed" | "logout-unconfirmed" };

export type CompanionChange = "done" | "not-away" | "deployment-unsupported" | "failed";

export type Snapshot = {
  /** Unknown until the house answered once. */
  signedIn: boolean | undefined;
  house: HousePersonView | undefined;
  line: Line;
  logs: ReadonlyMap<string, ConversationLog>;
  reactionEdits: ReadonlyMap<string, ReactionEdits>;
  /** By the speech's id: the residents of the room it did not reach. */
  undelivered: ReadonlyMap<string, readonly HouseActor[]>;
  notice: Notice | undefined;
};

/** What became of a speech. `refused`: it was not said. `unknown`: no answer came, so it may be recorded. */
export type Said = "sent" | "refused" | "unknown" | "in-room" | "deployment-unsupported" | "agent-in-outing" | "invalid-images";

export function directWith(house: HousePersonView | undefined, agent: string) {
  return house?.direct.find(({ agent_id }) => agent_id === agent);
}

/** The part of EventSource the session uses; the tests give their own. */
export type Source = Pick<EventSource, "addEventListener" | "close" | "readyState">;

export type SessionOptions = {
  api: Api;
  open: (url: string) => Source;
  /** Waits before the stream is tried again. The tests do not wait. */
  wait?: (ms: number) => Promise<void>;
};

/** EventSource.CLOSED: the browser gave up, as it does when the answer is not 200. */
const CLOSED = 2;
const BACKOFF_MS = [1_000, 2_000, 5_000, 10_000];
const REACTION_ECHO_MS = 2_000;
const backoff = (tries: number) => BACKOFF_MS[Math.min(tries, BACKOFF_MS.length - 1)]!;

const INITIAL: Snapshot = {
  signedIn: undefined,
  house: undefined,
  line: { kind: "connecting" },
  logs: new Map(),
  reactionEdits: new Map(),
  undelivered: new Map(),
  notice: undefined,
};

/** The room a resident is in, by the floor. */
export function roomOf(house: HousePersonView | undefined, resident: string): string | undefined {
  return house?.rooms.find(({ occupants }) => occupants.some(({ id }) => id === resident))?.id;
}

/** The room the person is in. */
export function myRoom({ house }: Pick<Snapshot, "house">): string | undefined {
  return house === undefined ? undefined : roomOf(house, house.you.id);
}

export function myOuting(house: HousePersonView | undefined) {
  const chat = house?.outing_chat;
  return chat?.owner_id === house?.you.id ? chat : undefined;
}

type ReactionOperation = {
  wanted: boolean;
  connection: string;
  awaiting?: ReturnType<typeof setTimeout>;
  echoed: boolean;
  sent: boolean;
  unseenOpposite: boolean;
};

export class Session {
  private readonly api: Api;
  private readonly open: SessionOptions["open"];
  private readonly wait: (ms: number) => Promise<void>;
  private readonly listeners = new Set<() => void>();
  private snapshot = INITIAL;
  private source: Source | undefined;
  private viewed: (Conversation | undefined)[] = [];
  private foreground?: { connection: string; key?: string; pending: Promise<void> };
  private readonly reads = new Map<string, { seq: number; pending?: string }>();
  private readonly reactions = new Map<string, Map<string, ReactionOperation>>();
  private opens = 0;
  private refusals = 0;
  /** Counts the floors the stream brought. */
  private floors = 0;

  constructor({ api, open, wait }: SessionOptions) {
    this.api = api;
    this.open = open;
    this.wait = wait ?? ((ms) => new Promise((resolve) => setTimeout(resolve, ms)));
  }

  readonly subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  readonly getSnapshot = (): Snapshot => this.snapshot;

  start(): void {
    this.connect();
  }

  stop(): void {
    this.opens += 1;
    this.closeSource();
    this.clearReactionOperations();
    this.set({ line: { kind: "connecting" }, reactionEdits: new Map() });
  }

  /** Connects now. After a refusal the session is still asked about first. */
  retry(): void {
    if (this.snapshot.signedIn === false) return;
    if (this.snapshot.line.kind === "refused") void this.refused(true);
    else this.connect();
  }

  show(...conversations: (Conversation | undefined)[]): void {
    this.viewed = conversations;
    this.refreshShown();
  }

  reportForeground(shown: Conversation | undefined, renew = false): void {
    const { line } = this.snapshot;
    if (line.kind !== "open") return;
    const state = this.foreground?.connection === line.connection ? this.foreground :
      (this.foreground = { connection: line.connection, pending: Promise.resolve() });
    const key = shown && logKey(shown);
    if (state.key === key && (!renew || key === undefined)) return;
    state.key = key;
    const conversation: HouseConversationViewRequest["conversation"] = shown === undefined ? null :
      shown.kind === "room" ? { kind: "room", room_id: shown.id } :
      shown.kind === "dm" ? { kind: "dm", agent_id: shown.id } : { kind: "outing" };
    state.pending = state.pending.then(async () => {
      if (this.snapshot.line !== line) return;
      try {
        await this.api.view({ conversation }, line.connection);
      } catch (error) {
        if (error instanceof Unauthorized && this.snapshot.line === line) this.signedOut();
      }
    });
  }

  async enter(room: string): Promise<void> {
    const { line } = this.snapshot;
    if (line.kind !== "open") {
      this.set({ notice: { kind: "enter-failed", room } });
      return;
    }
    this.dismiss();
    const companions = this.snapshot.house?.location_sharing?.outing?.companions ?? [];
    const asked = this.floors;
    try {
      const house = await this.api.enter(room, line.connection);
      if (asked === this.floors) this.setHouse(house);
      const entered = house.rooms.find(({ id }) => id === room);
      if (entered?.capacity != null && entered.occupants.length >= entered.capacity) {
        const agents = house.away.filter(({ kind, id }) => kind === "agent" && companions.includes(id));
        if (agents.length) this.set({ notice: { kind: "companions-left-out", room, agents } });
      }
    } catch (error) {
      if (error instanceof Unauthorized) {
        this.signedOut();
        return;
      }
      this.connectionLost(error, line.connection);
      const kind = error instanceof Refused && error.code === "room is full" ? "full" : "enter-failed";
      this.set({ notice: { kind, room } });
    }
  }

  async leave(): Promise<void> {
    const { line } = this.snapshot;
    if (line.kind !== "open") return;
    try {
      await this.api.leave(line.connection);
    } catch (error) {
      this.failed(error, line.connection);
    }
  }

  async say(conversation: Conversation, speech: HouseSpeech): Promise<Said> {
    const { line, house } = this.snapshot;
    if (line.kind !== "open") return "refused";
    if (conversation.kind === "room") {
      if (conversation.id !== myRoom(this.snapshot)) return "refused";
    } else if (conversation.kind === "outing") {
      const outing = myOuting(house);
      if (!outing?.open || outing.owner_id !== conversation.id) return "refused";
    } else {
      const availability = directWith(house, conversation.id);
      if (availability?.outing) return "agent-in-outing";
      if (availability?.send !== "ready") return availability?.send ?? "refused";
    }
    try {
      const { id, not_delivered } = await this.api.say(conversation, speech, line.connection);
      if (not_delivered.length > 0) this.set({ undelivered: new Map(this.snapshot.undelivered).set(id, not_delivered) });
      return "sent";
    } catch (error) {
      if (error instanceof Unauthorized) this.signedOut();
      else this.connectionLost(error, line.connection);
      if (error instanceof Refused) {
        if (error.code === "agent-in-room") return "in-room";
        if (error.code === "agent-in-outing") return error.code;
        if (error.code === "deployment-unsupported") return error.code;
        if (error.status === 413 && speech.images?.length) return "invalid-images";
        if (error.status < 500) return "refused";
      }
      return error instanceof Unauthorized ? "refused" : "unknown";
    }
  }

  readonly react = (speech: Speech, emoji: string, added?: boolean): void => {
    const { house, line, logs, reactionEdits } = this.snapshot;
    if (line.kind !== "open" || !house) return;
    const conversation = conversationOf(speech);
    const current = logs.get(logKey(conversation))?.events.find(({ id }) => id === speech.id);
    if (current?.kind !== "speech" || current.reactionsStale || current.reactions === undefined) return;
    const visible = shownReactions(current.reactions, reactionEdits.get(speech.id), house.you);
    const mine = visible.some((group) => group.emoji === emoji && group.mine);
    const wanted = added ?? !mine;
    if (wanted === mine || (wanted && visible.filter((group) => group.mine).length >= HOUSE_REACTION_LIMIT_PER_USER)) return;
    let operations = this.reactions.get(speech.id);
    if (!operations) this.reactions.set(speech.id, operations = new Map());
    const pending = operations.get(emoji);
    if (pending && pending.awaiting === undefined) {
      pending.wanted = wanted;
      pending.connection = line.connection;
      this.publishReactions(speech.id);
      return;
    }
    clearTimeout(pending?.awaiting);
    const operation: ReactionOperation = {
      wanted, sent: wanted, connection: line.connection, echoed: false,
      unseenOpposite: pending?.connection === line.connection,
    };
    operations.set(emoji, operation);
    this.publishReactions(speech.id);
    void this.sendReaction(conversation, speech.id, emoji, operation);
  };

  readonly dismissReaction = (id: string): void => this.publishReactions(id);

  private publishReactions(id: string, failure?: ReactionFailure): void {
    const desired = new Map<string, boolean>();
    const line = this.snapshot.line;
    for (const [emoji, operation] of this.reactions.get(id) ?? []) {
      if (line.kind !== "open" || operation.connection === line.connection) desired.set(emoji, operation.wanted);
    }
    const reactionEdits = new Map(this.snapshot.reactionEdits);
    if (desired.size || failure) reactionEdits.set(id, { desired, ...(failure && { failure }) });
    else reactionEdits.delete(id);
    this.set({ reactionEdits });
  }

  private removeReactionOperation(id: string, emoji: string): void {
    const operations = this.reactions.get(id);
    clearTimeout(operations?.get(emoji)?.awaiting);
    operations?.delete(emoji);
    if (!operations?.size) this.reactions.delete(id);
  }

  private clearReactionOperations(): void {
    for (const operations of this.reactions.values()) {
      for (const operation of operations.values()) clearTimeout(operation.awaiting);
    }
    this.reactions.clear();
  }

  private async sendReaction(conversation: Conversation, id: string, emoji: string, operation: ReactionOperation): Promise<void> {
    for (;;) {
      const { line } = this.snapshot;
      const { wanted: added, connection } = operation;
      if (line.kind !== "open" || line.connection !== connection) {
        this.removeReactionOperation(id, emoji);
        this.publishReactions(id, { emoji, added, reason: "offline" });
        return;
      }
      operation.sent = added;
      operation.echoed = false;
      let failure: ReactionFailure | undefined;
      try {
        await this.withPersonSession(() => this.api.react(conversation, id, emoji, added));
        if (added) recordEmoji(emoji);
      } catch (error) {
        const reason = error instanceof Refused && error.code === "reaction-limit" ? "limit"
          : error instanceof Refused && error.status === 404 ? "gone" : "failed";
        failure = { emoji, added, reason };
      }
      if (this.reactions.get(id)?.get(emoji) !== operation) return;
      if (operation.wanted !== added || operation.connection !== connection) {
        operation.unseenOpposite = !failure && !operation.echoed && operation.connection === connection;
        continue;
      }
      const event = this.snapshot.logs.get(logKey(conversation))?.events.find((event) => event.id === id);
      const mine = event?.kind === "speech" && (event.reactions?.some((group) => group.emoji === emoji && group.mine) ?? false);
      const reconnected = this.snapshot.line.kind === "open" && this.snapshot.line.connection !== connection;
      if (failure || reconnected || operation.echoed || (!operation.unseenOpposite && mine === added)) this.removeReactionOperation(id, emoji);
      // A no-op returns 204 too, but has no stream echo. Do not mask the house's state indefinitely.
      else operation.awaiting = setTimeout(() => {
        this.removeReactionOperation(id, emoji);
        this.publishReactions(id, this.snapshot.reactionEdits.get(id)?.failure);
      }, REACTION_ECHO_MS);
      this.publishReactions(id, failure ?? this.snapshot.reactionEdits.get(id)?.failure);
      return;
    }
  }

  async older(conversation: Conversation): Promise<void> {
    const key = logKey(conversation);
    const log = this.snapshot.logs.get(key);
    if (log?.before === undefined) return;
    const { before, sync } = log;
    const line = this.snapshot.line;
    try {
      const page = await this.api.history(conversation, before);
      if (this.snapshot.line !== line) return;
      this.updateLog(key, (now) => (now.before === before && now.sync?.connection === sync?.connection ? withOlder(now, page.events, page.before) : now));
    } catch (error) {
      this.failed(error);
    }
  }

  readonly markRead = async (event: ConversationEvent, connection: string): Promise<void> => {
    const { line } = this.snapshot;
    if (line.kind !== "open" || line.connection !== connection) return;
    const conversation = conversationOf(event);
    const key = logKey(conversation);
    const log = this.snapshot.logs.get(key);
    if (log?.sync?.connection !== connection || log.sync.phase !== "caught-up") return;
    const last = this.reads.get(key);
    if (last && last.seq >= event.seq && (last.pending === undefined || last.pending === connection)) return;
    const pending = { seq: event.seq, pending: connection };
    this.reads.set(key, pending);
    try {
      await this.api.read(conversation, { through: event.id });
      if (this.reads.get(key) === pending) this.reads.set(key, { seq: event.seq });
    } catch (error) {
      if (this.reads.get(key) !== pending) return;
      this.reads.delete(key);
      if (error instanceof Unauthorized && this.snapshot.line === line) this.signedOut();
    }
  };

  dismiss(): void {
    this.set({ notice: undefined });
  }

  readonly locationReads = (): ReturnType<Api["locationReads"]> => this.withPersonSession(() => this.api.locationReads());

  async setCompanion(id: string, together: boolean): Promise<CompanionChange> {
    try {
      await this.withPersonSession(() => this.api.setCompanion(id, together));
      return "done";
    } catch (error) {
      if (error instanceof Refused && (error.code === "not-away" || error.code === "deployment-unsupported")) return error.code;
      return "failed";
    }
  }

  readonly wake = (id: string, body: Parameters<Api["wake"]>[1]): ReturnType<Api["wake"]> =>
    this.withPersonSession(() => this.api.wake(id, body));

  readonly changePersonStatus = (change: Parameters<Api["changePersonStatus"]>[0]): Promise<void> =>
    this.withPersonSession(() => this.api.changePersonStatus(change));

  readonly stock = (id: string, signal: AbortSignal): ReturnType<Api["stock"]> =>
    this.withPersonSession(() => this.api.stock(id, signal));

  readonly changeStock = (id: string, change: Parameters<Api["changeStock"]>[1]): ReturnType<Api["changeStock"]> =>
    this.withPersonSession(() => this.api.changeStock(id, change));

  devices(): ReturnType<Api["devices"]> {
    return this.withPersonSession(() => this.api.devices());
  }

  revokeDevice(id: string): Promise<void> {
    return this.withPersonSession(() => this.api.revokeDevice(id));
  }

  /** Signs out once the house ended the session. When it did not, or cannot say, the person stays signed in and is told. */
  async logout(): Promise<void> {
    try {
      await this.api.logout();
    } catch {
      try {
        await this.api.house();
        this.set({ notice: { kind: "logout-unconfirmed" } });
        return;
      } catch (error) {
        if (!(error instanceof Unauthorized)) {
          this.set({ notice: { kind: "logout-unconfirmed" } });
          return;
        }
      }
    }
    this.signedOut();
  }

  private connect(outfitEvents = true): void {
    this.opens += 1;
    this.closeSource();
    this.set({ line: { kind: "connecting" } });
    const source = this.open(outfitEvents ? OUTFIT_STREAM : "/api/stream");
    this.source = source;

    source.addEventListener("ready", (message) => {
      if (source !== this.source) return;
      const ready = JSON.parse((message as MessageEvent<string>).data) as HouseStreamEventsWithOutfit["ready"];
      this.refusals = 0;
      this.floors += 1;
      const logs = new Map([...this.snapshot.logs].map(([key, log]) => [key, resetReactions(log)]));
      for (const [id, operations] of this.reactions) {
        for (const [emoji, operation] of operations) if (operation.awaiting !== undefined) this.removeReactionOperation(id, emoji);
      }
      const reactionEdits = new Map<string, ReactionEdits>();
      for (const [id, { failure }] of this.snapshot.reactionEdits) {
        if (failure) reactionEdits.set(id, { desired: new Map(), failure });
      }
      this.setHouse(ready.house, { signedIn: true, line: { kind: "open", connection: ready.connection }, logs, reactionEdits });
    });
    source.addEventListener("house", (message) => {
      if (source !== this.source) return;
      this.floors += 1;
      this.setHouse(JSON.parse((message as MessageEvent<string>).data) as HousePersonView);
    });
    source.addEventListener("room", (message) => {
      const { line } = this.snapshot;
      if (source !== this.source || line.kind !== "open") return;
      const event = JSON.parse((message as MessageEvent<string>).data) as HouseStreamEventsWithOutfit["room"];
      this.updateLog(event.room.id, (log) => withEvent(log, event, line.connection));
    });
    source.addEventListener("dm", (message) => {
      const { house, line } = this.snapshot;
      if (source !== this.source || line.kind !== "open") return;
      const event = JSON.parse((message as MessageEvent<string>).data) as HouseStreamEventsWithOutfit["dm"];
      const agent = event.dm.agent_id;
      if (event.dm.owner_id !== house?.you.id || !directWith(house, agent)) return;
      this.updateLog(logKey({ kind: "dm", id: agent }), (log) => withEvent(log, event, line.connection));
    });
    source.addEventListener("outing", (message) => {
      const { house, line } = this.snapshot;
      if (source !== this.source || line.kind !== "open") return;
      const event = JSON.parse((message as MessageEvent<string>).data) as HouseStreamEventsWithOutfit["outing"];
      if (event.outing.owner_id !== house?.you.id) return;
      this.updateLog(logKey({ kind: "outing", id: event.outing.owner_id }), (log) => withEvent(log, event, line.connection));
    });
    source.addEventListener("reaction", (message) => {
      const { house, line, logs } = this.snapshot;
      if (source !== this.source || line.kind !== "open" || !house) return;
      const event = JSON.parse((message as MessageEvent<string>).data) as HouseStreamEventsWithOutfit["reaction"];
      const ref = event.conversation;
      const key = ref.kind === "room" ? ref.room_id
        : ref.kind === "dm" && directWith(house, ref.agent_id) ? logKey({ kind: "dm", id: ref.agent_id })
        : ref.kind === "outing" && myOuting(house) ? logKey({ kind: "outing", id: house.you.id }) : undefined;
      if (key === undefined) return;
      const log = logs.get(key) ?? EMPTY_LOG;
      const next = withReaction(log, event);
      if (next === log) return;
      let settled = false;
      for (const [emoji, operation] of this.reactions.get(event.id) ?? []) {
        if (operation.connection !== line.connection) continue;
        if (operation.sent !== event.reactions.some((group) => group.emoji === emoji && group.mine)) {
          operation.unseenOpposite = false;
          continue;
        }
        if (operation.unseenOpposite) continue;
        operation.echoed = true;
        if (operation.awaiting !== undefined) {
          this.removeReactionOperation(event.id, emoji);
          settled = true;
        }
      }
      this.set({ logs: new Map(logs).set(key, next) });
      if (settled) this.publishReactions(event.id, this.snapshot.reactionEdits.get(event.id)?.failure);
    });
    source.addEventListener("error", () => {
      if (source !== this.source) return;
      if (source.readyState === CLOSED) void this.refused(false, outfitEvents);
      else this.set({ line: { kind: "down" } });
    });
  }

  /**
   * The house did not answer the stream with 200. No stream is opened before
   * the house said that the session is good: an answer that is not one about
   * the session is asked for again.
   */
  private async refused(immediately = false, checkOutfitStream = false): Promise<void> {
    const opened = ++this.opens;
    this.closeSource();
    this.set({ line: { kind: "refused" } });
    for (;;) {
      try {
        const house = await this.api.house();
        if (opened !== this.opens) return;
        this.set({ signedIn: true });
        this.setHouse(house);
        break;
      } catch (error) {
        if (opened !== this.opens) return;
        if (error instanceof Unauthorized) {
          this.signedOut();
          return;
        }
      }
      await this.wait(backoff(this.refusals++));
      if (opened !== this.opens) return;
    }
    if (!immediately) await this.wait(backoff(this.refusals++));
    if (opened !== this.opens) return;
    const rejectsOutfits = checkOutfitStream && await this.api.rejectsOutfitStream();
    if (opened === this.opens) this.connect(!rejectsOutfits);
  }

  private refreshShown(): void {
    const { line } = this.snapshot;
    if (line.kind !== "open") return;
    const room = myRoom(this.snapshot);
    const own: Conversation | undefined = room === undefined ? undefined : { kind: "room", id: room };
    for (const conversation of [own, ...this.viewed]) {
      if (!conversation) continue;
      if (conversation.kind === "dm" && !directWith(this.snapshot.house, conversation.id)) continue;
      if (conversation.kind === "outing" && myOuting(this.snapshot.house)?.owner_id !== conversation.id) continue;
      const key = logKey(conversation);
      const log = this.snapshot.logs.get(key);
      if (log?.sync?.connection === line.connection) continue;
      this.updateLog(key, (now) => ({ ...now, sync: { connection: line.connection, phase: "reading" } }));
      void this.read(conversation, line.connection);
    }
  }

  private async read(conversation: Conversation, connection: string): Promise<void> {
    const key = logKey(conversation);
    const current = () => this.snapshot.line.kind === "open" && this.snapshot.line.connection === connection && this.snapshot.logs.get(key)?.sync?.connection === connection;
    const oldestSpeech = this.snapshot.logs.get(key)?.refreshReactionsThrough;
    let before: string | undefined;
    for (let tries = 0; current(); ) {
      try {
        const page = await this.api.history(conversation, before);
        if (!current()) return;
        const log = this.snapshot.logs.get(key)!;
        const reached = reachOf(log);
        const reach = reached === undefined ? oldestSpeech : Math.min(reached, oldestSpeech ?? reached);
        const lowest = page.events.at(-1)?.seq;
        before = page.before;
        const more = before !== undefined && reach !== undefined && lowest !== undefined && lowest > reach;
        this.updateLog(key, (now) => {
          const merged = withPage(now, page.events);
          return more ? merged : caughtUp(merged, before, connection);
        });
        if (!more) return;
        tries = 0;
      } catch (error) {
        if (!current()) return;
        if (error instanceof Unauthorized) {
          this.signedOut();
          return;
        }
        if (conversation.kind !== "room" && error instanceof Refused && error.status === 404) {
          this.updateLog(key, () => ({ ...EMPTY_LOG, sync: { connection, phase: "unavailable" } }));
          return;
        }
        await this.wait(backoff(tries++));
      }
    }
  }

  private setHouse(house: HousePersonView, change?: Partial<Snapshot>): void {
    const removed = this.snapshot.house?.direct.filter(({ agent_id }) => !directWith(house, agent_id)) ?? [];
    let logs = change?.logs ?? this.snapshot.logs;
    if (removed.length > 0) {
      const remaining = new Map(logs);
      for (const { agent_id: id } of removed) {
        const key = logKey({ kind: "dm", id });
        remaining.delete(key);
        this.reads.delete(key);
      }
      logs = remaining;
    }
    this.set({ ...change, logs, house });
    this.refreshShown();
  }

  private updateLog(key: string, change: (log: ConversationLog) => ConversationLog): void {
    const log = this.snapshot.logs.get(key) ?? EMPTY_LOG;
    const changed = change(log);
    if (changed !== log) this.set({ logs: new Map(this.snapshot.logs).set(key, changed) });
  }

  private failed(error: unknown, connection?: string): void {
    if (error instanceof Unauthorized) this.signedOut();
    else if (!this.connectionLost(error, connection)) this.set({ notice: { kind: "failed" } });
  }

  /**
   * Whether the house refused because it no longer knows the connection the
   * request carried. The stream is opened again only if that connection is
   * still the one in use: a line that dropped or was refused since is being
   * seen to already.
   */
  private connectionLost(error: unknown, connection: string | undefined): boolean {
    if (!(error instanceof Refused) || error.code !== "connection-required") return false;
    const { line } = this.snapshot;
    if (line.kind === "open" && line.connection === connection) this.connect();
    return true;
  }

  private async withPersonSession<T>(request: () => Promise<T>): Promise<T> {
    try {
      return await request();
    } catch (error) {
      if (error instanceof Unauthorized) this.signedOut();
      throw error;
    }
  }

  private signedOut(): void {
    this.opens += 1;
    this.closeSource();
    this.reads.clear();
    this.clearReactionOperations();
    this.snapshot = { ...INITIAL, signedIn: false };
    this.emit();
  }

  private closeSource(): void {
    this.source?.close();
    this.source = undefined;
  }

  private set(change: Partial<Snapshot>): void {
    this.snapshot = { ...this.snapshot, ...change };
    this.emit();
  }

  private emit(): void {
    for (const listener of this.listeners) listener();
  }
}
