import type { Expression } from "./expression.ts";
import type { OutfitRef, WardrobeView } from "./wardrobe.ts";

export type ContextUsage = {
  tokens: number;
  context_window: number;
};

export type SleepStatus = { state: "awake" } | { state: "falling_asleep" | "asleep"; wake_at: string };

export type AgentActivity = "idle" | "thinking" | "tool";

export const MOOD_MAX_LENGTH = 160;

export type AgentStatus = {
  mood: string | null;
  /** The face of the mood (ADR-0093). Null when the mood was set without one. */
  mood_face?: Expression | null;
  /** The outfit worn now (ADR-0092). Null without a wardrobe. */
  outfit?: OutfitRef | null;
  avatar_revision?: string | null;
  /** Earlier status snapshots in queued events have no pause fields. */
  paused?: boolean;
  paused_at?: string;
  sleep: SleepStatus;
  sleepiness: number;
  awake_seconds: number;
  context?: ContextUsage;
};

export type PhotoStatus = { outfit: OutfitRef | null } & (
  | { avatar_revision: string; wardrobe_view: WardrobeView }
  | { avatar_revision: string | null; wardrobe_view: null }
);

export type ReceiverStatus = AgentStatus & { activity?: AgentActivity };
export type ReceiverPhotoStatus = ReceiverStatus & PhotoStatus;
export const RECEIVER_PHOTO_STATUS_MAX_BYTES = 25 * 1024;
