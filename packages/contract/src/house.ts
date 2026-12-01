import type { Delivery } from "./events.ts";
import type { REPLY_IMAGE_TYPES } from "./images.ts";
import type { ReplyImageUpload } from "./sandbox.ts";
import type { AgentActivity, SleepStatus } from "./status.ts";

export type HouseActor = { id: string; name: string; kind: "agent" | "person" };
export type HouseRoom = { id: string; name: string; description: string; capacity: number | null };

export type HouseAgentStatus = {
  mood: string | null;
  sleepiness: number;
  sleep: SleepStatus;
  activity?: AgentActivity;
};

export type HouseResident = HouseActor & {
  status: { mood: string | null; sleep: HouseAgentStatus["sleep"] } | null;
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
};

export const HOUSE_EXPRESSIONS = ["neutral", "happy", "laughing", "surprised", "thinking", "worried", "sad", "sleepy", "angry"] as const;
export const HOUSE_REPLY_TEXT_MAX = 20_000;
export type HouseExpression = typeof HOUSE_EXPRESSIONS[number];
export type HouseImage = { id: string; name: string; mime_type: typeof REPLY_IMAGE_TYPES[number]; size: number };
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
  personal_url?: string;
  chat_url?: string;
};
export type HousePersonIdentity = HouseActor & { kind: "person"; avatar_url?: string };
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
/** An event as people are given it. `seq` is its place in the house's record: a later event has a greater one. */
export type HousePersonEvent = HouseEvent & { seq: number };
export type HouseDirectDeliveryStatus = "pending" | "delivered" | "expired";
export type HousePersonDirectEvent = HouseDirectEvent & { seq: number; delivery_status?: HouseDirectDeliveryStatus };
export type HouseHistory = { events: HousePersonEvent[]; before?: string };
export type HouseDirectHistory = { events: HousePersonDirectEvent[]; before?: string };
export type HousePersonOutingEvent = HouseOutingEvent & { seq: number };
export type HouseOutingHistory = { events: HousePersonOutingEvent[]; before?: string };
export type HouseAppTokenRequest = { code: string; code_verifier: string; device_name: string };
export type HouseAppTokenResponse = { token: string };
export type HouseAppDevice = { id: string; name: string; created_at: string; last_used_at: string | null; location_sender?: boolean };
export type HouseAppDevicesResponse = { devices: HouseAppDevice[] };

export type HouseConversationRef = { kind: "room"; room_id: string } | { kind: "dm"; agent_id: string };
export type HouseOutingConversationRef = { kind: "outing" };
export type HouseConversationViewRequest = { conversation: HouseConversationRef | HouseOutingConversationRef | null };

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

export type HouseStreamReady = { connection: string; house: HousePersonView };
export type HouseStreamEvents = {
  ready: HouseStreamReady;
  house: HousePersonView;
  room: HousePersonEvent;
  dm: HousePersonDirectEvent;
  outing: HousePersonOutingEvent;
};

export const HOUSE_OWNER_WAKE_HEADER = "x-house-owner-wake";
export type HouseWakeRequest = { wake_at: string };
export type HouseWakeAccepted = { expires_at: string };
export type HouseWakeDelivery = HouseWakeRequest & HouseWakeAccepted & { id: string };

export type HouseSync = { status: HouseAgentStatus; ack?: string[]; protocol?: 2 | 3 };
export type HouseSyncResult = { house: HouseView; pending: HouseDelivery[] };
export type HouseConversationSyncResult = {
  house: HouseView;
  pending: HouseConversationDelivery[];
  location_pending?: HouseLocationDelivery[];
} & (
  | { protocol: 2; outing_pending?: never; wake_pending?: never }
  | { protocol: 3; outing_pending?: HouseOutingDelivery[]; wake_pending?: HouseWakeDelivery }
);
