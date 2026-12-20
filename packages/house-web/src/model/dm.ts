import type { HouseAgentIdentity, HouseDirectAvailability, HousePersonView } from "@penelope/contract";

// Fields from docs/house/people.md, pending the shared contract in I1.
export type DirectContact = HouseDirectAvailability & {
  resident?: boolean;
  paused?: boolean;
  agent?: HouseAgentIdentity;
};
export type ResidenceAction = "leave" | "join" | "stop" | "resume";

export function whereabouts(house: HousePersonView, contact: DirectContact) {
  if (contact.paused) return "停止中";
  if (contact.resident === false) return "家を離れています";
  if (contact.outing) return "あなたと同行中";
  const room = house.rooms.find(({ occupants }) =>
    occupants.some(({ kind, id }) => kind === "agent" && id === contact.agent_id));
  return room ? room.name + "にいます" : "出かけています";
}
