// The agents' sync with the house and what it delivers to them, which the
// house's plugin in receivers sends and reads (docs/house.md, docs/receivers.md).

import type { Delivery } from "../events.ts";
import type { PhotoStatus } from "../status.ts";
import type { OutfitChange } from "../wardrobe.ts";
import type {
  HouseActor, HouseAgentStatus, HouseDirect, HouseDirectEvent, HouseEvent, HouseEventBase, HouseOutingConversation, HouseOutingSpeechEvent,
  HousePersonSleep, HousePersonStatus, HousePlace, HouseRoom, HouseView,
} from "./common.ts";
import type { HouseWakeAccepted, HouseWakeRequest } from "./people.ts";

export type HouseConversationDelivery = {
  event: HouseEvent | HouseDirectEvent;
  stream: string;
  delivery: Delivery;
  owner: boolean;
  answer_via?: { tool: "reply" };
  joined_owner?: true;
};

export type HouseOutingDelivery = Pick<HouseConversationDelivery, "stream" | "owner" | "answer_via"> & {
  event: HouseOutingSpeechEvent;
  delivery: "now";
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
  event: HousePersonStatusDeliveryEvent;
  stream: string;
  delivery: "carry";
  owner: boolean;
};

export type HouseLocationDelivery = {
  event: Omit<HouseEventBase, "actor"> & {
    kind: "location";
    actor: HouseActor & { kind: "person" };
    location: HousePlace;
  };
  stream: string;
  delivery: Delivery;
  owner: true;
};

export const HOUSE_OWNER_WAKE_HEADER = "x-house-owner-wake";
export const HOUSE_REACTIONS_HEADER = "x-house-reactions";
export const HOUSE_PERSON_STATUS_HEADER = "x-house-person-status";

export type HouseWakeDelivery = HouseWakeRequest & HouseWakeAccepted & { id: string };

type WithoutPhotoStatus = { outfit?: never; avatar_revision?: never; wardrobe_view?: never };
export type HouseSyncStatus = HouseAgentStatus & (PhotoStatus | WithoutPhotoStatus);
export const HOUSE_AVATAR_PHOTO_HEADER = "x-house-avatar-photo";
export const HOUSE_WARDROBE_CATALOG_HEADER = "x-house-wardrobe-catalog";
export type HouseOutfitChange = OutfitChange & { context?: string };
export type HouseSync = { protocol: 3; status: HouseSyncStatus; ack?: string[]; outfit_changes?: HouseOutfitChange[] };
export type HouseConversationSyncResult = {
  protocol: 3;
  house: HouseView;
  pending: HouseConversationDelivery[];
  location_pending?: HouseLocationDelivery[];
  outing_pending?: HouseOutingDelivery[];
  reaction_pending?: HouseReactionDelivery[];
  status_pending?: HousePersonStatusDelivery[];
  wake_pending?: HouseWakeDelivery;
  outfit_context?: string;
  missing_samples?: string[];
  catalog_needed?: string;
};

/** `PUT /v1/agent/wardrobe/samples/<sha256>`: a WebP in base64. */
export type HouseSampleUpload = { data: string };

export const HOUSE_WARDROBE_CATALOG_MAX_BYTES = 36 * 1024;
