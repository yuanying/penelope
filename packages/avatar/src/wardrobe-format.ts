import { createHash } from "node:crypto";

import {
  type Expression, EXPRESSIONS, isWardrobeId, type Outfit,
  type Pose, type PoseDraft, type PoseSketch, WARDROBE_NAME_MAX, WARDROBE_PROMPT_MAX,
} from "@penelope/contract";
import { parseDocument } from "yaml";

export const AVATAR_YAML_MAX = 1024 * 1024;

export type Fields = Record<string, unknown>;
type Listing<T> = { items: T[]; rejected: number };
export type Outfits = Listing<Outfit> & { wearing: string | null };
export type Poses = Listing<Pose>;

export function fields(value: unknown): Fields | undefined {
  return value !== null && typeof value === "object" && !Array.isArray(value) ? value as Fields : undefined;
}

export function expression(value: unknown): value is Expression {
  return typeof value === "string" && (EXPRESSIONS as readonly string[]).includes(value);
}

export function id(value: unknown): value is string {
  return typeof value === "string" && isWardrobeId(value);
}

function text(value: unknown, max: number): value is string {
  return typeof value === "string" && value.length <= max * 2 && [...value].length <= max && value.trim() !== "" &&
    !/[\p{Cc}\u2028\u2029\u202A-\u202E\u2066-\u2069\p{Cs}]/u.test(value);
}

export function name(value: unknown): value is string { return text(value, WARDROBE_NAME_MAX); }
export function prompt(value: unknown): value is string { return text(value, WARDROBE_PROMPT_MAX); }

function parseSketch(input: Fields): PoseSketch | string {
  const { prompt: tags, faceless, full_only, shape, moods } = input;
  if (!prompt(tags)) return "invalid prompt";
  if (faceless !== undefined && typeof faceless !== "boolean") return "faceless must be a boolean";
  if (full_only !== undefined && typeof full_only !== "boolean") return "full_only must be a boolean";
  if (shape !== undefined && shape !== "portrait" && shape !== "square") return "shape must be portrait or square";
  const base = { prompt: tags, full_only: full_only ?? false, shape: shape ?? "portrait" } as const;
  if (faceless === true) return moods === undefined ? { ...base, faceless } : "faceless cannot have moods";
  if (moods === undefined) return base;
  if (!Array.isArray(moods) || !moods.length || !moods.every(expression)) return "moods must be a nonempty list of faces";
  const [first, ...rest] = new Set<Expression>(moods);
  return { ...base, moods: [first!, ...rest] };
}

export function sketch(input: Fields): PoseSketch | undefined {
  const pose = parseSketch(input);
  return typeof pose === "string" ? undefined : pose;
}

function parseDraft(input: Fields): PoseDraft | string {
  const pose = parseSketch(input);
  if (typeof pose === "string") return pose;
  const { name: title, named } = input;
  if (!name(title)) return "invalid name";
  if (named !== undefined && typeof named !== "boolean") return "named must be a boolean";
  return { ...pose, name: title, named: named ?? false };
}

export function draft(input: Fields): PoseDraft | undefined {
  const pose = parseDraft(input);
  return typeof pose === "string" ? undefined : pose;
}

function listing<T extends { id: string }>(raw: unknown[], parse: (entry: Fields, id: string) => T | undefined): Listing<T> {
  const items = new Map<string, T>();
  for (const value of raw) {
    const entry = fields(value);
    if (!entry || !id(entry.id) || items.has(entry.id)) continue;
    const item = parse(entry, entry.id);
    if (item) items.set(item.id, item);
  }
  return { items: [...items.values()], rejected: raw.length - items.size };
}

export function document(bytes: Buffer) {
  if (bytes.length > AVATAR_YAML_MAX) throw new Error("avatar YAML too large");
  const source = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes);
  const doc = parseDocument(source);
  if (doc.errors.length || doc.warnings.length) throw new Error("invalid avatar YAML");
  return { doc, source };
}

export function mapping(bytes: Buffer): Fields | undefined {
  try { return fields(document(bytes).doc.toJS({ maxAliasCount: 0 })); }
  catch { return undefined; }
}

export function outfits(bytes: Buffer): Outfits | undefined {
  const data = mapping(bytes);
  if (!data || !Array.isArray(data.outfits) || (data.wearing !== null && !id(data.wearing))) return;
  return {
    ...listing<Outfit>(data.outfits, ({ name: title, prompt: tags }, key) => {
      if (name(title) && prompt(tags)) return { id: key, name: title, prompt: tags, by: "self" };
    }),
    wearing: data.wearing,
  };
}

export function poses(bytes: Buffer): Poses | undefined {
  const data = mapping(bytes);
  if (!data || !Array.isArray(data.poses)) return;
  return listing<Pose>(data.poses, (entry, key) => {
    const parsed = draft(entry);
    if (!parsed) return;
    const { by = "self" } = entry;
    if (by !== "self" && by !== "owner") return;
    return { ...parsed, id: key, by, named: parsed.named ?? false, full_only: parsed.full_only ?? false, shape: parsed.shape ?? "portrait" };
  });
}

export function sha(bytes: Buffer | string): string { return createHash("sha256").update(bytes).digest("hex"); }
export function digest(...value: unknown[]): string { return sha(JSON.stringify(value)); }
export function poseDigest(pose: PoseSketch): string {
  return digest(pose.prompt, pose.moods ? [...pose.moods].sort() : null, pose.faceless ?? false, pose.full_only ?? false, pose.shape ?? "portrait");
}
