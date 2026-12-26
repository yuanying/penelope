// The house's vocabulary that more than one of the files beside it uses: who
// is in the house, where they are, and what was said (docs/house.md).

import type { Expression } from "../expression.ts";
import type { HOUSE_ATTACHMENT_TYPES } from "../images.ts";
import type { ReplyImageUpload } from "../sandbox.ts";
import type { AgentActivity, SleepStatus } from "../status.ts";
import type { OutfitRef } from "../wardrobe.ts";
import type { HouseWidgetSummary } from "./widgets.ts";

export type HouseActor = { id: string; name: string; kind: "agent" | "person" };
export type HouseRoomDescription = {
  description: string;
  description_edit?: { author: HouseActor & { kind: "agent" }; written_at: string };
};
export type HouseRoom = HouseRoomDescription & { id: string; name: string; capacity: number | null };

export type HouseAgentStatus = {
  mood: string | null;
  /** The face of the mood (ADR-0093). Absent or null from a deployment that sends none: read as neutral. */
  mood_face?: Expression | null;
  sleepiness: number;
  sleep: SleepStatus;
  activity?: AgentActivity;
};

export type HousePersonSleepRequest =
  | { state: "awake"; wake_at?: never }
  | { state: "asleep"; wake_at?: string };
export type HousePersonSleep = HousePersonSleepRequest & { since: string };
export type HousePersonStatusNoteRequest = { text: string | null };
export type HousePersonStatusNote = { text: string; written_at: string };
export type HousePersonStatus = { sleep: HousePersonSleep | null; note: HousePersonStatusNote | null };
export const HOUSE_PERSON_STATUS_NOTE_MAX = 100;

/** Up to HOUSE_PERSON_STATUS_NOTE_MAX code points, something visible, and no control, lone surrogate, line break or bidi control. */
export function isHousePersonStatusNote(text: string): boolean {
  return text.length <= 2 * HOUSE_PERSON_STATUS_NOTE_MAX && [...text].length <= HOUSE_PERSON_STATUS_NOTE_MAX &&
    /[^\p{White_Space}\p{Cf}]/u.test(text) && !/[\p{Cc}\p{Cs}\u2028\u2029\u202a-\u202e\u2066-\u2069]/u.test(text);
}

export type HouseResident = HouseActor & {
  status: (Pick<HouseAgentStatus, "mood" | "mood_face" | "sleep"> & { outfit_name?: string }) | null;
};

export type HousePlace = { place: string; measured_at: string };

/** The trimmed name of a place: 1 to 128 UTF-16 units, with no control or format character or line break even before trimming. */
export function housePlaceOf(value: unknown): string | undefined {
  if (typeof value !== "string" || /[\p{Cc}\p{Cf}\u2028\u2029]/u.test(value)) return;
  const place = value.trim();
  return place.length > 0 && place.length <= 128 ? place : undefined;
}

export type HouseLocationFix = Pick<HousePlace, "measured_at"> & {
  latitude: number;
  longitude: number;
  accuracy_m: number;
};

export type HouseOuting = { location: HousePlace | null; companions: string[] };

export type HouseView = {
  resident: boolean;
  name: string;
  you: string;
  owner: string | null;
  rooms: (HouseRoom & { occupants: HouseResident[]; widgets?: HouseWidgetSummary[] })[];
  away: HouseActor[];
  owner_outing?: HouseOuting;
  person_statuses: Record<string, HousePersonStatus>;
};

export const HOUSE_REPLY_TEXT_MAX = 20_000;
export type HouseImage = { id: string; name: string; mime_type: typeof HOUSE_ATTACHMENT_TYPES[number]; size: number };
export type HouseMessage = { text: string; expression?: Expression; images?: ReplyImageUpload[] };
export type HouseSpeechResult = { id: string; not_delivered: HouseActor[] };
export type HouseDirect = { agent_id: string; owner_id: string };
export type HouseOutingConversation = { owner_id: string };

export const HOUSE_REACTION_LIMIT_PER_USER = 10;

export type HouseEventBase = { id: string; occurred_at: string; actor: HouseActor };
type HouseSpokenMessage = { kind: "speech"; text: string; expression?: Expression; images?: HouseImage[] };
export type HouseEvent = HouseEventBase & { room: Pick<HouseRoom, "id" | "name"> } & (
  | (HouseSpokenMessage & { to: string[] })
  | { kind: "enter" | "leave"; occupants: HouseActor[] }
);
export type HouseDirectEvent = HouseEventBase & HouseSpokenMessage & { dm: HouseDirect };
type HouseOutingEventBase = HouseEventBase & { outing: HouseOutingConversation };
export type HouseOutingSpeechEvent = HouseOutingEventBase & HouseSpokenMessage & { to: string[] };
export type HouseOutingEvent = HouseOutingSpeechEvent | (HouseOutingEventBase & { kind: "join" | "leave" | "return" });
/**
 * An outfit change as people see it in history and the stream (ADR-0092, ADR-0131).
 */
export type HouseOutfitEvent = HouseEventBase & { kind: "outfit"; outfit: OutfitRef; seq: number } & (
  | { room: Pick<HouseRoom, "id" | "name"> }
  | { dm: HouseDirect }
  | { outing: HouseOutingConversation }
);
