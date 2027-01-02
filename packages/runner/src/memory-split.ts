import { open, readdir, rename, unlink } from "node:fs/promises";
import { basename, dirname, join } from "node:path";

import { defineTool, type ToolDefinition } from "@earendil-works/pi-coding-agent";
import { Type, type Static } from "typebox";

import { BODY_TARGET, markdownShape } from "./memory-map.ts";
import { memoryLink } from "./memory-markdown.ts";
import { repairBody } from "./memory-moves.ts";
import { isReviewPath } from "./memory-review.ts";
import { withMemoryDirectory, withMemoryFile, withPlainFile } from "./memory-snapshot.ts";
import type { MemoryFile } from "./night-memory.ts";
import { textPage } from "./night-text.ts";

export type SplitAttempt = { date: string; result: "kept" | "failed"; bytes: number };

function childFolder(path: string) {
  if (!isReviewPath(path) || basename(path) === "INDEX.md" || path.startsWith("recent/")) return;
  const folder = path.slice(0, -3);
  if (/^(diary|archive|goals|skills|agents|extensions|recent|avatar)$/.test(folder)) return;
  if (folder.split("/").some((part) => !part || part === "." || part === ".." || part === ".git")) return;
  return folder;
}

export function splitCandidates(files: MemoryFile[], attempts: ReadonlyMap<string, SplitAttempt>) {
  return files.filter(({ path, bytes }) => {
    if (bytes <= BODY_TARGET || !childFolder(path)) return false;
    const last = attempts.get(path);
    return last?.result !== "kept" || bytes - last.bytes >= BODY_TARGET;
  }).sort((a, b) =>
    (attempts.get(a.path)?.date ?? "").localeCompare(attempts.get(b.path)?.date ?? "")
    || b.bytes - a.bytes || a.path.localeCompare(b.path)
  ).slice(0, 3);
}

const cut = Type.Object({ start: Type.Integer({ minimum: 1 }), child: Type.String() });

const sourceLines = (body: string) => body.split(/(?<=\n)|(?<=\r)(?!\n)/);

async function* numberedLines(body: string): AsyncGenerator<[number, string]> {
  for (const [i, line] of sourceLines(body).entries()) yield [i + 1, line.replace(/[\r\n]+$/, "")];
}

function partition(root: string, path: string, body: string, cuts: Static<typeof cut>[]) {
  const adjusted = repairBody(body, (raw) => {
    const link = memoryLink(root, path, raw);
    return link?.target !== undefined && link.prefix === undefined ? `../${raw}` : raw;
  });
  const lines = sourceLines(adjusted);
  const children = new Map<string, string[]>();
  if (cuts[0]?.start !== 1) throw new Error("The first cut must start on line 1.");
  for (const [i, { start, child }] of cuts.entries()) {
    const end = cuts[i + 1]?.start ?? lines.length + 1;
    if (!Number.isInteger(start) || start >= end || end > lines.length + 1) throw new Error("Invalid cut lines.");
    if (!/^[^/\\\0\r\n]+\.md$/i.test(child) || child === "INDEX.md" || Buffer.byteLength(child) > 255) {
      throw new Error(`Invalid child filename: ${JSON.stringify(child)}`);
    }
    const parts = children.get(child) ?? [];
    parts.push(lines.slice(start - 1, end - 1).join(""));
    children.set(child, parts);
  }
  if (children.size < 2) throw new Error("A split needs at least two children.");
  return children;
}

async function checkChildren(root: string, path: string, folder: string, parent: string, names: string[]) {
  const links = new Set(markdownShape(root, path, parent).links);
  const missing = names.filter((name) => !links.has(join(folder, name)));
  if (missing.length) throw new Error(`Missing links in the parent to: ${JSON.stringify(missing)}`);
  const existing: string[] = await withMemoryDirectory(join(root, folder), (dir) => readdir(dir)).catch((error: NodeJS.ErrnoException) => {
    if (error.code !== "ENOENT") throw error;
    return [];
  });
  const taken = names.filter((name) => existing.includes(name));
  if (taken.length) throw new Error(`Child names already taken: ${JSON.stringify(taken)}`);
}

async function publish(path: string, folder: string, before: Buffer, parent: string, children: Map<string, string[]>) {
  await withMemoryDirectory(dirname(path), async (dir) => {
    const target = join(dir, basename(path));
    const temp = join(dir, `.${basename(path)}.split.tmp`);
    await unlink(temp).catch((error: NodeJS.ErrnoException) => {
      if (error.code !== "ENOENT") throw error;
    });
    await withMemoryDirectory(folder, async (dest) => {
      const created: string[] = [];
      const create = async (name: string, content: string) => {
        const file = await open(name, "wx");
        created.push(name);
        try {
          await file.writeFile(content);
        } finally {
          await file.close();
        }
      };
      try {
        for (const [name, parts] of children) await create(join(dest, name), parts.join(""));
        await create(temp, parent);
        const current = await withPlainFile(target, (file) => file.readFile());
        if (!current.equals(before)) throw new Error("The source changed during the split.");
        await rename(temp, target);
      } catch (error) {
        await Promise.allSettled(created.map((name) => unlink(name)));
        throw error;
      }
    }, true);
  });
}

const text = (value: string) => ({ content: [{ type: "text" as const, text: value }], details: undefined });

export async function splitTools(root: string, path: string, files: MemoryFile[] = []) {
  const folder = childFolder(path);
  if (!folder) throw new Error("Not a splittable memory path.");
  const before = await withMemoryFile(join(root, path), (file) => file.readFile());
  const body = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(before);
  const { headings, lines } = markdownShape(root, path, body);
  const taken = files.filter((file) => dirname(file.path) === folder).map((file) => basename(file.path));
  const input = [
    `Source: ${JSON.stringify(path)} (${lines} lines).`,
    `Child folder relative to the parent page: ${JSON.stringify(basename(folder) + "/")}. Names already taken: ${JSON.stringify(taken)}.`,
    `Headings [start line, heading]: ${JSON.stringify(headings)}`,
  ].join("\n");
  let decision: "kept" | "split" | "failed" | undefined;
  const tools: ToolDefinition[] = [
    defineTool({
      name: "read", label: "read", description: "Read numbered lines of the source. Use the reported offset and column to continue.",
      parameters: Type.Object({
        offset: Type.Optional(Type.Integer({ minimum: 1 })), column: Type.Optional(Type.Integer({ minimum: 1 })),
        limit: Type.Optional(Type.Integer({ minimum: 1 })),
      }),
      async execute(_id, { offset = 1, column = 1, limit = 100 }) {
        return text(await textPage(numberedLines(body), offset, column, limit, true));
      },
    }),
    defineTool({
      name: "split", label: "split", executionMode: "sequential",
      description: "Replace the source with the complete parent page and copy its lines to new children. Each cut gives a start line and a bare .md filename other than INDEX.md. Start at 1 and use increasing line numbers. Repeat a filename to group distant sections in order.",
      parameters: Type.Object({ parent: Type.String({ minLength: 1 }), cuts: Type.Array(cut, { minItems: 2 }) }),
      async execute(_id, { parent, cuts }) {
        if (decision) throw new Error("Already answered.");
        const children = partition(root, path, body, cuts);
        await checkChildren(root, path, folder, parent, [...children.keys()]);
        decision = "failed";
        await publish(join(root, path), join(root, folder), before, parent, children);
        decision = "split";
        return text("Split published.");
      },
    }),
    defineTool({
      name: "keep", label: "keep", executionMode: "sequential",
      description: "Leave the source intact as one topic.", parameters: Type.Object({}),
      async execute() {
        if (decision) throw new Error("Already answered.");
        decision = "kept";
        return text("Kept intact.");
      },
    }),
  ];
  return { tools, input, decision: () => decision ?? "failed" };
}
