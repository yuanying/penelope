import { readdir, readFile, stat } from "node:fs/promises";
import { join } from "node:path";

import { DEFAULT_CONNECTORS_DIR, configuredHttpUrl, isBearerToken } from "@penelope/sandbox-client";
import { parse } from "yaml";

type Entry = Partial<Record<"name" | "label" | "url" | "token", unknown>>;
type Destination = { name: string; label: string; url: string; token: string };

export const destinationLine = (text: string) => text.replace(/[\p{Cc}\p{Cs}\u2028\u2029\u202A-\u202E\u2066-\u2069]/gu, " ");

async function destinations(dir: string) {
  const entries: Entry[] = [];
  let incomplete = false;
  for (const file of (await readdir(dir)).sort()) {
    if (file.startsWith(".") || !file.endsWith(".md")) continue;
    try {
      const path = join(dir, file);
      if (!(await stat(path)).isFile()) continue;
      const source = await readFile(path, "utf8");
      if (!/^---[ \t]*\r?\n/.test(source)) continue;
      const header = /^---[ \t]*\r?\n([\s\S]*?)^---[ \t]*\r?$/m.exec(source);
      if (!header) throw new Error();
      const data = parse(header[1]!);
      if (data?.a2a === undefined) continue;
      if (!Array.isArray(data.a2a)) throw new Error();
      for (const entry of data.a2a) {
        if (!entry || typeof entry !== "object" || Array.isArray(entry)) incomplete = true;
        else entries.push(entry);
      }
    } catch {
      incomplete = true;
    }
  }
  return { entries, incomplete };
}

export async function a2aDestination(name: string, env: Readonly<Record<string, string | undefined>>): Promise<Destination | { error: string }> {
  const dir = env.PENELOPE_CONNECTORS_DIR || DEFAULT_CONNECTORS_DIR;
  const { entries, incomplete } = await destinations(dir).catch(() => ({ entries: [], incomplete: true }));
  const matches = entries.filter((entry) => entry.name === name || entry.label === name);
  const entry = matches.length === 1 ? matches[0] : undefined;
  const raw = entry?.url;
  const url = typeof raw === "string" && /^https?:\/\//i.test(raw) ? configuredHttpUrl(raw, "root")?.href : undefined;
  const key = entry?.token;
  const token = typeof key === "string" && /^[A-Za-z_][A-Za-z0-9_]*$/.test(key) && Object.hasOwn(env, key) ? env[key] : undefined;
  if (incomplete || !entry || typeof entry.name !== "string" || !/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$/.test(entry.name)
      || typeof entry.label !== "string" || !entry.label.trim() || entry.label.length > 100 || !isBearerToken(token) || !url) {
    const names = entries.map(({ name }) => typeof name === "string" ? destinationLine(name) : "").filter(Boolean);
    return { error: `No request sent: ${incomplete ? "could not read all A2A connector settings" : matches.length > 1 ? "agent name is ambiguous" : "agent is not configured with a name, label, URL and token"}. Candidates: ${names.join(", ") || "(none)"}` };
  }
  return { name: entry.name, label: entry.label, url, token };
}
