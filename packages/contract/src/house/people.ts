// The house's API for people: the house's screen and the iPhone app
// (docs/house/people.md).

import type { Expression } from "../expression.ts";
import type { AgentActivity } from "../status.ts";
import type { Framed, OutfitRef, PoseMoods, PoseRef, WardrobeCatalog } from "../wardrobe.ts";
import type {
  HouseActor, HouseAgentStatus, HouseDirectEvent, HouseEvent, HouseLocationFix, HouseMessage, HouseOuting, HouseOutingConversation,
  HouseOutingEvent, HouseOutfitEvent, HousePersonStatus, HousePlace, HouseRoom,
} from "./common.ts";
import type { HouseConversationRef } from "./conversation.ts";
import type { HOUSE_ERRORS } from "./errors.ts";
import type { HouseStockOrder, HouseStockPicture, HouseStockProgress } from "./tools.ts";

export type HouseLocationUpload = HousePlace & HouseLocationFix;
export type HouseLocationUploadResult = { kind: "stored" | "in-room" | "stale" };
export type HouseLocationSender = Pick<HouseAppDevice, "id" | "name">;
export type HouseLocationSenderConflict = { error: typeof HOUSE_ERRORS.notLocationSender; sender: HouseLocationSender | null };
export type HouseLocationRead = { agent: HouseActor & { kind: "agent" }; requested_at: string };
export type HouseLocationReadsResponse = { reads: HouseLocationRead[] };

export type HouseLocationSharing = {
  sender: HouseLocationSender | null;
  is_sender?: boolean;
  outing: HouseOuting | null;
};

export type HouseSpeech = HouseMessage & { to?: string[] };
export type HouseOutingChat = HouseOutingConversation & { open: boolean };

/** The outfit a resident wears now. `sample` is the SHA-256 of its sample picture, when the house has it. */
export type HouseOutfit = OutfitRef & { changed_at: string; sample?: string };

export type HouseAgentIdentity = HouseActor & {
  kind: "agent";
  avatar_url?: string;
  avatar_urls?: Partial<Record<Expression, string>>;
  expression?: Expression;
  /** Given to whoever is given the resident's mood. */
  outfit?: HouseOutfit;
  personal_url?: string;
};
export type HousePersonIdentity = HouseActor & { kind: "person"; avatar_url?: string; person_status: HousePersonStatus };
export type HousePublicIdentity = HouseAgentIdentity | HousePersonIdentity;
export type HousePersonOccupant = (
  /** `restarting`: the deployment said it stops on purpose and has not synced again yet (ADR-0113). */
  | (HouseAgentIdentity & { status: HouseAgentStatus | null; restarting: boolean })
  | HousePersonIdentity
) & { connected: boolean };
export type HouseAwayResident = (HouseAgentIdentity & { status?: HouseAgentStatus }) | (HousePersonIdentity & { connected: boolean });
export type HouseSpeechPreview = Pick<Extract<HouseEvent, { kind: "speech" }>, "id" | "actor" | "text" | "occurred_at">;
export type HousePersonFloor = {
  name: string;
  rooms: (HouseRoom & { can_reset_description?: true; occupants: HousePersonOccupant[]; last_speech: HouseSpeechPreview | null })[];
  away: HouseAwayResident[];
};
export type HouseDirectAvailability = {
  agent_id: string;
  send: "ready" | "deployment-unsupported";
  resident: boolean;
  paused: boolean;
  agent?: HouseAgentIdentity;
  outing?: true;
  sleeping: boolean;
  sleep?: HouseAgentStatus["sleep"];
  connected: boolean;
  activity?: AgentActivity;
};
export type HouseUnread = { rooms: Record<string, number>; dms: Record<string, number>; badge: number; outing?: number };
export type HouseReadRequest = { through: string };
export type HousePersonView = HousePersonFloor & {
  you: HousePersonIdentity;
  direct: HouseDirectAvailability[];
  unread: HouseUnread;
  location_sharing?: HouseLocationSharing;
  outing_chat?: HouseOutingChat;
};
export type HouseReactionGroup = { emoji: string; count: number; actors: HouseActor[]; mine: boolean };
export type HouseReactionState = { reactions: HouseReactionGroup[]; reaction_version: number };
type WithHouseReactions<E> = E extends { kind: "speech" }
  ? E & HouseReactionState
  : E;

type HouseRoomMovement = Extract<HouseEvent, { kind: "enter" | "leave" }>;

/** Room history can include movements with no occupant snapshot. A later event has a greater `seq`. */
export type HousePersonEvent = (
  | WithHouseReactions<Extract<HouseEvent, { kind: "speech" }>>
  | (Omit<HouseRoomMovement, "occupants"> & Partial<Pick<HouseRoomMovement, "occupants">>)
) & { seq: number };
export type HouseDirectDeliveryStatus = "pending" | "delivered" | "expired";
export type HousePersonDirectEvent = WithHouseReactions<HouseDirectEvent> & { seq: number; delivery_status?: HouseDirectDeliveryStatus };
export type HousePersonOutingEvent = WithHouseReactions<HouseOutingEvent> & { seq: number };
export type HouseHistory = { events: (HousePersonEvent | Extract<HouseOutfitEvent, { room: unknown }>)[]; before?: string };
export type HouseDirectHistory = { events: (HousePersonDirectEvent | Extract<HouseOutfitEvent, { dm: unknown }>)[]; before?: string };
export type HouseOutingHistory = { events: (HousePersonOutingEvent | Extract<HouseOutfitEvent, { outing: unknown }>)[]; before?: string };
export type HouseAppTokenRequest = { code: string; code_verifier: string; device_name: string };
export type HouseAppTokenResponse = { token: string };
export type HouseAppDevice = { id: string; name: string; created_at: string; last_used_at: string | null; location_sender?: boolean };
export type HouseAppDevicesResponse = { devices: HouseAppDevice[] };

export type HouseConversationViewRequest = { conversation: HouseConversationRef | null };
export type HouseReactionUpdate = HouseReactionState & {
  kind: "reaction";
  id: string;
  seq: number;
  conversation: HouseConversationRef;
};

export type HouseStreamReady = { connection: string; house: HousePersonView };
export type HouseStreamEvents = {
  ready: HouseStreamReady;
  house: HousePersonView;
  room: HouseHistory["events"][number];
  dm: HouseDirectHistory["events"][number];
  outing: HouseOutingHistory["events"][number];
  reaction: HouseReactionUpdate;
  approvals: Record<string, never>;
  widgets: { room_id: string };
  camera: HouseCamera;
};

export const HOUSE_SLEEP_MAX_MS = 12 * 60 * 60_000;
export type HouseSleepRequest = { wake_at: string };
export type HouseSleepAccepted = { expires_at: string };
export type HouseWakeRequest = { wake_at: string };
export type HouseWakeAccepted = { expires_at: string };
export type HousePauseAccepted = { expires_at: string };

// Standing pictures as the owner and the camera see them (ADR-0095,
// docs/house/agents.md "立ち絵の在庫" and docs/house/people.md "カメラ").

export const HOUSE_CAMERA_SHOT_MAX = 50;

export type HouseOwnerStockCatalog = Omit<WardrobeCatalog, "poses"> & {
  poses: (PoseRef & { named: boolean; full_only: boolean; sample?: string } & PoseMoods)[];
};

export type HouseStandingImage = { id: string; width: number; height: number };
export type HouseOwnerStockPicture = Omit<HouseStockPicture, "source" | "full_only"> & Framed<HouseStandingImage>;

export type HouseOwnerStock = {
  status: { avatar_revision: string; outfit_id: string | null; mood_face: Expression } | null;
  catalog: HouseOwnerStockCatalog | null;
  pictures: HouseOwnerStockPicture[];
  orders: (HouseStockOrder & { blocked?: "stale-source" })[];
  ordering: "ready" | "stale-source" | "drawer-unsupported";
  drawer: HouseStockProgress | null;
  stock_full: boolean;
  size: number;
  max_size: number;
};
export type HouseStandingPicture = { id: string; pose: PoseRef; face: Expression | null; used: boolean } & Framed<HouseStandingImage>;

export type HouseDrawing =
  | { state: "idle" }
  | { state: "queued" | "drawing"; eta_seconds?: number }
  | { state: "failed" }
  | { state: "unavailable" | "stock-full" };

export type HouseNamedPose = {
  pose: PoseRef;
  full_only: boolean;
  sample?: string;
  picture: HouseStandingPicture | null;
  drawing: HouseDrawing;
};

/** What the camera shows of one resident: pictures of the outfit worn now and the mood's face, unused ones first. */
export type HouseCameraStand = {
  outfit: HouseOutfit;
  face: Expression;
  pictures: HouseStandingPicture[];
  named_poses: HouseNamedPose[];
  drawing: HouseDrawing;
};
/** `stand` is null for a resident with no wardrobe at the house. */
export type HouseCameraResident = HouseActor & { kind: "agent"; status_valid_until: string; stand: HouseCameraStand | null };
export type HouseCamera = {
  conversation: HouseConversationRef;
  view_id: string;
  generation: number;
  checked_at: string;
  valid_until: string;
  residents: HouseCameraResident[];
};

export type HouseCameraPictureRef = { agent_id: string; picture_id: string };
export type HouseCameraPoseRef = { agent_id: string; pose_id: string };
/** `PUT /api/camera/view`: the conversation the camera is open on, or null when it closes. */
export type HouseCameraViewRequest =
  | { conversation: null; view_id?: never; waiting?: never }
  | { conversation: HouseConversationRef; view_id: string; waiting?: HouseCameraPoseRef[] };
/** `POST /api/camera/shots`: the pictures in a photo that was saved. */
export type HouseCameraShot = { pictures: HouseCameraPictureRef[] };
