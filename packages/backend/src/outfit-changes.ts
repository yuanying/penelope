import { isGitObjectId, OUTFIT_CHANGES_PAGE_MAX, OUTFIT_CHANGES_PAGE_MAX_BYTES, type OutfitChange, type OutfitChangesPage } from "@penelope/contract";

import { HttpError } from "./http.ts";
import type { MemoryGit } from "./memory-git.ts";
import { AVATAR_YAML_MAX, outfitRef, outfits, sha, WARDROBE, wearing } from "./wardrobe-format.ts";

const RETAIN_MS = 24 * 60 * 60 * 1000;
const ROOT = "root";
const encode = (head: string | null): string => head === null ? ROOT : `c-${head}`;

function cursor(value: string): string | null {
  if (!/^[A-Za-z0-9_-]{1,128}$/.test(value)) throw new HttpError(400, "invalid-request");
  if (value === ROOT) return null;
  if (value.startsWith("c-") && isGitObjectId(value.slice(2))) return value.slice(2);
  throw new HttpError(409, "outfit-cursor-lost");
}

function changeId(commit: string): string {
  const hex = sha(`outfit-change:${commit}`);
  const variant = ((Number.parseInt(hex[16]!, 16) & 3) | 8).toString(16);
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-8${hex.slice(13, 16)}-${variant}${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
}

export async function outfitChanges(git: MemoryGit, head: string | null, query: URLSearchParams, now: number): Promise<OutfitChangesPage> {
  const invalid = [...query.keys()].some((key) => key !== "after" && key !== "through") ||
    query.getAll("after").length > 1 || query.getAll("through").length > 1;
  const after = query.get("after");
  const through = query.get("through") ?? encode(head);
  if (invalid || (after === null && query.has("through"))) throw new HttpError(400, "invalid-request");
  if (after === null) return { through, changes: [] };
  const from = cursor(after);
  const to = cursor(through);
  if (from === head && to === head) return { through, changes: [] };
  const lineage = head === null ? [] : await git.firstParent(head);
  const pos = (id: string | null) => id === null ? lineage.length : lineage.indexOf(id);
  if (pos(from) < 0 || pos(to) < 0 || pos(from) < pos(to)) throw new HttpError(409, "outfit-cursor-lost");
  if (from === to || to === null) return { through, changes: [] };

  const commits = (await git.paths(to, { after: from ?? undefined, path: WARDROBE })).reverse()
    .filter((commit) => !commit.wardrobeMigration && !commit.avatarSeed);
  const ids = [...new Set(commits.flatMap(({ files }) => files.flatMap(({ oldBlob, newBlob }) => [oldBlob, newBlob].filter((id): id is string => id !== undefined))))];
  const sizes = await git.sizes(ids);
  const blobs = await git.blobs([...sizes].flatMap(([id, bytes]) => bytes <= AVATAR_YAML_MAX ? [{ id, bytes }] : []));
  const worn = (id: string | undefined) => {
    const bytes = id === undefined ? undefined : blobs.get(id);
    return bytes && wearing(outfits(bytes));
  };
  const changed: { commit: string; change: OutfitChange }[] = [];
  for (const { id, at, files } of commits) {
    const file = files.find((file) => file.path === WARDROBE);
    if (!file) continue;
    const outfit = worn(file.newBlob);
    if (!outfit || worn(file.oldBlob)?.id === outfit.id) continue;
    if (Date.parse(at) < now - RETAIN_MS) throw new HttpError(409, "outfit-cursor-lost");
    changed.push({ commit: id, change: { id: changeId(id), occurred_at: at, outfit: outfitRef(outfit) } });
  }
  const page: OutfitChangesPage = { through, changes: [] };
  for (const [index, entry] of changed.entries()) {
    const changes = [...page.changes, entry.change];
    const next = index + 1 < changed.length ? encode(entry.commit) : undefined;
    const candidate = { through, changes, ...(next ? { next } : {}) };
    if (changes.length > OUTFIT_CHANGES_PAGE_MAX || Buffer.byteLength(JSON.stringify(candidate)) > OUTFIT_CHANGES_PAGE_MAX_BYTES) break;
    page.changes = candidate.changes;
    page.next = next;
  }
  if (page.next === undefined) delete page.next;
  return page;
}
