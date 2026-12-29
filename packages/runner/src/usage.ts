import { randomUUID } from "node:crypto";
import { closeSync, constants, fstatSync, lstatSync, openSync, readdirSync, readSync, type Dirent } from "node:fs";
import { mkdir, readFile } from "node:fs/promises";
import { join, relative } from "node:path";

import { isSubAgentName, type UsageReportRequest, type UsageSample } from "@penelope/contract";
import { type Backend, BackendError, type Without } from "@penelope/sandbox-client";

import type { Config } from "./config.ts";
import { type Position, type SessionPurpose, usageSample } from "./usage-sample.ts";
import { writeAtomic } from "./util.ts";

type Paths = Pick<Config, "home" | "sessionDir" | "subAgentDir">;
type Session = { file: string; purpose: SessionPurpose };
type Log = (line: string) => void;
type SavedPosition = Position & { reset?: true };
type Checkpoint = { positions: Record<string, SavedPosition>; pending?: Without<UsageReportRequest> };
const BATCH_SIZE = 100;

function directory(path: string): Dirent[] {
  try {
    return lstatSync(path).isDirectory() ? readdirSync(path, { withFileTypes: true }) : [];
  } catch {
    return [];
  }
}

function* sessions({ sessionDir, subAgentDir }: Paths): Generator<Session> {
  function* files(dir: string, purpose: SessionPurpose): Generator<Session> {
    for (const entry of directory(dir)) {
      if (entry.isFile() && entry.name.endsWith(".jsonl")) yield { file: join(dir, entry.name), purpose };
      if (purpose === "turn" && entry.isDirectory() && (entry.name === "verifier" || entry.name === "curator" || entry.name === "summarizer")) {
        yield* files(join(dir, entry.name), "night");
      }
    }
  }
  yield* files(sessionDir, "turn");
  for (const entry of directory(subAgentDir)) {
    if (entry.isDirectory() && isSubAgentName(entry.name)) yield* files(join(subAgentDir, entry.name), "sub_agent");
  }
}

function* lines(fd: number, offset: number, end: number) {
  let parts: Buffer[] = [];
  while (offset < end) {
    const buffer = Buffer.allocUnsafe(Math.min(65536, end - offset));
    const length = readSync(fd, buffer, 0, buffer.length, offset);
    if (!length) throw new Error("short read");
    const bytes = buffer.subarray(0, length);
    let start = 0;
    for (let lf = bytes.indexOf(10); lf !== -1; lf = bytes.indexOf(10, start)) {
      parts.push(bytes.subarray(start, lf));
      start = lf + 1;
      yield { line: parts.length === 1 ? parts[0]! : Buffer.concat(parts), next: offset + start };
      parts = [];
    }
    if (start < length) parts.push(bytes.subarray(start));
    offset += length;
  }
}

const utf8 = new TextDecoder("utf-8", { fatal: true });
const beginning = (): Position => ({ offset: 0, reflection: false, model: "unknown" });

function readBatch(session: Session, from: SavedPosition, limit: number, log: Log) {
  const fd = openSync(session.file, constants.O_RDONLY | constants.O_NOFOLLOW);
  try {
    const { size } = fstatSync(fd);
    const previous = Buffer.alloc(1);
    if (from.offset > size || (from.offset > 0 && (readSync(fd, previous, 0, 1, from.offset - 1) !== 1 || previous[0] !== 10))) {
      if (from.reset && from.offset === size) return;
      log("usage: 1 position reset");
      return { position: { ...beginning(), offset: size, reset: true as const }, entries: [] };
    }
    const position = { offset: from.offset, model: from.model, reflection: from.reflection };
    const entries: UsageSample[] = [];
    for (const { line, next } of lines(fd, position.offset, size)) {
      position.offset = next;
      let entry: unknown;
      try {
        entry = JSON.parse(utf8.decode(line));
      } catch {
        continue;
      }
      const sample = usageSample(entry, position, session.purpose);
      if (sample) entries.push(sample);
      if (entries.length === limit) break;
    }
    if (position.offset !== from.offset) return { position, entries };
  } finally {
    closeSync(fd);
  }
}

async function restore(path: string): Promise<Checkpoint> {
  try {
    return JSON.parse(await readFile(path, "utf8"));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return { positions: {} };
    throw error;
  }
}

export async function collectUsage(paths: Paths, backend: Backend, log: Log): Promise<void> {
  try {
    await sweep(paths, backend, log);
  } catch {
    log("usage: 1 scan failed");
  }
}

async function sweep(paths: Paths, backend: Backend, log: Log): Promise<void> {
  const dir = join(paths.home, ".pi");
  await mkdir(dir, { recursive: true, mode: 0o700 });
  const path = join(dir, "penelope-usage.json");
  const state = await restore(path);
  const save = () => writeAtomic(path, JSON.stringify(state));
  const deliver = async () => {
    if (!state.pending) return;
    try {
      await backend.reportUsage(state.pending, AbortSignal.timeout(30_000));
    } catch (error) {
      if (!(error instanceof BackendError && error.status === 400)) throw error;
      log(`usage: ${state.pending.entries.length} samples rejected`);
    }
    delete state.pending;
    await save();
  };
  await deliver();
  const entries: UsageSample[] = [];
  let changed = false;
  const flush = async () => {
    const [first, ...rest] = entries;
    if (first) state.pending = { report_id: randomUUID(), entries: [first, ...rest] };
    await save();
    await deliver();
    entries.length = 0;
    changed = false;
  };
  for (const session of sessions(paths)) {
    const key = relative(paths.home, session.file);
    for (;;) {
      const from = state.positions[key] ?? beginning();
      let batch;
      try {
        batch = readBatch(session, from, BATCH_SIZE - entries.length, log);
      } catch {
        log("usage: 1 file unreadable");
        break;
      }
      if (!batch) break;
      state.positions[key] = batch.position;
      changed = true;
      entries.push(...batch.entries);
      if (entries.length < BATCH_SIZE) break;
      await flush();
    }
  }
  if (changed) await flush();
}
