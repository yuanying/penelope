import type { HouseDirectAvailability, HousePersonView } from "@penelope/contract";

export type ResidenceAction = "leave" | "join" | "stop" | "resume";

export function whereabouts(house: HousePersonView, contact: HouseDirectAvailability) {
  if (contact.paused) return "停止中";
  if (!contact.resident) return "家を離れています";
  if (contact.outing) return "あなたと同行中";
  const room = house.rooms.find(({ occupants }) =>
    occupants.some(({ kind, id }) => kind === "agent" && id === contact.agent_id));
  return room ? room.name + "にいます" : "出かけています";
}
