import { readFile } from "node:fs/promises";
import { join } from "node:path";

import { WARDROBE_NAMED_POSES_MAX, WARDROBE_OUTFITS_MAX, WARDROBE_POSES_MAX, WARDROBE_SAMPLE_MAX_BYTES } from "@penelope/contract";

import type { MemoryGit, TreeObject } from "./memory-git.ts";
import type { Memory } from "./memory.ts";
import { AVATAR_YAML_MAX, outfits, POSES, poses, WARDROBE } from "./wardrobe-format.ts";
import type { Stored, WardrobeStore } from "./wardrobe-store.ts";
import { sampleWebp } from "./wardrobe-webp.ts";

const paths = [WARDROBE, POSES, "avatar/wardrobe", "avatar/poses"];
export type ImportBlock = "wardrobe-dirty" | "wardrobe-unreadable";

export async function migrateWardrobe(
  memory: Memory, git: MemoryGit, store: WardrobeStore, head: string, defaults: readonly string[], log: (line: string) => void, imported: () => void,
): Promise<ImportBlock | undefined> {
  const state = store.migration();
  if (state?.memory_cleared_at) return;
  const entries = await git.treeObjects(head, paths);
  let movedFrom = state?.moved_from;
  if (!state) {
    const hasLists = entries.has(WARDROBE) || entries.has(POSES);
    const move = hasLists ? undefined : await git.wardrobeMove(head);
    movedFrom = hasLists ? head : move?.parent ?? null;
    if (hasLists && !(await memory.cleanPaths(paths))) return "wardrobe-dirty";
    const source = move ? await git.treeObjects(move.parent, paths) : entries;
    const [clothesBytes, poseBytes] = await Promise.all([
      blob(git, source.get(WARDROBE), AVATAR_YAML_MAX),
      source.has(POSES) ? blob(git, source.get(POSES), AVATAR_YAML_MAX) : defaultPoses(defaults),
    ]);
    const clothing = clothesBytes && outfits(clothesBytes, { legacy: true });
    const ideas = poseBytes && poses(poseBytes, { legacy: source.has(POSES) });
    if ((source.has(WARDROBE) && !clothing) || ((source.has(POSES) || poseBytes) && !ideas)) {
      log("wardrobe: skipped migration because a list was unreadable");
      return "wardrobe-unreadable";
    }
    const clothes = clothing?.items.slice(0, WARDROBE_OUTFITS_MAX) ?? [];
    let named = 0;
    const choices = (ideas?.items ?? []).filter((item) => !item.named || ++named <= WARDROBE_NAMED_POSES_MAX).slice(0, WARDROBE_POSES_MAX);
    const rejectedSamples: string[] = [];
    const written = new Set<string>();
    const withSamples = async <T extends { id: string }>(items: T[], dir: string): Promise<Stored<T>[]> => {
      const found: Stored<T>[] = [];
      for (let start = 0; start < items.length; start += 8) {
        const batch = items.slice(start, start + 8).map((item) => ({ item, entry: source.get(`avatar/${dir}/${item.id}.webp`) }));
        const blobs = await git.blobs(batch.flatMap(({ entry }) =>
          entry && (entry.mode === "100644" || entry.mode === "100755") && entry.bytes <= WARDROBE_SAMPLE_MAX_BYTES ? [entry] : []));
        for (const { item, entry } of batch) {
          const bytes = entry && blobs.get(entry.id);
          const sample = bytes && sampleWebp(bytes) ? store.putFile(bytes) : null;
          if (sample) written.add(sample);
          else if (entry) rejectedSamples.push(`${dir}/${item.id}`);
          found.push({ item, sample });
        }
      }
      return found;
    };
    try {
      const gear = await withSamples(clothes, "wardrobe");
      const sketches = await withSamples(choices, "poses");
      // The sandbox may have edited a legacy path while the objects were being read.
      if (hasLists && !(await memory.cleanPaths(paths))) return "wardrobe-dirty";
      const wearing = clothes.find(({ id }) => id === clothing?.wearing)?.id ?? null;
      store.import({ wearing, outfits: gear, poses: sketches }, movedFrom);
    } finally {
      for (const hash of written) store.forget(hash);
    }
    for (const [kind, list, selected] of [["outfits", clothing, clothes], ["poses", ideas, choices]] as const) {
      if (!list) continue;
      const kept = new Set(selected.map(({ id }) => id));
      const normalized = list.normalized.filter((id) => kept.has(id));
      const rejected = new Set([...list.rejected, ...list.items.map(({ id }) => id).filter((id) => !kept.has(id))]);
      if (normalized.length) log(`wardrobe: normalized legacy ${kind}: ${normalized.join(", ")}`);
      if (rejected.delete(null)) log(`wardrobe: skipped legacy ${kind} without valid IDs`);
      if (rejected.size) log(`wardrobe: skipped legacy ${kind}: ${[...rejected].join(", ")}`);
    }
    if (rejectedSamples.length) log(`wardrobe: skipped legacy samples: ${rejectedSamples.join(", ")}`);
    imported();
  }

  if (entries.size) {
    if (!(await memory.cleanPaths(paths))) return;
    if (!(await memory.clearWardrobe(head, paths, entries))) return;
  } else {
    const move = await git.wardrobeMove(head, movedFrom ?? undefined);
    if (move) await memory.finishWardrobeMove(head, paths, await git.treeObjects(move.parent, paths));
  }
  store.cleared();
}

export async function blob(git: MemoryGit, entry: TreeObject | undefined, max: number): Promise<Buffer | undefined> {
  if (entry && (entry.mode === "100644" || entry.mode === "100755") && entry.bytes <= max) return (await git.blobs([entry])).get(entry.id);
}

async function defaultPoses(dirs: readonly string[]): Promise<Buffer | undefined> {
  for (const dir of dirs) {
    try { return await readFile(join(dir, "poses.yaml")); }
    catch (error) { if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error; }
  }
}
