// The house's kinds of conversation: a room, a direct conversation between an
// agent and her owner, and the owner's outing (ADR-0075, ADR-0078, ADR-0090).
// An event, a delivery and a reaction name their conversation with one of the
// fields below; this file turns that field into a HouseConversationRef.

import type { HouseDirect, HouseOutingConversation, HouseRoom } from "./common.ts";

/** A conversation as a person names it. A direct conversation or an outing is always the person's own. */
export type HouseConversationRef = { kind: "room"; room_id: string } | { kind: "dm"; agent_id: string } | { kind: "outing" };

/** The field that places an event in its conversation, as in events, deliveries and reactions' deliveries. */
export type HouseConversationField =
  | { room: Pick<HouseRoom, "id"> }
  | { dm: Pick<HouseDirect, "agent_id"> }
  | { outing: HouseOutingConversation };

export function houseConversationOf(event: HouseConversationField): HouseConversationRef {
  if ("room" in event) return { kind: "room", room_id: event.room.id };
  if ("dm" in event) return { kind: "dm", agent_id: event.dm.agent_id };
  return { kind: "outing" };
}

/**
 * One string per conversation in the house, whoever reads it. `you` is the person who names the conversation: her
 * outing is her own, and a direct conversation is with the agent's one owner. A room's ID never starts with `dm.` or
 * `outing.`.
 */
export function houseConversationKey(ref: HouseConversationRef, you: string): string {
  return ref.kind === "room" ? ref.room_id : ref.kind === "dm" ? `dm.${ref.agent_id}` : `outing.${you}`;
}
