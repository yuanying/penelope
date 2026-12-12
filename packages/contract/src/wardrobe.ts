// The backend's wardrobe and poses, and the standing pictures drawn from them
// (docs/wardrobe.md, ADR-0120).

import type { Expression } from "./expression.ts";

/** The shape of an outfit's or pose's ID. */
export const WARDROBE_ID = /^[a-z0-9][a-z0-9-]{0,39}$/;

export function isWardrobeId(value: string): boolean {
  return WARDROBE_ID.test(value);
}

export const WARDROBE_NAME_MAX = 40;
export const WARDROBE_PROMPT_MAX = 1000;
export const WARDROBE_OUTFITS_MAX = 50;
export const WARDROBE_POSES_MAX = 50;
export const WARDROBE_NAMED_POSES_MAX = 8;
/** A sample is a WebP of at most this many bytes (512 KiB). */
export const WARDROBE_SAMPLE_MAX_BYTES = 512 * 1024;

export type Outfit = { id: string; name: string; prompt: string } & OutfitAuthor;
export type OutfitRef = Pick<Outfit, "id" | "name">;

/**
 * Who added an outfit: the agent, her owner, or a sender of another
 * deployment, named by its ServiceAccount (a gift). Editing keeps it (ADR-0122).
 */
export type OutfitAuthor = { by: "self" | "owner"; from?: never } | { by: "gift"; from: string };

/**
 * `POST /gifts/outfits` on the receiving backend, from a sender it allows
 * (docs/wardrobe.md "ほかの配置から服を足す口"). Without `id` the backend gives one.
 */
export type WardrobeGiftRequest = Pick<Outfit, "name" | "prompt"> & { id?: string };
/** `201` with the outfit added, or `200` with the sender's outfit of the same tags already there. */
export type WardrobeGiftResponse = OutfitRef;
/**
 * `GET /gifts/outfits`: what a sender allowed to give sees before giving
 * (ADR-0123): every outfit with who added it, and the ID of the one worn now.
 * No samples, poses or outfit changes.
 */
export type WardrobeGiftListResponse = { wearing: string | null; outfits: (Outfit & OutfitAuthor)[] };

export type OutfitChange = { id: string; occurred_at: string; outfit: OutfitRef };

export const OUTFIT_CHANGES_PAGE_MAX = 8;
export const OUTFIT_CHANGES_PAGE_MAX_BYTES = 4 * 1024;
export type OutfitChangesPage = { through: string; changes: OutfitChange[]; next?: string };

export type StandingSource = {
  figure: string;
  outfit: string;
  pose: string;
  face: Expression | null;
};

export type PoseShape = "portrait" | "square";
export type PoseAuthor = "self" | "owner";

/**
 * Which moods a pose is drawn for. A faceless pose (the face is not seen) is
 * drawn without a face's tags and fits every mood; any other pose is drawn
 * with the mood's face, for the listed moods or, without a list, for all.
 */
export type PoseMoods = { faceless: true; moods?: never } | { faceless?: false; moods?: [Expression, ...Expression[]] };

/** What one drawing of a pose needs. */
export type PoseSketch = { prompt: string; full_only?: boolean; shape?: PoseShape } & PoseMoods;

export function poseDrawingInputJson(pose: PoseSketch): string {
  return JSON.stringify([pose.prompt, pose.moods ? [...new Set(pose.moods)].sort() : null,
    pose.faceless ?? false, pose.full_only ?? false, pose.shape ?? "portrait"]);
}

/** A pose as it is asked to be added or edited. `named` poses can be called for in the camera. */
export type PoseDraft = PoseSketch & { name: string; named?: boolean };

export type TrialSubject = { kind: "pose"; outfit: OutfitRef } | { kind: "outfit" };

export type Pose = {
  id: string;
  name: string;
  prompt: string;
  full_only: boolean;
  named: boolean;
  shape: PoseShape;
  by: PoseAuthor;
} & PoseMoods;

export type PoseRef = { id: string; name: string };

/** An outfit or a pose, and whether it has a sample picture. */
export type Sampled<Item> = Item & { sample: boolean };

export const FRAMINGS = ["full", "knee", "bust"] as const;
export type Framing = (typeof FRAMINGS)[number];

/** One drawing in its framings: all three, or the whole figure alone for a full-only pose. */
export type Framed<Image> =
  | { full_only: true; images: { full: Image } }
  | { full_only: false; images: Record<Framing, Image> };

export type WardrobeView = {
  outfit_sample?: string;
  named_poses: (PoseRef & { full_only: boolean; sample?: string } & PoseMoods)[];
  source: {
    figure: string;
    outfits: Record<string, string>;
    poses: Record<string, { digest: string; named: boolean; full_only: boolean } & PoseMoods>;
  };
};

export type WardrobeCatalog = {
  avatar_revision: string;
  outfits: (OutfitRef & { sample?: string })[];
  poses: PoseRef[];
};
