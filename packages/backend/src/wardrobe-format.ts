import { document, fields, name, prompt } from "@penelope/avatar/wardrobe-format";
import { type Outfit, type OutfitRef, WARDROBE_NAME_MAX, WARDROBE_OUTFITS_MAX, type WardrobeFile } from "@penelope/contract";
import { isMap, stringify } from "yaml";

export { AVATAR_YAML_MAX, digest, draft, expression, fields, id, name, outfits, poseDigest, poses, prompt, sha, sketch, wearing } from "@penelope/avatar/wardrobe-format";

export const APPEARANCE = "avatar/appearance.yaml";
export const PARAMS = "avatar/sdctl-params.yaml";
export const WARDROBE = "avatar/wardrobe.yaml";
export const POSES = "avatar/poses.yaml";

export function outfitRef({ id, name }: Outfit): OutfitRef { return { id, name }; }
export function yaml(value: unknown): Buffer { return Buffer.from(stringify(value, { lineWidth: 0 })); }

export function legacyWardrobe(bytes: Buffer, defaults: readonly Outfit[] = []): { wardrobe: Buffer; appearance: Buffer } {
  const { doc, source } = document(bytes);
  const data = fields(doc.toJS({ maxAliasCount: 0 }));
  if (!data || !isMap(doc.contents) || doc.contents.flow) throw new Error("invalid legacy appearance");
  const { outfit, outfitName } = data;
  let legacy: Outfit | undefined;
  if (outfit !== undefined) {
    const tags = typeof outfit === "string" ? outfit.split("\n").map((line) => line.trim()).filter(Boolean).join(" ") : undefined;
    if (!prompt(tags)) throw new Error("invalid legacy outfit");
    const title = typeof outfitName === "string" ? [...outfitName].slice(0, WARDROBE_NAME_MAX).join("") : undefined;
    const id = "outfit-1";
    legacy = { id, name: name(title) ? title : id, prompt: tags };
  }
  const remove: [number, number][] = [];
  for (const { key, value } of doc.contents.items) {
    if (!("value" in (key ?? {})) || !["outfit", "outfitName"].includes((key as { value: string }).value)) continue;
    if (!key?.range) throw new Error("invalid legacy key");
    const start = source.lastIndexOf("\n", key.range[0] - 1) + 1;
    const end = value?.range?.[1] ?? key.range[1];
    const newline = source.indexOf("\n", Math.max(start, end - 1));
    // Block scalar ranges can include the final newline, but not the next line.
    remove.push([start, newline === -1 ? source.length : newline + 1]);
  }
  let appearance = source;
  for (const [start, end] of remove.reverse()) appearance = appearance.slice(0, start) + appearance.slice(end);
  const wardrobe: WardrobeFile = { wearing: legacy?.id ?? null, outfits: [] };
  if (legacy) {
    wardrobe.outfits.push(legacy, ...defaults.filter(({ id, prompt }) => id !== legacy.id && prompt !== legacy.prompt).slice(0, WARDROBE_OUTFITS_MAX - 1));
  }
  return { wardrobe: yaml(wardrobe), appearance: Buffer.from(appearance) };
}
