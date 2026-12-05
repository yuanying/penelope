import type { Delivery } from "./events.ts";
import type { HOUSE_ATTACHMENT_TYPES } from "./images.ts";
import type { ReplyImageUpload } from "./sandbox.ts";
import type { AgentActivity, SleepStatus } from "./status.ts";
import type { Framed, OutfitChange, OutfitRef, PoseMoods, StandingSource } from "./wardrobe.ts";

export type HouseActor = { id: string; name: string; kind: "agent" | "person" };
export type HouseRoom = { id: string; name: string; description: string; capacity: number | null };

export type HouseAgentStatus = {
  mood: string | null;
  /** The face of the mood (ADR-0093). Absent or null from a deployment that sends none: read as neutral. */
  mood_face?: HouseExpression | null;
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

export type HouseResident = HouseActor & {
  status: Pick<HouseAgentStatus, "mood" | "mood_face" | "sleep"> | null;
};

export type HousePlace = { place: string; measured_at: string };
export type HouseLocationFix = Pick<HousePlace, "measured_at"> & {
  latitude: number;
  longitude: number;
  accuracy_m: number;
};
export type HouseLocationUpload = HousePlace & HouseLocationFix;
export type HouseLocationUploadResult = { kind: "stored" | "in-room" | "stale" };
export type HouseLocationSender = Pick<HouseAppDevice, "id" | "name">;
export type HouseLocationSenderConflict = { error: "not-location-sender"; sender: HouseLocationSender | null };
export type HouseLocationRead = { agent: HouseActor & { kind: "agent" }; requested_at: string };
export type HouseLocationReadsResponse = { reads: HouseLocationRead[] };

export type HouseOuting = { location: HousePlace | null; companions: string[] };
export type HouseLocationSharing = {
  sender: HouseLocationSender | null;
  is_sender?: boolean;
  outing: HouseOuting | null;
};

export type HouseView = {
  name: string;
  you: string;
  owner: string | null;
  rooms: (HouseRoom & { occupants: HouseResident[] })[];
  away: HouseActor[];
  owner_outing?: HouseOuting;
  person_statuses?: Record<string, HousePersonStatus>;
};

export const HOUSE_EXPRESSIONS = ["neutral", "happy", "laughing", "surprised", "thinking", "worried", "sad", "sleepy", "angry"] as const;
export const HOUSE_REPLY_TEXT_MAX = 20_000;
export type HouseExpression = typeof HOUSE_EXPRESSIONS[number];
export type HouseImage = { id: string; name: string; mime_type: typeof HOUSE_ATTACHMENT_TYPES[number]; size: number };
export type HouseMessage = { text: string; expression?: HouseExpression; images?: ReplyImageUpload[] };
export type HouseSpeech = HouseMessage & { to?: string[] };
export type HouseReply = Omit<HouseMessage, "expression"> & { expression?: string; to?: unknown };
export type HouseSpeechResult = { id: string; not_delivered: HouseActor[] };
export type HouseDirect = { agent_id: string; owner_id: string };
export type HouseOutingConversation = { owner_id: string };
export type HouseOutingChat = HouseOutingConversation & { open: boolean };
export type HouseReplyResult = HouseSpeechResult & (
  | { destination: { kind: "room"; room: Pick<HouseRoom, "id" | "name"> }; absent_to: string[]; ignored_to?: never }
  | { destination: { kind: "dm"; dm: HouseDirect }; absent_to?: never; ignored_to?: unknown }
  | { destination: { kind: "outing"; outing: HouseOutingConversation }; absent_to: string[]; ignored_to?: never }
);
export type HouseEnterResult = { occupants: HouseResident[] };

export const HOUSE_REACTION_LIMIT_PER_USER = 10;
export type HouseReactRequest = { id: string; emoji: string; remove?: boolean };
export type HouseReactResult = { id: string; emoji: string; added: boolean; changed: boolean };

/** The outfit a resident wears now. `sample` is the SHA-256 of its sample picture, when the house has it. */
export type HouseOutfit = OutfitRef & { changed_at: string; sample?: string };

type HouseEventBase = { id: string; occurred_at: string; actor: HouseActor };
type HouseSpokenMessage = { kind: "speech"; text: string; expression?: HouseExpression; images?: HouseImage[] };
export type HouseEvent = HouseEventBase & { room: Pick<HouseRoom, "id" | "name"> } & (
  | (HouseSpokenMessage & { to: string[] })
  | { kind: "enter" | "leave" }
);
export type HouseDirectEvent = HouseEventBase & HouseSpokenMessage & { dm: HouseDirect };
type HouseOutingEventBase = HouseEventBase & { outing: HouseOutingConversation };
export type HouseOutingSpeechEvent = HouseOutingEventBase & HouseSpokenMessage & { to: string[] };
export type HouseOutingEvent = HouseOutingSpeechEvent | (HouseOutingEventBase & { kind: "join" | "leave" | "return" });
/**
 * A resident changed outfits (ADR-0092), in the conversation she was in. Given
 * to people only: a history and the stream's `room`, `dm` and `outing` carry
 * it beside their own events for a client that asked for `events=outfit`.
 */
export type HouseOutfitEvent = HouseEventBase & { kind: "outfit"; outfit: OutfitRef; seq: number } & (
  | { room: Pick<HouseRoom, "id" | "name"> }
  | { dm: HouseDirect }
  | { outing: HouseOutingConversation }
);
/** The extra kinds of event a client may ask for in `events=` of a history or the stream. */
export const HOUSE_OPTIONAL_EVENTS = ["outfit"] as const;

export type HouseDelivery = {
  event: HouseEvent;
  delivery: Delivery;
  answer_via?: { command: "house say" };
};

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

export type HouseAgentIdentity = HouseActor & {
  kind: "agent";
  avatar_url?: string;
  avatar_urls?: Partial<Record<HouseExpression, string>>;
  expression?: HouseExpression;
  /** Given to whoever is given the resident's mood. */
  outfit?: HouseOutfit;
  personal_url?: string;
  chat_url?: string;
};
export type HousePersonIdentity = HouseActor & { kind: "person"; avatar_url?: string; person_status?: HousePersonStatus };
export type HousePublicIdentity = HouseAgentIdentity | HousePersonIdentity;
export type HousePersonOccupant = (
  | (HouseAgentIdentity & { status: HouseAgentStatus | null })
  | HousePersonIdentity
) & { connected: boolean };
export type HouseAwayResident = (HouseAgentIdentity & { status?: HouseAgentStatus }) | (HousePersonIdentity & { connected: boolean });
export type HouseSpeechPreview = Pick<Extract<HouseEvent, { kind: "speech" }>, "id" | "actor" | "text" | "occurred_at">;
export type HousePersonFloor = {
  name: string;
  rooms: (HouseRoom & { occupants: HousePersonOccupant[]; last_speech: HouseSpeechPreview | null })[];
  away: HouseAwayResident[];
};
export type HouseDirectAvailability = {
  agent_id: string;
  send: "ready" | "in-room" | "deployment-unsupported";
  outing?: true;
  sleeping: boolean;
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
  ? E & (HouseReactionState | { reactions?: never; reaction_version?: never })
  : E;

/** An event as people are given it. `seq` is its place in the house's record: a later event has a greater one. */
export type HousePersonEvent = WithHouseReactions<HouseEvent> & { seq: number };
export type HouseDirectDeliveryStatus = "pending" | "delivered" | "expired";
export type HousePersonDirectEvent = WithHouseReactions<HouseDirectEvent> & { seq: number; delivery_status?: HouseDirectDeliveryStatus };
export type HouseHistory = { events: HousePersonEvent[]; before?: string };
export type HouseDirectHistory = { events: HousePersonDirectEvent[]; before?: string };
export type HousePersonOutingEvent = WithHouseReactions<HouseOutingEvent> & { seq: number };
export type HouseOutingHistory = { events: HousePersonOutingEvent[]; before?: string };
export type HouseAppTokenRequest = { code: string; code_verifier: string; device_name: string };
export type HouseAppTokenResponse = { token: string };
export type HouseAppDevice = { id: string; name: string; created_at: string; last_used_at: string | null; location_sender?: boolean };
export type HouseAppDevicesResponse = { devices: HouseAppDevice[] };

export type HouseConversationRef = { kind: "room"; room_id: string } | { kind: "dm"; agent_id: string };
export type HouseOutingConversationRef = { kind: "outing" };
export type HouseConversationViewRequest = { conversation: HouseConversationRef | HouseOutingConversationRef | null };
export type HouseReactionUpdate = HouseReactionState & {
  kind: "reaction";
  id: string;
  seq: number;
  conversation: HouseConversationRef | HouseOutingConversationRef;
};

export type HouseApnsRegistrationRequest = {
  device_token: string;
  environment: "sandbox" | "production";
  public_key: string;
};
export type HouseApnsConversation = (Extract<HouseConversationRef, { kind: "room" }> & { room_name: string })
  | Extract<HouseConversationRef, { kind: "dm" }>
  | HouseOutingConversationRef;
export type HouseApnsSpeechPreview = {
  origin: string;
  recipient_id: string;
  speaker_id: string;
  speaker: string;
  text: string;
  expression?: HouseExpression;
  images?: number;
  conversation: HouseApnsConversation;
};
export type HouseApnsEnvelope = { v: 1; epk: string; nonce: string; ct: string };
export type HouseApnsBadgePayload = { aps: { badge: number } };
export type HouseApnsSpeechPayload = {
  aps: { "mutable-content": 1; sound: "default"; badge: number; alert: { title: "Penelope"; body: "新しい発言があります" } };
  messageId: string;
  kind: "speech";
  e: HouseApnsEnvelope;
};

export type HouseRoomHistoryWithOutfit = Omit<HouseHistory, "events"> & { events: (HousePersonEvent | Extract<HouseOutfitEvent, { room: unknown }>)[] };
export type HouseDirectHistoryWithOutfit = Omit<HouseDirectHistory, "events"> & { events: (HousePersonDirectEvent | Extract<HouseOutfitEvent, { dm: unknown }>)[] };
export type HouseOutingHistoryWithOutfit = Omit<HouseOutingHistory, "events"> & { events: (HousePersonOutingEvent | Extract<HouseOutfitEvent, { outing: unknown }>)[] };

export type HouseStreamReady = { connection: string; house: HousePersonView };
export type HouseStreamEvents = {
  ready: HouseStreamReady;
  house: HousePersonView;
  room: HousePersonEvent;
  dm: HousePersonDirectEvent;
  outing: HousePersonOutingEvent;
  reaction: HouseReactionUpdate;
  camera: HouseCamera;
};

export type HouseStreamEventsWithOutfit = Omit<HouseStreamEvents, "room" | "dm" | "outing"> & {
  room: HouseRoomHistoryWithOutfit["events"][number];
  dm: HouseDirectHistoryWithOutfit["events"][number];
  outing: HouseOutingHistoryWithOutfit["events"][number];
};

export const HOUSE_OWNER_WAKE_HEADER = "x-house-owner-wake";
export const HOUSE_REACTIONS_HEADER = "x-house-reactions";
export const HOUSE_PERSON_STATUS_HEADER = "x-house-person-status";
export type HouseWakeRequest = { wake_at: string };
export type HouseWakeAccepted = { expires_at: string };
export type HouseWakeDelivery = HouseWakeRequest & HouseWakeAccepted & { id: string };

export type HousePhotoStatus = { outfit: OutfitRef | null } & (
  | { avatar_revision: string; wardrobe_view: HouseWardrobeView }
  | { avatar_revision: string | null; wardrobe_view: null }
);
type WithoutPhotoStatus = { outfit?: never; avatar_revision?: never; wardrobe_view?: never };
export type HouseSyncStatus = HouseAgentStatus & (HousePhotoStatus | WithoutPhotoStatus);
export const HOUSE_AVATAR_PHOTO_HEADER = "x-house-avatar-photo";
export const HOUSE_WARDROBE_CATALOG_HEADER = "x-house-wardrobe-catalog";
export type HouseOutfitChange = OutfitChange & { context?: string };
export type HouseSync = { ack?: string[] } & (
  | { protocol?: 2 | 3; status: Omit<HouseAgentStatus, "mood_face"> & WithoutPhotoStatus; outfit_changes?: never }
  | { protocol: 3; status: HouseSyncStatus; outfit_changes?: HouseOutfitChange[] }
);
export type HouseSyncResult = { house: HouseView; pending: HouseDelivery[] };
export type HouseConversationSyncResult = {
  house: HouseView;
  pending: HouseConversationDelivery[];
  location_pending?: HouseLocationDelivery[];
} & (
  | { protocol: 2; outing_pending?: never; reaction_pending?: never; status_pending?: never; wake_pending?: never; outfit_context?: never; missing_samples?: never; catalog_needed?: never }
  | { protocol: 3; outing_pending?: HouseOutingDelivery[]; reaction_pending?: HouseReactionDelivery[]; status_pending?: HousePersonStatusDelivery[]; wake_pending?: HouseWakeDelivery; outfit_context?: string; missing_samples?: string[]; catalog_needed?: string }
);

// Standing pictures (ADR-0095, docs/house.md "立ち絵の在庫" and "カメラ").

/** At most this many bytes in one image of a standing picture (8 MiB). */
export const HOUSE_STANDING_IMAGE_MAX_BYTES = 8 * 1024 * 1024;
export const HOUSE_STOCK_UPLOAD_MAX_BYTES = 34 * 1024 * 1024;
/** At most this many pixels on a side of one image of a standing picture. */
export const HOUSE_STANDING_IMAGE_MAX_SIDE = 2048;
export const HOUSE_CAMERA_SHOT_MAX = 50;

export type HousePoseRef = { id: string; name: string };
/** `pool` pictures come up at random; a `named` one is kept for its pose, to be called for. */
export type HouseStockSlot = "pool" | "named";
/** What a standing picture was drawn of. `face` is null for a faceless pose. */
export type HouseStockLabel = {
  outfit_id: string;
  face: HouseExpression | null;
  pose: HousePoseRef;
  slot: HouseStockSlot;
  source: StandingSource;
};

/** `PUT /v1/agent/stock/pictures/<id>`: images are transparent WebP in base64. `replaces` retires a used picture in the same slot. */
export type HouseStockUpload = HouseStockLabel & Framed<string> & { replaces?: string; order_id?: string };
export type HouseStockPicture = HouseStockLabel & { id: string; full_only: boolean; used: boolean; created_at: string; size: number };

/** `GET /v1/agent/stock`: what the house keeps of the caller, and what the owner is waiting for. */
export type HouseStock = {
  rev: number;
  pictures: HouseStockPicture[];
  camera: { open: boolean; waiting_poses: string[] };
  /** Grows by one each time the owner asks for failed pictures to be drawn again. */
  retries: number;
  size: number;
  max_size: number;
};

export const HOUSE_STOCK_ORDER_COUNT_MAX = 8;
export const HOUSE_STOCK_ORDERS_MAX = 16;

export type HouseStockOrderDraft = { outfit_id: string; count: number } & (
  | { face: HouseExpression; pose_id?: string }
  | { face: null; pose_id: string }
);

export type HouseStockOrder = HouseStockOrderDraft & { id: string; remaining: number; created_at: string };

export type HouseStockWithOrders = HouseStock & { orders: HouseStockOrder[]; stock_full: boolean };

export type HouseStockTarget = { slot: "pool"; face: HouseExpression } | { slot: "named"; pose_id: string };
/** `PUT /v1/agent/stock/progress`: what the drawer is at. `unavailable`: it cannot reach where it draws. */
export type HouseStockProgress = {
  state: "idle" | "working" | "unavailable";
  items: { target: HouseStockTarget; state: "queued" | "drawing" | "failed"; eta_seconds?: number }[];
};

export type HouseStockTargets = { current_mood: number; other_moods: number; named: number };

export type HouseStockProgressWithOrders = Pick<HouseStockProgress, "state"> & {
  targets: HouseStockTargets;
  avatar_revision: string | null;
  mood_face: HouseExpression;
  items: (Omit<HouseStockProgress["items"][number], "target"> & {
    target: HouseStockTarget | { slot: "order"; order_id: string };
  })[];
};

export type HouseWardrobeView = {
  outfit_sample?: string;
  named_poses: (HousePoseRef & { full_only: boolean; sample?: string } & PoseMoods)[];
  source: {
    figure: string;
    outfits: Record<string, string>;
    poses: Record<string, { digest: string; named: boolean; full_only: boolean } & PoseMoods>;
  };
};
/** `PUT /v1/agent/wardrobe/samples/<sha256>`: a WebP in base64. */
export type HouseSampleUpload = { data: string };

export const HOUSE_WARDROBE_CATALOG_MAX_BYTES = 36 * 1024;

export type HouseWardrobeCatalog = {
  avatar_revision: string;
  outfits: (OutfitRef & { sample?: string })[];
  poses: HousePoseRef[];
};

export type HouseOwnerStockCatalog = Omit<HouseWardrobeCatalog, "poses"> & {
  poses: (HousePoseRef & { named: boolean; full_only: boolean; sample?: string } & PoseMoods)[];
};

export type HouseStandingImage = { id: string; width: number; height: number };
export type HouseOwnerStockPicture = Omit<HouseStockPicture, "source" | "full_only"> & Framed<HouseStandingImage>;

export type HouseOwnerStock = {
  status: { avatar_revision: string; outfit_id: string | null; mood_face: HouseExpression } | null;
  catalog: HouseOwnerStockCatalog | null;
  pictures: HouseOwnerStockPicture[];
  orders: (HouseStockOrder & { blocked?: "stale-source" })[];
  ordering: "ready" | "stale-source" | "drawer-unsupported";
  drawer: HouseStockProgress | HouseStockProgressWithOrders | null;
  stock_full: boolean;
  size: number;
  max_size: number;
};
export type HouseStandingPicture = { id: string; pose: HousePoseRef; face: HouseExpression | null; used: boolean } & Framed<HouseStandingImage>;

export type HouseDrawing =
  | { state: "idle" }
  | { state: "queued" | "drawing"; eta_seconds?: number }
  | { state: "failed" }
  | { state: "unavailable" | "stock-full" };

export type HouseNamedPose = {
  pose: HousePoseRef;
  full_only: boolean;
  sample?: string;
  picture: HouseStandingPicture | null;
  drawing: HouseDrawing;
};

/** What the camera shows of one resident: pictures of the outfit worn now and the mood's face, unused ones first. */
export type HouseCameraStand = {
  outfit: HouseOutfit;
  face: HouseExpression;
  pictures: HouseStandingPicture[];
  named_poses: HouseNamedPose[];
  drawing: HouseDrawing;
};
/** `stand` is null for a resident with no wardrobe at the house. */
export type HouseCameraResident = HouseActor & { kind: "agent"; status_valid_until: string; stand: HouseCameraStand | null };
export type HouseCameraConversation = HouseConversationRef | HouseOutingConversationRef;
export type HouseCamera = {
  conversation: HouseCameraConversation;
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
  | { conversation: HouseCameraConversation; view_id: string; waiting?: HouseCameraPoseRef[] };
/** `POST /api/camera/shots`: the pictures in a photo that was saved. */
export type HouseCameraShot = { pictures: HouseCameraPictureRef[] };
