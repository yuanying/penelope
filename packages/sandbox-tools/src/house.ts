import {
  type HouseActor, type HouseEnterResult, type HouseLocationFix, type HousePersonStatus, type HouseResident, type HouseView, timeIn,
} from "@penelope/contract";
import { displayLine as line, HouseClient, houseConnection, houseResidentLabel } from "@penelope/sandbox-client";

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

type TimeLine = (value: string) => string;

function residentLine(resident: HouseResident, timeLine: TimeLine): string {
  const label = `  ${houseResidentLabel(resident)}`;
  if (!resident.status) return resident.kind === "agent" ? `${label}: status unavailable` : label;
  const { sleep, mood, outfit_name } = resident.status;
  const outfit = typeof outfit_name === "string" ? `, outfit: ${line(JSON.stringify(outfit_name))}` : "";
  const state = sleep.state === "awake" ? "awake" : sleep.state === "falling_asleep"
    ? `falling asleep, wakes at ${timeLine(sleep.wake_at)}` : `asleep until ${timeLine(sleep.wake_at)}`;
  return `${label}: ${state}${mood === null ? "" : `, mood: ${line(mood)}`}${outfit}`;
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
    if (resident.kind !== "person" || !Object.hasOwn(person_statuses, resident.id)) return [];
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
    "Away:", ...(away.length ? away.flatMap((resident) => [`  ${houseResidentLabel(resident)}`, ...personLines(resident)]) : ["  (none)"]),
  ].join("\n");
}

function refusal(status: number, kind: Command["kind"]): string {
  if (status === 401 || status === 403) return "caller authentication was rejected";
  if (status === 409 && kind === "enter") return "the room is full";
  if (status === 404 && kind === "enter") return "the room was not found";
  if (status === 404 && kind === "locate") return "the owner's location is unavailable";
  return "the house did not accept the request";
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
