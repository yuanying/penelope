import {
  EXPRESSIONS, HOUSE_APPEARANCE_TEXT_MAX, type HouseActor, type HouseAppearanceContext, type HousePersonSleepRequest,
  type HouseView, isHouseOutfitName, isHousePersonStatusNote, isRfc3339Instant,
} from "@penelope/contract";

import { isObject } from "../plugin.ts";

type Other = HouseAppearanceContext["others"][number];

function personSleep(value: unknown): HousePersonSleepRequest | null | undefined {
  if (value === null) return null;
  if (!isObject(value)) return;
  const { state, wake_at } = value;
  if (state === "awake" && wake_at === undefined) return { state };
  if (state !== "asleep") return;
  if (wake_at === undefined) return { state };
  if (isRfc3339Instant(wake_at)) return { state, wake_at };
}

function otherOf({ name, kind }: HouseActor, status: unknown): Other | undefined {
  if (kind === "agent" && status === null) return { name, kind, status };
  if (!isObject(status)) return;
  if (kind === "person") {
    const sleep = personSleep(status.sleep);
    const { note } = status;
    if (sleep === undefined || (note !== null && (typeof note !== "string" || !isHousePersonStatusNote(note)))) return;
    return { name, kind, status: { sleep, note } };
  }
  const { sleep, outfit_name, mood } = status;
  if (outfit_name !== null && !isHouseOutfitName(outfit_name)) return;
  if (sleep === "falling_asleep" || sleep === "asleep") {
    if ("mood" in status || "mood_face" in status) return;
    return { name, kind, status: { sleep, outfit_name } };
  }
  const mood_face = EXPRESSIONS.find((face) => face === status.mood_face);
  if (sleep !== "awake" || !mood_face || (mood !== null && (typeof mood !== "string" || [...mood].length > HOUSE_APPEARANCE_TEXT_MAX))) return;
  return { name, kind, status: { sleep, outfit_name, mood, mood_face } };
}

function company(event: Record<string, unknown>, stream: string, view: HouseView): HouseActor[] | undefined {
  if ("room" in event) return view.rooms.find((room) => room?.id === stream)?.occupants;
  const companions = view.owner_outing?.companions;
  if (!("outing" in event) || !view.owner || !Array.isArray(companions)) return;
  const ids = new Set([view.owner, ...companions]);
  const away = view.away.filter((actor) => ids.has(actor?.id));
  if (ids.size !== companions.length + 1 || away.length !== ids.size ||
    away.some(({ id, kind }) => kind !== (id === view.owner ? "person" : "agent"))) return;
  return away;
}

export function appearanceContext(value: unknown, event: Record<string, unknown>, stream: string, view: HouseView): HouseAppearanceContext | string {
  if (!Array.isArray(value)) return "not an array";
  const residents = company(event, stream, view);
  if (!Array.isArray(residents)) return "no matching conversation";
  if (residents.length !== value.length + 1) return "wrong number of residents";
  const expected = new Map(residents.map((actor) => [actor?.id, actor]));
  if (expected.size !== residents.length || expected.get(view.you)?.kind !== "agent") return "invalid membership";
  expected.delete(view.you);
  const others: Other[] = [];
  for (const entry of value) {
    if (!isObject(entry) || typeof entry.id !== "string" || !entry.id || typeof entry.name !== "string" || !entry.name.trim() ||
      (entry.kind !== "person" && entry.kind !== "agent")) return "malformed resident";
    const actor = expected.get(entry.id);
    if (!actor || actor.name !== entry.name || actor.kind !== entry.kind) return "resident mismatch";
    const other = otherOf(actor, entry.status);
    if (!other) return "malformed status";
    others.push(other);
    expected.delete(entry.id);
  }
  return { kind: "house_appearance", others };
}
