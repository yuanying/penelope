// The house's API for an agent's tools, the `house` CLI and the drawer of
// standing pictures, which call it from the sandbox (docs/house/agents.md).

import type { Expression } from "../expression.ts";
import type { Framed, PoseRef, StandingSource } from "../wardrobe.ts";
import type { HouseWidgetSummary } from "./widgets.ts";
import type { HouseActor, HouseDirect, HouseMessage, HouseOutingConversation, HouseResident, HouseRoom, HouseRoomDescription, HouseSpeechResult } from "./common.ts";

export type HouseDirectMessage = Omit<HouseMessage, "expression"> & { expression?: string };
export type HouseDirectMessageResult = { id: string; destination: { kind: "dm"; dm: HouseDirect } };
export type HouseReply = HouseDirectMessage & { to?: unknown };

export type HouseReplyResult = HouseSpeechResult & {
  destination: { kind: "room"; room: Pick<HouseRoom, "id" | "name"> } | { kind: "outing"; outing: HouseOutingConversation };
  absent_to: string[];
  occupants: HouseActor[];
};
export type HouseDescriptionRequest = { room_id: string; description: string | null };
export type HouseEnterResult = HouseRoomDescription & { occupants: HouseResident[]; widgets: HouseWidgetSummary[] };

export type HouseReactRequest = { id: string; emoji: string; remove?: boolean };
export type HouseReactResult = { id: string; emoji: string; added: boolean; changed: boolean };

// Standing pictures (ADR-0095, docs/house/agents.md "立ち絵の在庫").

/** At most this many bytes in one image of a standing picture (8 MiB). */
export const HOUSE_STANDING_IMAGE_MAX_BYTES = 8 * 1024 * 1024;
export const HOUSE_STOCK_UPLOAD_MAX_BYTES = 34 * 1024 * 1024;
/** At most this many pixels on a side of one image of a standing picture. */
export const HOUSE_STANDING_IMAGE_MAX_SIDE = 2048;

/** `pool` pictures come up at random; a `named` one is kept for its pose, to be called for. */
export type HouseStockSlot = "pool" | "named";
/** What a standing picture was drawn of. `face` is null for a faceless pose. */
export type HouseStockLabel = {
  outfit_id: string;
  face: Expression | null;
  pose: PoseRef;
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
  orders: HouseStockOrder[];
  stock_full: boolean;
};

export const HOUSE_STOCK_ORDER_COUNT_MAX = 8;
export const HOUSE_STOCK_ORDERS_MAX = 16;

export type HouseStockOrderDraft = { outfit_id: string; count: number } & (
  | { face: Expression; pose_id?: string }
  | { face: null; pose_id: string }
);

export type HouseStockOrder = HouseStockOrderDraft & { id: string; remaining: number; created_at: string };

export type HouseStockTarget = { slot: "pool"; face: Expression } | { slot: "named"; pose_id: string };
export type HouseStockTargets = { current_mood: number; other_moods: number; named: number };

/** `PUT /v1/agent/stock/progress`: what the drawer is at. `unavailable`: it cannot reach where it draws. */
export type HouseStockProgress = {
  state: "idle" | "working" | "unavailable";
  targets: HouseStockTargets;
  avatar_revision: string | null;
  mood_face: Expression;
  items: {
    target: HouseStockTarget | { slot: "order"; order_id: string };
    state: "queued" | "drawing" | "failed";
    eta_seconds?: number;
  }[];
};
