import type { OutfitRef } from "@penelope/contract";

export { AVATAR_YAML_MAX, digest, draft, expression, fields, id, mapping, name, OUTFIT_SAMPLE_POSE, outfits, poseDigest, poses, prompt, sha, sketch } from "@penelope/avatar/wardrobe-format";

export const APPEARANCE = "avatar/appearance.yaml";
export const PARAMS = "avatar/sdctl-params.yaml";
export const WARDROBE = "avatar/wardrobe.yaml";
export const POSES = "avatar/poses.yaml";

export function outfitRef({ id, name }: OutfitRef): OutfitRef { return { id, name }; }
