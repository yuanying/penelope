import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { constants } from "node:fs";
import { link, lstat, open, rename, unlink } from "node:fs/promises";
import { basename, dirname, join, relative, resolve } from "node:path";
import { Readable } from "node:stream";
import { promisify } from "node:util";

import { defineTool, type ToolDefinition } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";

import { withMemoryDirectory, withMemoryFile, withPlainFile } from "./memory-snapshot.ts";
import { textLines, textPage } from "./night-text.ts";
import { gitReadEnv } from "./util.ts";

export const fingerprint = (body: Buffer) => createHash("sha256").update(body).digest("hex");

export async function readSummary(root: string, path: string) {
  return withMemoryFile(join(root, path), (file) => file.readFile()).catch((error: NodeJS.ErrnoException) => {
    if (error.code !== "ENOENT") throw error;
    return undefined;
  });
}

export async function originalSummary(root: string, path: string, hash: string): Promise<Buffer> {
  const git = (...args: string[]) => promisify(execFile)("git", [
    "-C", root, "--no-replace-objects", "-c", `safe.directory=${root}`, "--git-dir=.git", ...args,
  ], { env: gitReadEnv(), encoding: "buffer", timeout: 5_000, maxBuffer: 16 * 1024 * 1024 });
  const log = await git("log", "--first-parent", "--diff-filter=AM", "--format=%H", "HEAD", "--", path);
  for (const commit of log.stdout.toString().trim().split("\n")) {
    const { stdout } = await git("cat-file", "blob", `${commit}:${path}`);
    if (fingerprint(stdout) === hash) return stdout;
  }
  throw new Error("The summary before the failed write is not in Git.");
}

function temporary(path: string, hash: string) {
  if (!/^[a-f0-9]{64}$/.test(hash)) throw new Error("Invalid summary fingerprint.");
  return `.${basename(path)}.${hash}.tmp`;
}

export async function discardTemporary(root: string, path: string, hash: string) {
  await withMemoryDirectory(join(root, dirname(path)), (dir) => unlink(join(dir, temporary(path, hash))))
    .catch((error: NodeJS.ErrnoException) => {
      if (error.code !== "ENOENT") throw error;
    });
}

async function replace(path: string, before: Buffer | undefined, body: Buffer, hash: string) {
  await withMemoryDirectory(dirname(path), async (dir) => {
    const target = join(dir, basename(path));
    const temp = join(dir, temporary(path, hash));
    const file = await open(temp, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW);
    let renamed = false;
    try {
      try {
        let position = 0;
        while (position < body.length) {
          const { bytesWritten } = await file.write(body, position, body.length - position, position);
          if (!bytesWritten) throw new Error("Could not write the summary.");
          position += bytesWritten;
        }
        const info = await lstat(temp);
        if (!info.isFile() || info.nlink !== 1 || info.ino !== (await file.stat()).ino) throw new Error("Invalid temporary file.");
      } finally {
        await file.close();
      }
      if (before === undefined) {
        // Unlike rename, link fails if someone created the destination during the turn.
        await link(temp, target);
      } else {
        const current = await withPlainFile(target, (input) => input.readFile());
        if (!current.equals(before)) throw new Error("Summary changed during the turn.");
        await rename(temp, target);
        renamed = true;
      }
    } finally {
      if (!renamed) await unlink(temp);
    }
  }, true);
}

const text = (value: string) => ({ content: [{ type: "text" as const, text: value }], details: undefined });

export function summaryTools(options: {
  root: string;
  path: string;
  before: Buffer | undefined;
  readable: Map<string, Buffer>;
  required: boolean;
  prepare: (next: string, before: string | undefined) => Promise<void>;
}) {
  const { root, path, readable, required, prepare } = options;
  const local = (name: string) => relative(root, resolve(root, name));
  let before = options.before;
  let decision: "written" | "unchanged" | "failed" | undefined;
  const tools: ToolDefinition[] = [
    defineTool({
      name: "read", label: "read", description: "Read an assigned file. Use the reported offset and column to continue.",
      parameters: Type.Object({
        path: Type.String(), offset: Type.Optional(Type.Integer({ minimum: 1 })), column: Type.Optional(Type.Integer({ minimum: 1 })),
      }),
      async execute(_id, { path, offset = 1, column = 1 }) {
        const body = readable.get(local(path));
        if (!body) throw new Error("Not a source for this summary.");
        return text(await textPage(textLines(Readable.from([body]), false), offset, column, 100));
      },
    }),
    defineTool({
      name: "write", label: "write", description: "Write the complete Markdown summary to the assigned output.",
      executionMode: "sequential",
      parameters: Type.Object({ path: Type.String(), content: Type.String({ minLength: 1 }) }),
      async execute(_id, args) {
        if (local(args.path) !== path || decision === "failed") throw new Error("Cannot write this file.");
        decision = "failed";
        const body = Buffer.from(args.content);
        const hash = fingerprint(body);
        await prepare(hash, before && fingerprint(before));
        await replace(join(root, path), before, body, hash);
        before = body;
        readable.set(path, body);
        decision = "written";
        return text("Written.");
      },
    }),
    defineTool({
      name: "unchanged", label: "unchanged", description: "Explicitly leave the summary unchanged when no update is needed.",
      executionMode: "sequential", parameters: Type.Object({}),
      async execute() {
        if (required || decision) throw new Error("Cannot mark this summary unchanged.");
        decision = "unchanged";
        return text("Unchanged.");
      },
    }),
  ];
  return { tools, complete: () => decision === "written" || decision === "unchanged" };
}
