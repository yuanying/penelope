// The agents' sync with the house and what it delivers to them, which the
// house's plugin in receivers sends and reads (docs/house/agents.md, docs/receivers.md).

import type { Delivery, OwnerSleepRequest } from "../events.ts";
import type { Expression } from "../expression.ts";
import type { PhotoStatus } from "../status.ts";
import { type OutfitChange, WARDROBE_NAME_MAX } from "../wardrobe.ts";
import type {
  HouseActor, HouseAgentStatus, HouseDirect, HouseDirectEvent, HouseEvent, HouseEventBase, HouseOutingConversation, HouseOutingSpeechEvent,
  HousePersonSleep, HousePersonSleepRequest, HousePersonStatus, HousePlace, HouseRoom, HouseView,
} from "./common.ts";
import type { HouseWidgetContext, HouseWidgetInputs } from "./widgets.ts";
import type { HouseApprovalDelivery } from "./approvals.ts";
import type { HousePauseAccepted, HouseWakeAccepted, HouseWakeRequest } from "./people.ts";

export const HOUSE_APPEARANCE_TEXT_MAX = 100;

export function isHouseOutfitName(name: unknown): name is string {
  return typeof name === "string" && name.length <= WARDROBE_NAME_MAX * 2 && [...name].length <= WARDROBE_NAME_MAX && name.trim() !== "" &&
    !/[\0\r\n\u0085\u2028\u2029\uD800-\uDFFF]/u.test(name);
}

type AgentAppearance = { outfit_name: string | null } & (
  | { sleep: "awake"; mood: string | null; mood_face: Expression }
  | { sleep: "falling_asleep" | "asleep"; mood?: never; mood_face?: never }
);
type HouseOther = Pick<HouseActor, "name"> & (
  | { kind: "agent"; status: AgentAppearance | null }
  | { kind: "person"; status: { sleep: HousePersonSleepRequest | null; note: string | null } }
);

export type HouseAppearance = HouseOther & { id: string };
export type HouseAppearanceContext = { with_you: HouseOther[] };

export type HouseOutfitDelivery = {
  kind: "outfit";
  event: HouseEventBase & { kind: "outfit"; actor: HouseActor & { kind: "agent" }; outfit_name: string } & (
    | { room: Pick<HouseRoom, "id" | "name">; outing?: never }
    | { outing: HouseOutingConversation; room?: never }
  );
  stream: string;
  delivery: "carry";
  owner: false;
  appearance?: HouseAppearance[];
};

export type HouseConversationDelivery = {
  appearance?: HouseAppearance[];
  kind: "conversation";
  event: HouseEvent | HouseDirectEvent;
  stream: string;
  delivery: Delivery;
  owner: boolean;
  answer_via?: { tool: "reply" | "dm" };
  joined_owner?: true;
};

export type HouseOutingDelivery = Pick<HouseConversationDelivery, "kind" | "stream" | "owner" | "appearance"> & {
  answer_via?: { tool: "reply" };
  event: HouseOutingSpeechEvent;
  delivery: "now";
  joined_owner?: never;
};

export type HouseReactionTarget = Omit<HouseEventBase, "actor"> & {
  actor: HouseActor & { kind: "agent" };
  excerpt: string;
};
export type HouseReactionDeliveryEvent = HouseEventBase & {
  kind: "reaction";
  reaction: string;
  added: true;
  target: HouseReactionTarget;
} & (
  | { room: Pick<HouseRoom, "id" | "name">; dm?: never; outing?: never }
  | { room?: never; dm: HouseDirect; outing?: never }
  | { room?: never; dm?: never; outing: HouseOutingConversation }
);
export type HouseReactionDelivery = {
  appearance?: HouseAppearance[];
  kind: "reaction";
  event: HouseReactionDeliveryEvent;
  stream: string;
  delivery: "carry";
  owner: boolean;
};

export type HousePersonStatusDeliveryEvent = Omit<HouseEventBase, "actor"> & {
  kind: "person_status";
  actor: HouseActor & { kind: "person" };
} & (
  | { changed: "sleep"; status: HousePersonStatus & { sleep: HousePersonSleep } }
  | { changed: "note"; status: HousePersonStatus }
);
export type HousePersonStatusDelivery = {
  kind: "person_status";
  event: HousePersonStatusDeliveryEvent;
  stream: string;
  delivery: "carry";
  owner: boolean;
};

export type HouseLocationDelivery = {
  kind: "location";
  event: Omit<HouseEventBase, "actor"> & {
    kind: "location";
    actor: HouseActor & { kind: "person" };
    location: HousePlace;
  };
  stream: string;
  delivery: Delivery;
  owner: true;
};

export type HouseSleepDelivery = OwnerSleepRequest & { kind: "sleep" };
export type HouseWakeDelivery = HouseWakeRequest & HouseWakeAccepted & { kind: "wake"; id: string };
export type HousePauseDelivery = HousePauseAccepted & { kind: "pause"; id: string; paused: boolean };
export type HouseMoveDeliveryEvent = HouseEventBase & {
  kind: "move";
  actor: HouseActor & { kind: "person" };
  agent_id: string;
  room: Pick<HouseRoom, "id" | "name">;
  occupants: HouseActor[];
};
export type HouseMoveDelivery = {
  kind: "move";
  event: HouseMoveDeliveryEvent;
  stream: string;
  delivery: "now";
  owner: true;
};

export type HouseWidgetActionDelivery = {
  kind: "widget_action";
  event: HouseEventBase & {
    kind: "widget_action";
    actor: HouseActor & { kind: "person" };
    room: Pick<HouseRoom, "id" | "name">;
    widget: { name: string; title: string; rev: number };
    action: string;
    context: HouseWidgetContext;
  };
  stream: string;
  delivery: "now";
  owner: boolean;
};

export type HouseWidgetInputDelivery = Omit<HouseWidgetActionDelivery, "kind" | "event"> & {
  kind: "widget_input";
  event: HouseWidgetActionDelivery["event"] & { inputs: HouseWidgetInputs };
};

export type HouseResidenceDelivery = {
  kind: "residence";
  event: HouseEventBase & { kind: "residence"; actor: HouseActor & { kind: "person" }; resident: boolean };
  stream: "dm.residence";
  delivery: "batch";
  owner: true;
};

/**
 * One row of what the house keeps for an agent, named by its kind. A row's ID (a wake or pause's `id`, otherwise its event's
 * `id`) goes back in a later sync's `ack`. The house may add kinds and optional fields without a new protocol: the
 * plugin passes on neither a row of a kind nor a field it does not know (ADR-0114).
 */
export type HouseDelivery =
  | HouseWakeDelivery | HousePauseDelivery | HouseConversationDelivery | HouseOutingDelivery | HouseLocationDelivery | HouseReactionDelivery | HousePersonStatusDelivery
  | HouseOutfitDelivery | HouseApprovalDelivery | HouseResidenceDelivery | HouseSleepDelivery | HouseMoveDelivery | HouseWidgetActionDelivery | HouseWidgetInputDelivery;

/** The most rows one sync returns, across every kind. */
export const HOUSE_DELIVERIES_MAX = 50;

type WithoutPhotoStatus = { outfit?: never; avatar_revision?: never; wardrobe_view?: never };
export type HouseSyncStatus = HouseAgentStatus & { paused: boolean } & (PhotoStatus | WithoutPhotoStatus);
export type HouseOutfitChange = OutfitChange & { context?: string };
/**
 * `stopping`: the deployment stops on purpose and will sync again, so the house shows it restarting. The house takes
 * only `ack` from such a sync (ADR-0113).
 */
export type HouseSync = { protocol: 5; status: HouseSyncStatus; ack?: string[]; outfit_changes?: HouseOutfitChange[]; stopping?: true };
export type HouseConversationSyncResult = {
  protocol: 5;
  house: HouseView;
  deliveries: HouseDelivery[];
  outfit_context?: string;
  missing_samples?: string[];
  catalog_needed?: string;
};

/** `PUT /v1/agent/wardrobe/samples/<sha256>`: a WebP in base64. */
export type HouseSampleUpload = { data: string };

export const HOUSE_WARDROBE_CATALOG_MAX_BYTES = 36 * 1024;
