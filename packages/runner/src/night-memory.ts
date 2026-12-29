import { createHash } from "node:crypto";
import { createReadStream, type Dirent } from "node:fs";
import { readdir } from "node:fs/promises";
import { join } from "node:path";

/** Only paths, lengths and fingerprints are kept between nights, not the file contents. */
export type MemoryFile = { path: string; bytes: number; sha256: string };

/** The original transcripts for a daytime session and the time window of its events. */
export interface DaytimeRecords {
  main: string;
  subAgents: string[];
  started: string;
  ended: string;
}

export const isRecent = (path: string) => path === "recent" || path.startsWith("recent/");

export async function* memoryEntries(root: string, dir = ""): AsyncGenerator<{ path: string; entry: Dirent }> {
  for (const entry of await readdir(join(root, dir), { withFileTypes: true })) {
    if (entry.name === ".git") continue;
    const path = join(dir, entry.name);
    if (isRecent(path)) continue;
    yield { path, entry };
    if (entry.isDirectory()) yield* memoryEntries(root, path);
  }
}

export async function memorySnapshot(root: string): Promise<MemoryFile[]> {
  const files: MemoryFile[] = [];
  for await (const { path, entry } of memoryEntries(root)) {
    if (!entry.isFile()) continue;
    const hash = createHash("sha256");
    let bytes = 0;
    for await (const chunk of createReadStream(join(root, path))) {
      hash.update(chunk);
      bytes += chunk.length;
    }
    files.push({ path, bytes, sha256: hash.digest("hex") });
  }
  return files.sort((a, b) => a.path.localeCompare(b.path));
}

export function memoryChanges(before: MemoryFile[] | undefined, now: MemoryFile[]): string[] {
  if (!before) return now.map((file) => file.path);
  const old = new Map(before.filter(({ path }) => !isRecent(path)).map((file) => [file.path, file.sha256]));
  const changed = now.filter((file) => {
    const hash = old.get(file.path);
    old.delete(file.path);
    return hash !== file.sha256;
  });
  return [...changed.map((file) => file.path), ...old.keys()].sort();
}
