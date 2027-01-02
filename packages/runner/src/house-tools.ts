import { type DeliveredEvent, type HouseDirectMessageResult, type HouseReactRequest, type HouseReactResult, type HouseReply, type HouseReplyResult, isUuid } from "@penelope/contract";
import { displayLine as line, HouseClient, type HouseConnection, houseResidentLabel } from "@penelope/sandbox-client";

const within = (ms: number, signal?: AbortSignal) => signal ? AbortSignal.any([signal, AbortSignal.timeout(ms)]) : AbortSignal.timeout(ms);

/** Keep only recent seq-to-UUID pairs, not the conversations, across daytime sessions. */
export class ReactionTargets {
  private readonly speeches = new Map<number, string>();

  remember(events: readonly DeliveredEvent[]): void {
    for (const { source, seq, payload } of events) {
      if (source !== "house" || !payload || typeof payload !== "object" || !("kind" in payload)) continue;
      const speech = payload.kind === "reaction" && "target" in payload ? payload.target :
        payload.kind === "speech" ? payload : undefined;
      if (!speech || typeof speech !== "object" || !("id" in speech) || !isUuid(speech.id)) continue;
      this.speeches.set(seq, speech.id);
      if (this.speeches.size > 4096) this.speeches.delete(this.speeches.keys().next().value!);
    }
  }

  resolve(id: string | number): string {
    if (typeof id === "number" || /^\d+$/.test(id)) {
      const seq = Number(id);
      const speech = Number.isSafeInteger(seq) && this.speeches.get(seq);
      if (speech) return speech;
    } else if (isUuid(id)) return id;
    throw new Error("Use a recent house speech or reaction event seq, or a speech UUID from reply or dm.");
  }
}

export async function movedOut(connection: HouseConnection, signal: AbortSignal): Promise<boolean> {
  try {
    const response = await new HouseClient(connection).request("GET", "house", { signal: within(2_000, signal) });
    if (!response.ok) {
      await response.body?.cancel();
      return false;
    }
    const view: unknown = await response.json();
    return view !== null && typeof view === "object" && "resident" in view && view.resident === false;
  } catch {
    return false;
  }
}

async function houseErrorReason(response: Response): Promise<string> {
  const body: unknown = await response.json().catch(() => undefined);
  if (!body || typeof body !== "object" || !("error" in body) || typeof body.error !== "string") return "";
  return line(body.error).trim().slice(0, 240);
}

export class UnconfirmedHouseAction extends Error {}

export async function postHouseSpeech(house: HouseClient, tool: "reply" | "dm", speech: HouseReply, signal?: AbortSignal) {
  const unconfirmed = "the speech may already have been recorded";
  const response = await house.request("POST", tool, { body: JSON.stringify(speech), signal: within(speech.images?.length ? 60_000 : 10_000, signal) })
    .catch(() => { throw new UnconfirmedHouseAction(`Could not confirm the ${tool} with the house; ${unconfirmed}.`); });

  if (response.status !== 200) {
    if (response.status >= 500 || response.ok) {
      await response.body?.cancel().catch(() => {});
      throw new UnconfirmedHouseAction(`Reply not confirmed (house HTTP ${response.status}); ${unconfirmed}.`);
    }
    const reason = await houseErrorReason(response);
    if (tool === "reply" && response.status === 409 && reason === "not-in-a-conversation") {
      throw new Error("Not sent: you are not in a room or an outing with your owner. Use dm to talk to your owner.");
    }
    throw new Error(`Not sent (house HTTP ${response.status})${reason ? ": " + reason : ""}.`);
  }

  const result = await response.json().catch(() => undefined) as HouseReplyResult | HouseDirectMessageResult | undefined;
  if (typeof result?.id === "string" && result.id.trim()) {
    const { id, destination } = result;
    if (tool === "dm" && destination?.kind === "dm" &&
      typeof destination.dm?.owner_id === "string" && destination.dm.owner_id.trim() &&
      typeof destination.dm.agent_id === "string" && destination.dm.agent_id.trim()) {
      return { id, description: `Sent, id ${line(id)}.\nDestination: direct message to ${line(destination.dm.owner_id)}` };
    }
    if (tool === "reply" && "occupants" in result && confirmsReply(result)) {
      return { id, description: describeHouseReply(result) };
    }
  }
  throw new UnconfirmedHouseAction(`The house returned an invalid ${tool} confirmation; ${unconfirmed}.`);
}

function confirmsReply({ destination, absent_to, occupants, not_delivered }: HouseReplyResult): boolean {
  const validDestination = destination?.kind === "room"
    ? typeof destination.room?.id === "string" && typeof destination.room?.name === "string"
    : destination?.kind === "outing" && typeof destination.outing?.owner_id === "string" && destination.outing.owner_id.length > 0;
  return validDestination && Array.isArray(absent_to) && absent_to.every((id) => typeof id === "string") &&
    Array.isArray(occupants) && occupants.every((actor) => typeof actor?.id === "string" && typeof actor.name === "string" &&
      (actor.kind === "agent" || actor.kind === "person")) &&
    Array.isArray(not_delivered) && not_delivered.every((actor) => typeof actor?.id === "string" && typeof actor.name === "string");
}

function describeHouseReply({ id, destination, absent_to, not_delivered, occupants }: HouseReplyResult): string {
  const place = destination.kind === "outing" ? "outing" : "room";
  const present = occupants.filter(({ id }) => !not_delivered.some((actor) => actor.id === id));
  const presence = present.length ? `Here now: ${present.map(houseResidentLabel).join(", ")}` :
    occupants.length === 0 ? `No one else is in the ${place}` : undefined;
  const confirmation = destination.kind === "room" ? `Sent to ${line(destination.room.name)} (${line(destination.room.id)}), id ${line(id)}.` :
    `Sent, id ${line(id)}.\nDestination: outing conversation`;
  return [
    confirmation,
    ...(presence ? [presence] : []),
    ...(absent_to.length ? [`Not in the ${place}: ${absent_to.map((id) => line(id)).join(", ")}`] : []),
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

export async function reactInHouse(house: HouseClient, reaction: HouseReactRequest, signal?: AbortSignal): Promise<string | undefined> {
  const response = await house.request("POST", "react", { body: JSON.stringify(reaction), signal: within(10_000, signal) }).catch(() => undefined);
  if (!response) return;
  if (response.status !== 200) {
    if (response.status < 400 || response.status >= 500) {
      await response.body?.cancel().catch(() => {});
      throw new UnconfirmedHouseAction(`Could not confirm the reaction (house HTTP ${response.status}).`);
    }
    const reason = await houseErrorReason(response);
    throw new Error(`Reaction not applied (house HTTP ${response.status})${reason ? ": " + reason : ""}.`);
  }

  const result: unknown = await response.json().catch(() => undefined);
  if (!confirmsHouseReaction(result, reaction)) return;
  const emoji = `:${line(result.emoji)}:`;
  const id = line(result.id);
  if (result.added) return result.changed ? `Added ${emoji} to ${id}.` : `${emoji} was already present on ${id}.`;
  return result.changed ? `Removed ${emoji} from ${id}.` : `${emoji} was already absent from ${id}.`;
}
