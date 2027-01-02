import { execFile } from "node:child_process";
import { readFile } from "node:fs/promises";
import { basename, dirname, join, resolve } from "node:path";
import { promisify } from "node:util";

import { dayIn } from "@penelope/contract";
import { normalizeIdentifier } from "micromark-util-normalize-identifier";

import { memoryLink, memoryMarkdown } from "./memory-markdown.ts";
import { recentReadCutoff, type MemoryRead } from "./memory-reads.ts";
import { isReviewTopic } from "./memory-review.ts";
import { isRecent, type MemoryFile } from "./night-memory.ts";
import { gitReadEnv } from "./util.ts";

const run = promisify(execFile);
type Dates = { changed?: string; night?: string };
type Section = [heading: string, lines: number];
type Shape = { sections: Section[]; broken: Set<string>; outgoing: Set<string> };
const INDEX_TARGET = 8192;
const BODY_TARGET = 15_000;

/** Read only commit dates, the night-stage trailer and NUL-delimited paths, newest first. */
async function commitDates(root: string, paths: Set<string>): Promise<Map<string, Dates>> {
  const dates = new Map<string, Dates>();
  if (paths.size === 0) return dates;
  const result = await run("git", ["-C", root, "-c", `safe.directory=${root}`, "--git-dir=.git",
    "log", "--first-parent", "--no-renames", "--name-only", "-z",
    "--format=%x00%cI%x00%(trailers:key=Night-stage,valueonly,separator=%x2C)%x00", "HEAD", "--"], {
    env: gitReadEnv(process.env.PATH ?? "/usr/bin:/bin"),
    maxBuffer: 8 * 1024 * 1024, timeout: 5_000,
  }).catch(() => undefined);
  // An empty, unreadable or unusually large history does not suppress the working-tree map.
  if (!result) return dates;
  const fields = result.stdout.split("\0");
  const localDay = dayIn();
  let day: string | undefined;
  let night = false;
  for (let i = 0; i < fields.length - 1; i++) {
    const field = fields[i]!;
    if (field === "") {
      day = localDay(Date.parse(fields[++i]!));
      const stage = fields[++i];
      night = stage === "verifier" || stage === "curator";
      i++; // The format terminator; Git adds a newline before the first path.
      if (fields[i + 1]?.startsWith("\n")) fields[i + 1] = fields[i + 1]!.slice(1);
    } else if (paths.has(field) && day) {
      const entry = dates.get(field) ?? {};
      entry.changed ??= day;
      if (night) entry.night ??= day;
      dates.set(field, entry);
    }
  }
  return dates;
}

type LinkUse = { label?: string; reference?: string; destination?: string };

async function markdownShape(root: string, path: string): Promise<{ sections: Section[]; links: string[] }> {
  const sections: Section[] = [];
  const links: string[] = [];
  if (!/\.md$/i.test(path)) return { sections, links };
  const body = await readFile(join(root, path), "utf8").catch(() => undefined);
  if (body === undefined) return { sections, links };
  const { text, events } = memoryMarkdown(body);
  const definitions = new Map<string, string>();
  const uses: LinkUse[] = [];
  const open: LinkUse[] = []; // An image may occur inside another link's label.
  let definition: LinkUse = {};
  let sectionAt = 0;
  let nested = 0;
  for (const [action, token, context] of events) {
    const { type, start, end } = token;
    if (type === "blockQuote" || type === "listOrdered" || type === "listUnordered") {
      nested += action === "enter" ? 1 : -1;
    } else if (type === "link" || type === "image") {
      if (action === "enter") {
        const use: LinkUse = {};
        uses.push(use);
        open.push(use);
      } else open.pop();
    } else if (type === "definition" && action === "exit") {
      const id = normalizeIdentifier(definition.label ?? "");
      if (!definitions.has(id)) definitions.set(id, definition.destination ?? "");
      definition = {};
    } else if (action === "enter") {
      if ((type === "atxHeading" || type === "setextHeading") && nested === 0) {
        if (sectionAt) sections.at(-1)![1] = start.line - sectionAt;
        sectionAt = start.line;
        sections.push(["", 0]);
      } else if ((type === "atxHeadingText" || type === "setextHeadingText") && nested === 0) {
        const label = context.sliceSerialize(token).replace(/\s+/g, " ").trim();
        sections.at(-1)![0] = label.length > 80 ? `${label.slice(0, 79)}…` : label;
      } else if (type === "definitionLabelString") {
        definition.label = context.sliceSerialize(token);
      } else if (type === "definitionDestinationString") {
        definition.destination = text.slice(start.offset, end.offset);
      } else {
        const use = open.at(-1);
        if (!use) continue;
        if (type === "labelText") use.label = context.sliceSerialize(token);
        if (type === "referenceString") use.reference = context.sliceSerialize(token);
        if (type === "resource") use.destination = ""; // An empty inline destination is not a reference.
        if (type === "resourceDestinationString") use.destination = text.slice(start.offset, end.offset);
      }
    }
  }
  if (sectionAt) {
    const lines = text.split(/\r\n?|\n/).length - Number(/[\r\n]$/.test(text));
    sections.at(-1)![1] = lines + 1 - sectionAt;
  }
  // Count actual uses, not unused definitions, in the order they appear.
  for (const use of uses) {
    const raw = use.destination ?? definitions.get(normalizeIdentifier(use.reference ?? use.label ?? ""));
    const target = raw === undefined ? undefined : memoryLink(root, path, raw)?.target;
    if (target !== undefined) links.push(target);
  }
  return { sections, links };
}

function indexCoverage(files: MemoryFile[], shapes: ReadonlyMap<string, Shape>) {
  const candidates = files.filter(({ path }) =>
    path === "INDEX.md" || isReviewTopic(path) || (path.startsWith("archive/") && /\.md$/i.test(path)));
  const indexes = new Set<string>();
  const bodies = new Set<string>();
  const largeIndexes: [string, number][] = [];
  const largeBodies: [string, number][] = [];
  for (const { path, bytes } of candidates) {
    const folder = path.replace(/\.md$/i, "/");
    const linksToChild = bytes <= BODY_TARGET && [...shapes.get(path)!.outgoing].some((target) =>
      target.startsWith(folder) && shapes.has(target));
    if (basename(path) === "INDEX.md" || linksToChild) {
      indexes.add(path);
      if (bytes > INDEX_TARGET) largeIndexes.push([path, bytes]);
    } else {
      bodies.add(path);
      if (bytes > BODY_TARGET) largeBodies.push([path, bytes]);
    }
  }

  const reached = new Set<string>();
  if (indexes.has("INDEX.md")) reached.add("INDEX.md");
  for (const path of reached) {
    if (!indexes.has(path)) continue;
    for (const target of shapes.get(path)!.outgoing) {
      if (shapes.has(target)) reached.add(target);
    }
  }
  const missing = candidates.filter(({ path }) => !reached.has(path)).map(({ path }) => path);
  const report = [
    `Files not reachable through indexes from INDEX.md: ${JSON.stringify(missing)}`,
    `Indexes over ${INDEX_TARGET} bytes [path, bytes]: ${JSON.stringify(largeIndexes)}`,
    `Bodies over ${BODY_TARGET} bytes [path, bytes]: ${JSON.stringify(largeBodies)}`,
  ].join("\n");
  return { bodies, report };
}

/** One compact row per file; group filenames by directory without dropping any files. */
export async function memoryMap(
  root: string, files: MemoryFile[], reads: MemoryRead[], today: string, lastBodyReads?: ReadonlyMap<string, string>,
) {
  root = resolve(root);
  const paths = new Set(files.map(({ path }) => path));
  const dirs = new Set([""]);
  for (const path of paths) {
    for (let dir = dirname(path); dir !== "." && !dirs.has(dir); dir = dirname(dir)) dirs.add(dir);
  }
  const dates = commitDates(root, paths);
  const inbound = new Map<string, number>();
  const shapes = new Map<string, Shape>();
  for (const path of paths) {
    const { sections, links } = await markdownShape(root, path);
    const broken = new Set<string>();
    const outgoing = new Set<string>();
    for (const target of links) {
      if (target === path || isRecent(target)) continue;
      if (paths.has(target)) inbound.set(target, (inbound.get(target) ?? 0) + 1);
      if (paths.has(target) || dirs.has(target)) outgoing.add(target);
      else broken.add(target);
    }
    shapes.set(path, { sections, broken, outgoing });
  }
  const coverage = lastBodyReads && indexCoverage(files, shapes);
  const history = await dates;
  const byPath = new Map(reads.map(({ path, dates }) => [path, dates]));
  const since = recentReadCutoff(today);
  const groups = new Map<string, string[]>();
  for (const { path, bytes } of files) {
    const dir = dirname(path);
    const group = groups.get(dir) ?? [];
    const readDates = byPath.get(path) ?? [];
    const { sections, broken, outgoing } = shapes.get(path)!;
    const { changed, night } = history.get(path) ?? {};
    const row = [basename(path), bytes, changed ?? null, night ?? null,
      readDates.at(-1) ?? null, readDates.filter((date) => date >= since && date <= today).length,
      inbound.get(path) ?? 0, sections, [...broken], [...outgoing]];
    if (coverage?.bodies.has(path)) row.push(lastBodyReads?.get(path) ?? null);
    group.push(JSON.stringify(row));
    groups.set(dir, group);
  }
  const text = [
    "# Memory map",
    `Directories and filenames are relative to the memory root. Each row has [file, bytes, last committed change, last night-worker write, last daytime reference, daytime references in 30 days, incoming links, headings with line counts, broken link targets, reachable outgoing link targets${coverage ? ", last curator read (bodies only)" : ""}]. References are a usage estimate, not an exact read count. Dates use the deployment's time zone. Older read dates may be UTC. Null means unknown or not recorded. Zero incoming links means no links from other files.`,
    ...[...groups].map(([dir, rows]) => `${JSON.stringify(dir === "." ? "./" : `${dir}/`)}\n${rows.join("\n")}`),
  ].join("\n\n");
  return coverage ? { text: `${text}\n\n${coverage.report}`, bodies: coverage.bodies } : { text };
}
