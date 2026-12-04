// A conversation's record as the screen holds it: one set of events, each id once,
// in the order of `seq`, their place in the house's record. The stream has
// no replay (docs/house.md, 接続と居場所), so the record is read again on each
// connection. Where an event goes never depends on when it arrived.
import type { HouseReactionState, HouseReactionUpdate, HouseStreamEventsWithOutfit } from "@penelope/contract";

export type Conversation = { kind: "room"; id: string } | { kind: "dm"; id: string } | { kind: "outing"; id: string };
type WireEvent = HouseStreamEventsWithOutfit["room" | "dm" | "outing"];
export type Speech = Extract<WireEvent, { kind: "speech" }> & { reactionsStale?: true; addedByStream?: readonly string[] };
export type ConversationEvent = Exclude<WireEvent, { kind: "speech" }> | Speech;
export const logKey = ({ kind, id }: Conversation): string => kind === "room" ? id : `${kind}.${id}`;
export const conversationOf = (event: ConversationEvent): Conversation => "outing" in event ? { kind: "outing", id: event.outing.owner_id }
  : "dm" in event ? { kind: "dm", id: event.dm.agent_id } : { kind: "room", id: event.room.id };

export type ConversationLog = {
  /** In the order of `seq`. */
  events: readonly ConversationEvent[];
  /** The cursor of the page before the oldest event read from the record; none when the start is held. */
  before: string | undefined;
  /** No gaps up to this seq. Zero for an empty record, undefined before the first reading. */
  whole: number | undefined;
  /** Events below this `seq` came by older pages, asked for by the reader. */
  pagedBelow: number | undefined;
  sync?: { connection: string; phase: "reading" | "caught-up" | "unavailable" };
  earlyReactions?: ReadonlyMap<string, HouseReactionState>;
  refreshReactionsThrough?: number;
};

export const EMPTY_LOG: ConversationLog = { events: [], before: undefined, whole: undefined, pagedBelow: undefined };

function reconcileReactions(event: Speech, current: Speech | undefined, incoming: HouseReactionState | undefined): Speech {
  if (!incoming && current?.reactionsStale) {
    const { reactions: _, reaction_version: __, ...speech } = event;
    return { ...speech, reactionsStale: undefined, addedByStream: undefined };
  }
  const version = current?.reactionsStale ? -1 : current?.reaction_version ?? -1;
  if (!incoming || incoming.reaction_version <= version) {
    return current?.reaction_version !== undefined && event !== current
      ? { ...event, reactions: current.reactions, reaction_version: current.reaction_version, addedByStream: current.addedByStream }
      : event;
  }
  const positions = new Map(current?.reactions?.map(({ emoji }, index) => [emoji, index]));
  const reactions = incoming.reactions.toSorted((a, b) => (positions.get(a.emoji) ?? positions.size) - (positions.get(b.emoji) ?? positions.size));
  return { ...event, reactions, reaction_version: incoming.reaction_version, reactionsStale: undefined, addedByStream: undefined };
}

export function withReaction(log: ConversationLog, update: HouseReactionUpdate): ConversationLog {
  const current = log.events.find(({ id }) => id === update.id);
  if (current?.kind === "speech" && current.seq === update.seq) {
    const event = reconcileReactions(current, current, update);
    if (event === current) return log;
    const known = new Set(current.reactions?.map(({ emoji }) => emoji));
    const added = update.reactions.map(({ emoji }) => emoji).filter((emoji) => !known.has(emoji));
    return { ...log, events: log.events.map((each) => each === current ? { ...event, addedByStream: added } : each) };
  }
  if (current || (log.earlyReactions?.get(update.id)?.reaction_version ?? -1) >= update.reaction_version) return log;
  return { ...log, earlyReactions: new Map(log.earlyReactions).set(update.id, update) };
}

export function resetReactions(log: ConversationLog): ConversationLog {
  return {
    ...log,
    earlyReactions: undefined,
    refreshReactionsThrough: log.refreshReactionsThrough ?? log.events.find((event) => event.kind === "speech" && event.reaction_version !== undefined)?.seq,
    events: log.events.map((event) => {
      if (event.kind !== "speech" || event.reaction_version === undefined) return event;
      return { ...event, reactionsStale: true, addedByStream: undefined };
    }),
  };
}

export function withPage(log: ConversationLog, page: readonly ConversationEvent[]): ConversationLog {
  const events = new Map(log.events.map((event) => [event.id, event]));
  let changed = false;
  let early = log.earlyReactions;
  for (const incoming of page) {
    const current = events.get(incoming.id);
    let event = !current || (deliveryOf(current) === "pending" && (deliveryOf(incoming) === "expired" || deliveryOf(incoming) === "delivered")) ? incoming : current;
    if (event.kind === "speech" && incoming.kind === "speech") {
      event = reconcileReactions(event, current?.kind === "speech" ? current : undefined, incoming.reaction_version === undefined ? undefined : incoming);
      const waiting = early?.get(incoming.id);
      if (waiting) {
        event = reconcileReactions(event, event, waiting);
        const remaining = new Map(early);
        remaining.delete(incoming.id);
        early = remaining;
      }
    }
    if (event !== current) {
      events.set(event.id, event);
      changed = true;
    }
  }
  return changed || early !== log.earlyReactions
    ? { ...log, events: changed ? [...events.values()].sort((a, b) => a.seq - b.seq) : log.events, earlyReactions: early }
    : log;
}

export function withEvent(log: ConversationLog, event: ConversationEvent, connection: string): ConversationLog {
  const merged = withPage(log, [event]);
  if (merged === log) return log;
  const live = log.sync?.connection === connection && log.sync.phase === "caught-up";
  return { ...merged, whole: live ? Math.max(log.whole ?? 0, event.seq) : log.whole };
}

/** A page read with the log's cursor. */
export function withOlder(log: ConversationLog, page: readonly ConversationEvent[], before: string | undefined): ConversationLog {
  return { ...withPage(log, page), before, pagedBelow: log.pagedBelow ?? log.events[0]?.seq };
}

/**
 * How far down a reading of the record has to go before nothing is missing:
 * to where nothing was missing before it, or, before the first reading, to
 * the oldest event held. A reading that stops above that leaves a gap under
 * what it read.
 */
export function reachOf(log: ConversationLog): number | undefined {
  const reached = log.whole ?? log.events[0]?.seq;
  const pending = log.events.find((event) => deliveryOf(event) === "pending");
  return pending && reached !== undefined ? Math.min(pending.seq, reached) : reached;
}

function deliveryOf(event: ConversationEvent) {
  return event.kind === "speech" && "dm" in event ? event.delivery_status : undefined;
}

export function caughtUp(log: ConversationLog, before: string | undefined, connection: string): ConversationLog {
  return {
    ...log,
    // A reading that stopped at what was whole leaves the older cursor as it was. One that went to the start, or
    // the first one, sets it.
    before: log.whole !== undefined && before !== undefined ? log.before : before,
    whole: log.events.at(-1)?.seq ?? 0,
    sync: { connection, phase: "caught-up" },
    refreshReactionsThrough: undefined,
  };
}
