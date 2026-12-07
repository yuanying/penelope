import {
  type HouseActor, type HouseEnterResult, type HouseLocationFix, type HousePersonStatus, type HouseReactRequest, type HouseReactResult,
  type HouseReply, type HouseReplyResult, type HouseResident, type HouseView, timeIn,
} from "@penelope/contract";

const USAGE = `Usage:
  house status
  house locate
  house enter <room-id>
  house leave`;
const ROOM_ID = /^[a-z0-9_-][a-z0-9._-]{0,127}$/;

type Command = { kind: "status" | "leave" | "locate" } | { kind: "enter"; room: string };

function commandOf([kind, room, extra]: readonly string[]): Command | string {
  if (kind === "status" || kind === "leave" || kind === "locate") return room === undefined ? { kind } : `${kind} takes no arguments`;
  if (kind !== "enter") return "expected status, locate, enter, or leave; see house --help";
  if (!room || !ROOM_ID.test(room)) return "use a room ID shown by house status, not a display name";
  return extra === undefined ? { kind, room } : "enter takes only a room ID";
}

export type HouseConnection = { origin: URL; token: string };

export function houseConnection(env: Readonly<Record<string, string | undefined>>): HouseConnection | undefined {
  const origin = originOf(env.HOUSE_URL);
  const token = env.HOUSE_TOKEN;
  if (origin && token && /^[a-zA-Z0-9._~+/-]+=*$/.test(token)) return { origin, token };
}

export class HouseClient {
  private readonly connection: HouseConnection;
  private readonly fetch: typeof fetch | undefined;

  constructor(connection: HouseConnection, request?: typeof fetch) {
    this.connection = connection;
    this.fetch = request;
  }

  /** Calls `/v1/agent/<path>` of the house's API for agents. */
  request(
    method: "GET" | "POST" | "PUT" | "DELETE", path: string,
    { body, signal, redirect = "manual" }: { body?: string | undefined; signal?: AbortSignal; redirect?: "manual" | "error" } = {},
  ): Promise<Response> {
    return (this.fetch ?? fetch)(new URL(`/v1/agent/${path}`, this.connection.origin), {
      method,
      headers: { authorization: `Bearer ${this.connection.token}`, ...(body === undefined ? {} : { "content-type": "application/json" }) },
      ...(body === undefined ? {} : { body }),
      redirect,
      ...(signal ? { signal } : {}),
    });
  }
}

const within = (ms: number, signal?: AbortSignal) => signal ? AbortSignal.any([signal, AbortSignal.timeout(ms)]) : AbortSignal.timeout(ms);

function originOf(raw: string | undefined): URL | undefined {
  const url = raw && URL.parse(raw);
  if (!url || url.username || url.password || url.pathname !== "/" || url.search || url.hash) return;
  if (url.protocol === "https:" || (url.protocol === "http:" && ["127.0.0.1", "[::1]"].includes(url.hostname))) return url;
}

const line = (text: string) => text.replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]+/g, " ");
const residentLabel = (resident: HouseActor) => `${line(resident.name)} (${line(resident.id)})`;

type TimeLine = (value: string) => string;

function residentLine(resident: HouseResident, timeLine: TimeLine): string {
  const label = `  ${residentLabel(resident)}`;
  if (!resident.status) return resident.kind === "agent" ? `${label}: status unavailable` : label;
  const { sleep, mood } = resident.status;
  const state = sleep.state === "awake" ? "awake" : sleep.state === "falling_asleep"
    ? `falling asleep, wakes at ${timeLine(sleep.wake_at)}` : `asleep until ${timeLine(sleep.wake_at)}`;
  return `${label}: ${state}${mood === null ? "" : `, mood: ${line(mood)}`}`;
}

function personStatusLines(name: string, { sleep, note }: HousePersonStatus, now: number, timeLine: TimeLine): string[] {
  const lines: string[] = [];
  if (sleep) {
    const wake = sleep.state === "asleep" ? sleep.wake_at : undefined;
    const plan = wake ? ` (${Date.parse(wake) <= now ? "past planned wake time" : "wake planned at"} ${timeLine(wake)})` : "";
    lines.push(`    ${name} is ${line(sleep.state)} since ${timeLine(sleep.since)}${plan}`);
  }
  if (note) lines.push(`    ${name}'s status note (written ${timeLine(note.written_at)}): ${line(JSON.stringify(note.text))}`);
  return lines;
}

function describe({ name, you, owner, rooms, away, owner_outing, person_statuses }: HouseView, timeLine: TimeLine): string {
  const now = Date.now();
  const personLines = (resident: HouseActor) => {
    if (resident.kind !== "person" || !person_statuses || !Object.hasOwn(person_statuses, resident.id)) return [];
    const status = person_statuses[resident.id];
    return status ? personStatusLines(line(resident.name), status, now, timeLine) : [];
  };
  const ownerName = line(away.find(({ id, kind }) => id === owner && kind === "person")?.name ?? owner ?? "Your owner");
  const location = owner_outing?.location;
  const companions = owner_outing?.companions ?? [];
  const together = companions.includes(you);
  const who = together ? `You are with ${ownerName}` : `${ownerName} is`;
  const outing = location ? `${who} at ${line(location.place)} (measured ${timeLine(location.measured_at)})` :
    together ? `${who} (location unknown)` : `${ownerName}'s location is unknown`;
  return [
    `${line(name)} (you: ${line(you)})`,
    ...(owner == null ? [] : [`Owner: ${line(owner)}`]),
    ...(owner_outing ? [outing] : []),
    ...companions.filter((id) => id !== you).map((id) => `${line(away.find((resident) => resident.id === id)?.name ?? id)} is with ${ownerName}`),
    ...(together ? ["Replies go to the outing conversation."] : []),
    ...rooms.flatMap((room) => [
      `${line(room.name)} (${line(room.id)})${room.capacity === null ? "" : ` [${room.occupants.length}/${room.capacity}]`}: ${line(room.description)}`,
      ...(room.occupants.length ? room.occupants.flatMap((resident) => [residentLine(resident, timeLine), ...personLines(resident)]) : ["  (none)"]),
    ]),
    "Away:", ...(away.length ? away.flatMap((resident) => [`  ${residentLabel(resident)}`, ...personLines(resident)]) : ["  (none)"]),
  ].join("\n");
}

function refusal(status: number, kind: Command["kind"]): string {
  if (status === 401 || status === 403) return "caller authentication was rejected";
  if (status === 409 && kind === "enter") return "the room is full";
  if (status === 404 && kind === "enter") return "the room was not found";
  if (status === 404 && kind === "locate") return "the owner's location is unavailable";
  return "the house did not accept the request";
}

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
  if (!result || typeof result.id !== "string" || !result.id || !validDestination ||
    !Array.isArray(result.not_delivered) || !result.not_delivered.every((actor) => typeof actor?.id === "string" && typeof actor.name === "string")) {
    throw new Error(`The house returned an invalid reply confirmation; ${unconfirmed}.`);
  }
  return result;
}

export function describeHouseReply({ id, destination, absent_to, ignored_to, not_delivered }: HouseReplyResult): string {
  const confirmation = destination.kind === "room" ? `Sent to ${line(destination.room.name)} (${line(destination.room.id)}), id ${line(id)}.` :
    destination.kind === "outing" ? `Sent, id ${line(id)}.\nDestination: outing conversation` :
      `Sent to your owner (${line(destination.dm.owner_id)}) in a direct conversation, id ${line(id)}.`;
  return [
    confirmation,
    ...(absent_to?.length ? [`Not in the ${destination.kind === "outing" ? "outing" : "room"}: ${absent_to.map(line).join(", ")}`] : []),
    ...(destination.kind === "dm" && ignored_to !== undefined ? [`Ignored to: ${JSON.stringify(ignored_to)}`] : []),
    ...(not_delivered.length ? [`Not delivered (not awake): ${not_delivered.map(residentLabel).join(", ")}`] : []),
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

const success = (text: string) => ({ code: 0, stdout: `${text}\n`, stderr: "" });
const fail = (text: string, code = 1) => ({ code, stdout: "", stderr: `house: ${text}\n` });

export async function runHouse(args: readonly string[], env: Readonly<Record<string, string | undefined>>, request?: typeof fetch) {
  if (args.length === 1 && args[0] === "--help") return success(USAGE);
  const command = commandOf(args);
  if (typeof command === "string") return fail(command, 2);
  const connection = houseConnection(env);
  if (!connection) return fail("set HOUSE_URL and HOUSE_TOKEN in the deployment", 2);
  const path = command.kind === "enter" ? `rooms/${command.room}/enter` : command.kind === "status" ? "house" : command.kind === "leave" ? "room" : "locate";
  const method = command.kind === "status" ? "GET" : command.kind === "leave" ? "DELETE" : "POST";
  const signal = AbortSignal.timeout(10_000);
  let response: Response;
  try {
    response = await new HouseClient(connection, request).request(method, path, { signal });
  } catch {
    return fail(signal.aborted ? "request timed out" : "could not confirm the request with the house");
  }
  if (response.status !== (command.kind === "leave" ? 204 : 200)) {
    await response.body?.cancel().catch(() => {});
    return fail(`HTTP ${response.status}: ${refusal(response.status, command.kind)}`);
  }
  try {
    const localTime = timeIn();
    const timeLine = (value: string) => line(localTime(value));
    switch (command.kind) {
      case "status": return success(describe(await response.json() as HouseView, timeLine));
      case "locate": {
        const { latitude, longitude, accuracy_m, measured_at } = await response.json() as HouseLocationFix;
        if (!Number.isFinite(latitude) || Math.abs(latitude) > 90 || !Number.isFinite(longitude) || Math.abs(longitude) > 180 ||
          !Number.isFinite(accuracy_m) || accuracy_m < 0 || typeof measured_at !== "string" || !Number.isFinite(Date.parse(measured_at))) {
          return fail("the house returned an invalid response");
        }
        return success(`Owner location: ${latitude}, ${longitude} (accuracy ${accuracy_m} m, measured ${timeLine(measured_at)})`);
      }
      case "enter": {
        const { occupants } = await response.json() as HouseEnterResult;
        return success([`Entered ${command.room}. Occupants:`, ...(occupants.length ? occupants.map((resident) => residentLine(resident, timeLine)) : ["  (none)"])].join("\n"));
      }
      case "leave": return success("You are outside the rooms.");
    }
  } catch {
    return fail(signal.aborted ? "request timed out" : "the house returned an invalid response");
  }
}

if (import.meta.main) {
  const result = await runHouse(process.argv.slice(2), process.env);
  process.stdout.write(result.stdout);
  process.stderr.write(result.stderr);
  process.exitCode = result.code;
}
