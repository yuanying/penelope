import type { HouseReactRequest, HouseReactResult, HouseReply, HouseReplyResult } from "@penelope/contract";
import { displayLine as line, type HouseClient, houseResidentLabel } from "@penelope/sandbox-client";

const within = (ms: number, signal?: AbortSignal) => signal ? AbortSignal.any([signal, AbortSignal.timeout(ms)]) : AbortSignal.timeout(ms);

async function houseErrorReason(response: Response): Promise<string> {
  const body: unknown = await response.json().catch(() => undefined);
  if (!body || typeof body !== "object" || !("error" in body) || typeof body.error !== "string") return "";
  const reason = line(body.error).trim().slice(0, 240);
  return reason ? `: ${reason}` : "";
}

export async function postHouseReply(house: HouseClient, speech: HouseReply, signal?: AbortSignal): Promise<HouseReplyResult> {
  const unconfirmed = "the speech may already have been recorded";
  const response = await house.request("POST", "reply", { body: JSON.stringify(speech), signal: within(speech.images?.length ? 60_000 : 10_000, signal) })
    .catch(() => { throw new Error(`Could not confirm the reply with the house; ${unconfirmed}.`); });

  if (response.status !== 200) {
    if (response.status >= 500 || response.ok) {
      await response.body?.cancel().catch(() => {});
      throw new Error(`Reply not confirmed (house HTTP ${response.status}); ${unconfirmed}.`);
    }
    throw new Error(`Not sent (house HTTP ${response.status})${await houseErrorReason(response)}.`);
  }

  const result = await response.json().catch(() => undefined) as HouseReplyResult | undefined;
  const destination = result?.destination;
  const validAddressees = Array.isArray(result?.absent_to) && result.absent_to.every((id) => typeof id === "string");
  const validDestination = destination?.kind === "room"
    ? typeof destination.room?.id === "string" && typeof destination.room?.name === "string" && validAddressees
    : destination?.kind === "outing"
      ? typeof destination.outing?.owner_id === "string" && destination.outing.owner_id.length > 0 && validAddressees
      : destination?.kind === "dm" && typeof destination.dm?.owner_id === "string" && typeof destination.dm?.agent_id === "string";
  const occupants = result?.occupants;
  const validOccupants = occupants === undefined || (destination?.kind !== "dm" && Array.isArray(occupants) &&
    occupants.every((actor) => typeof actor?.id === "string" && typeof actor.name === "string" &&
      (actor.kind === "agent" || actor.kind === "person")));
  if (!result || typeof result.id !== "string" || !result.id || !validDestination || !validOccupants ||
    !Array.isArray(result.not_delivered) || !result.not_delivered.every((actor) => typeof actor?.id === "string" && typeof actor.name === "string")) {
    throw new Error(`The house returned an invalid reply confirmation; ${unconfirmed}.`);
  }
  return result;
}

export function describeHouseReply({ id, destination, absent_to, ignored_to, not_delivered, occupants }: HouseReplyResult): string {
  const place = destination.kind === "outing" ? "outing" : "room";
  // compat(until: v0.41.0): houses without reply snapshots do not report presence.
  const present = occupants?.filter(({ id }) => !not_delivered.some((actor) => actor.id === id));
  const presence = present?.length ? `Here now: ${present.map(houseResidentLabel).join(", ")}` :
    occupants?.length === 0 ? `No one else is in the ${place}` : undefined;
  const confirmation = destination.kind === "room" ? `Sent to ${line(destination.room.name)} (${line(destination.room.id)}), id ${line(id)}.` :
    destination.kind === "outing" ? `Sent, id ${line(id)}.\nDestination: outing conversation` :
      `Sent to your owner (${line(destination.dm.owner_id)}) in a direct conversation, id ${line(id)}.`;
  return [
    confirmation,
    ...(presence ? [presence] : []),
    ...(absent_to?.length ? [`Not in the ${place}: ${absent_to.map((id) => line(id)).join(", ")}`] : []),
    ...(destination.kind === "dm" && ignored_to !== undefined ? [`Ignored to: ${JSON.stringify(ignored_to)}`] : []),
    ...(not_delivered.length ? [`Not delivered (not awake): ${not_delivered.map(houseResidentLabel).join(", ")}`] : []),
  ].join("\n");
}

function confirmsHouseReaction(value: unknown, request: HouseReactRequest): value is HouseReactResult {
  return value !== null && typeof value === "object" && !Array.isArray(value) &&
    "id" in value && value.id === request.id && value.id.trim().length > 0 &&
    "emoji" in value && value.emoji === request.emoji && value.emoji.trim().length > 0 &&
    "added" in value && value.added === !request.remove &&
    "changed" in value && typeof value.changed === "boolean";
}

export async function reactInHouse(house: HouseClient, reaction: HouseReactRequest, signal?: AbortSignal): Promise<string> {
  const unconfirmed = "Could not confirm the reaction with the house.";
  const response = await house.request("POST", "react", { body: JSON.stringify(reaction), signal: within(10_000, signal) }).catch(() => undefined);
  if (!response) return unconfirmed;
  if (response.status !== 200) {
    if (response.status < 400 || response.status >= 500) {
      await response.body?.cancel().catch(() => {});
      throw new Error(`Could not confirm the reaction (house HTTP ${response.status}).`);
    }
    throw new Error(`Reaction not applied (house HTTP ${response.status})${await houseErrorReason(response)}.`);
  }

  const result: unknown = await response.json().catch(() => undefined);
  if (!confirmsHouseReaction(result, reaction)) return unconfirmed;
  const emoji = `:${line(result.emoji)}:`;
  const id = line(result.id);
  if (result.added) return result.changed ? `Added ${emoji} to ${id}.` : `${emoji} was already present on ${id}.`;
  return result.changed ? `Removed ${emoji} from ${id}.` : `${emoji} was already absent from ${id}.`;
}
