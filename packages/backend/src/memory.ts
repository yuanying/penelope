// The commits of /memory (ADR-0006): at the end of each turn the backend
// commits what changed, as it is, with no checks. Only the backend writes
// `.git`; the sandbox mounts it read-only.
import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdtemp, readFile, rename, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { promisify } from "node:util";

import type { NightTurnStage, RecordMemoryChange } from "@penelope/contract";

import { MemoryGit, memoryMessage } from "./memory-git.ts";
import { removeMemoryTemporary, updateMemoryFile, type WorktreeFile } from "./memory-worktree.ts";

const run = promisify(execFile);

type CommitStep = "recover" | "init" | "add" | "status" | "commit";

/** A Git failure summarized without any text or paths from the process. */
export class MemoryCommitError extends Error {
  constructor(step: CommitStep, error: unknown) {
    const stderr = (error as { stderr?: unknown } | null | undefined)?.stderr;
    const lines = typeof stderr === "string" ? stderr.split("\n") : [];
    const reasons = [
      ["index.lock", /^fatal: Unable to create '.*\.git\/index\.lock': File exists\.$/],
      ["permission denied", /^(?:error|fatal|warning): .*: Permission denied\.?$/],
      ["unable to index file", /^error: unable to index file /],
    ] as const;
    // One cause per failed command; e.g. Git reports "unable to index"
    // after the permission error for the same file.
    for (const [reason, pattern] of reasons) {
      const affected = lines.filter((line) => pattern.test(line)).length;
      if (affected > 0) {
        super(`git ${step}: ${reason} (affected=${affected})`);
        return;
      }
    }
    super(`git ${step}: unclassified (affected=unknown)`);
  }
}

export type Author = { name: string; email: string };
export class MemoryPathConflict extends Error {}
export class MemoryNotCommitted extends Error {}
type PathEdit = { file: string; replacement: WorktreeFile | null };
/** A path edit that has started writing the work tree, kept in `.git` until it is done or undone. */
type EditJournal = { head: string; commit: string; paths: string[]; token: string };

export class Memory {
  private readonly dir: string;
  private readonly author: Author;
  private readonly log: (line: string) => void;
  /** Commits run one after another; a turn's end waits for the one before. */
  private last: Promise<unknown> = Promise.resolve();
  private maintainedAt = -Infinity;
  /** Called after each commit that made one. */
  private readonly listeners: (() => void | Promise<void>)[] = [];

  constructor(dir: string, author: Author, log: (line: string) => void = () => {}) {
    this.dir = dir;
    this.author = author;
    this.log = log;
  }

  /** Commits everything that changed in the work tree. `clean` when nothing did. */
  commit({ agent, turnId, night, onChange }: {
    agent: string; turnId: string; night?: { stage: NightTurnStage; seq: number };
    onChange?: (change: RecordMemoryChange | undefined) => void;
  }): Promise<"committed" | "clean"> {
    return this.queue(async () => {
      const result = await this.commitNow(memoryMessage.turn(turnId, agent, night));
      if (onChange !== undefined) {
        // Measure before another queued commit can move HEAD. A failed
        // measurement is not a failed commit, and its git output is private.
        onChange(result === "clean"
          ? { files: 0, added: 0, removed: 0, handoff_changed: false }
          : await this.committedChange().catch(() => undefined));
      }
      return result;
    });
  }

  /** Commits what changed under `paths` only, with the paragraphs of `message`. */
  commitPaths(paths: string[], message: string[]): Promise<"committed" | "clean"> {
    return this.queue(() => this.commitNow(message, paths));
  }

  /**
   * Commits `edits` to the paths on top of HEAD alone, and writes them to the
   * work tree. `clean` refuses a path whose work tree or index differs from HEAD.
   */
  editPaths<T>(message: string[], author: Author | undefined, plan: (input: {
    head: string; clean: (paths: string[]) => Promise<void>;
  }) => Promise<{ result: T; edits?: PathEdit[] }>): Promise<{ result: T; commit?: string }> {
    return this.queue(async () => {
      await this.recover();
      const gitRead = new MemoryGit(this.dir);
      const head = await gitRead.head();
      if (!head) throw new MemoryNotCommitted();
      const clean = async (paths: string[]) => {
        const { stdout } = await this.git("--no-optional-locks", "status", "--porcelain", "--untracked-files=all", "--ignored=matching", "--no-renames", "--", ...paths.map(literal));
        // Git does not see every difference, such as the executable bit under core.fileMode=false.
        const committed = await committedFiles(gitRead, head, paths);
        if (stdout !== "" || paths.some((file) => !updateMemoryFile(this.dir, file, committed.get(file) ?? null))) throw new MemoryPathConflict();
      };
      const { result, edits } = await plan({ head, clean });
      if (!edits?.length) return { result };
      const paths = edits.map(({ file }) => file);
      const before = await committedFiles(gitRead, head, paths);
      await clean(paths);
      const scratch = await mkdtemp(path.join(this.dir, ".git", "path-edit-"));
      try {
        const git = (args: string[], input?: Buffer) => this.runGit(args, { index: path.join(scratch, "index"), author, input });
        await git(["read-tree", head]);
        for (const { file, replacement } of edits) {
          if (!replacement) await git(["update-index", "--force-remove", "--", file]);
          else {
            const blob = (await git(["hash-object", "-w", "--stdin"], replacement.bytes)).stdout.trim();
            await git(["update-index", "--add", "--cacheinfo", `${replacement.executable ? "100755" : "100644"},${blob},${file}`]);
          }
        }
        const tree = (await git(["write-tree"])).stdout.trim();
        const commit = (await git(["commit-tree", tree, "-p", head, ...message.flatMap((line) => ["-m", line])])).stdout.trim();
        await clean(paths);
        const pending: EditJournal = { head, commit, paths, token: randomUUID() };
        const prepared = path.join(scratch, "journal");
        await writeFile(prepared, JSON.stringify(pending), { mode: 0o600 });
        await rename(prepared, this.editJournal());
        try {
          for (const { file, replacement } of edits) {
            if (!updateMemoryFile(this.dir, file, before.get(file) ?? null, { replacement, token: pending.token })) throw new MemoryPathConflict();
          }
          await this.git("reset", "--quiet", "--no-refresh", commit, "--", ...paths.map(literal));
          for (const { file, replacement } of edits) {
            if (!updateMemoryFile(this.dir, file, replacement)) throw new MemoryPathConflict();
          }
          await this.git("update-ref", "-m", message[0]!, "HEAD", commit, head);
        } catch (error) {
          // Left in .git when it fails, the edit is undone before the next write.
          await this.undo(pending).catch(() => this.log("memory: a failed path edit is not undone yet"));
          throw error;
        }
        await rm(this.editJournal(), { force: true }).catch(() => this.log("memory: could not remove the completed edit journal"));
        return { result, commit };
      } finally { await rm(scratch, { recursive: true, force: true }); }
    }, ({ commit }) => commit !== undefined);
  }

  /**
   * Undoes a path edit that a stopped backend left. Until it is undone,
   * every write of /memory tries it again first and fails without it.
   */
  async recoverPathEdit(): Promise<void> {
    await this.queue(() => this.recover()).catch((error: unknown) => {
      this.log(`memory: a stopped path edit is not undone yet (${(error as Error).message}); /memory takes no writes until it is.`
        + " A .git/index.lock left by a stopped backend can be removed once no git runs in /memory");
    });
  }

  private async recover(): Promise<void> {
    let pending: EditJournal;
    try { pending = JSON.parse(await readFile(this.editJournal(), "utf8")) as EditJournal; }
    catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") return; throw error; }
    try { await this.undo(pending); }
    catch (error) { throw new MemoryCommitError("recover", error); }
  }

  /** Puts the work tree and the index of the edit's paths back as HEAD has them, unless HEAD has the edit. */
  private async undo({ head, commit, paths, token }: EditJournal): Promise<void> {
    for (const file of paths) removeMemoryTemporary(this.dir, file, token);
    const git = new MemoryGit(this.dir);
    const current = await git.head();
    if (current === head) {
      const before = await committedFiles(git, head, paths);
      const after = await committedFiles(git, commit, paths);
      for (const file of paths) {
        const original = before.get(file) ?? null;
        if (!updateMemoryFile(this.dir, file, original) && !updateMemoryFile(this.dir, file, after.get(file) ?? null, { replacement: original, token })) {
          this.log("memory: kept a concurrent hand edit while undoing a path edit");
        }
      }
      // A reset stopped part way leaves the index as it was, and maybe its lock.
      const indexed = await this.git("--no-optional-locks", "diff-index", "--cached", "--quiet", head, "--", ...paths.map(literal))
        .then(() => false, (error: { code?: unknown }) => { if (error.code === 1) return true; throw error; });
      if (indexed) await this.git("reset", "--quiet", "--no-refresh", head, "--", ...paths.map(literal));
    } else if (current !== commit) {
      this.log("memory: left worktree unchanged after history moved during an edit");
    }
    await rm(this.editJournal(), { force: true });
  }

  private editJournal(): string { return path.join(this.dir, ".git", "path-edit.json"); }

  /** Pack loose objects without overlapping a turn commit or an owner save. */
  maintain(now: number): Promise<void> {
    return this.queue(async () => {
      if (now - this.maintainedAt < 86_400_000 || !existsSync(path.join(this.dir, ".git", "HEAD"))) return;
      this.maintainedAt = now;
      // The mounted .git inherits the shared group from its setgid directories.
      // Keep new packs and indexes readable even under a restrictive umask.
      await this.git("-c", "core.sharedRepository=0640", "gc", "--quiet");
    });
  }

  /** `listener` is called after each commit that made one. */
  afterCommit(listener: () => void | Promise<void>): void {
    this.listeners.push(listener);
  }

  private queue<T>(commit: () => Promise<T>, madeCommit: (result: T) => boolean = (result) => result === "committed"): Promise<T> {
    const next = this.last.then(commit, commit).then(async (result) => {
      if (madeCommit(result)) for (const listener of this.listeners) await listener();
      return result;
    });
    this.last = next.catch(() => {});
    return next;
  }

  private async commitNow(message: string[], paths: string[] = []): Promise<"committed" | "clean"> {
    const git = async (step: CommitStep, ...args: string[]) => {
      try { return await this.git(step, ...args); }
      catch (error) { throw new MemoryCommitError(step, error); }
    };
    await this.recover();
    // A Pod mounts .git on its own, so it can be there and empty: a repository has its HEAD.
    if (!existsSync(path.join(this.dir, ".git", "HEAD"))) await git("init", "--quiet", "--initial-branch=main");
    const only = paths.length === 0 ? [] : ["--", ...paths.map((name) => `:(literal)${name}`)];
    await git("add", "--all", ...only);
    const { stdout } = await git("status", "--porcelain", ...only);
    if (stdout === "") return "clean";
    await git("commit", "--quiet", "--no-verify", ...message.flatMap((paragraph) => ["--message", paragraph]), ...only);
    return "committed";
  }

  private async committedChange(): Promise<RecordMemoryChange> {
    const { stdout } = await this.git("diff-tree", "--root", "--no-commit-id", "-r", "--numstat", "-z",
      "--no-renames", "--no-ext-diff", "--no-textconv", "HEAD");
    const change = { files: 0, added: 0, removed: 0, handoff_changed: false };
    // numstat uses NUL between files, with tabs only separating the two
    // counts from the name. A binary file uses "-" for both counts.
    for (const entry of stdout.split("\0")) {
      if (entry === "") continue;
      const first = entry.indexOf("\t");
      const second = entry.indexOf("\t", first + 1);
      const added = entry.slice(0, first);
      const removed = entry.slice(first + 1, second);
      change.files++;
      change.added += added === "-" ? 0 : Number(added);
      change.removed += removed === "-" ? 0 : Number(removed);
      change.handoff_changed ||= entry.slice(second + 1) === "handoff.md";
    }
    return change;
  }

  /**
   * git in /memory, with nothing taken from the backend's own git
   * configuration: the files belong to the sandbox's user, so the directory
   * is named safe; there are no hooks, no signing and no editor.
   */
  private git(...args: string[]) { return this.runGit(args); }

  private runGit(args: string[], { index, author, input }: { index?: string; author?: Author; input?: Buffer } = {}) {
    const child = run(
      "git",
      [
        "-c",
        `safe.directory=${this.dir}`,
        "-c",
        `user.name=${this.author.name}`,
        "-c",
        `user.email=${this.author.email}`,
        "-c",
        "commit.gpgsign=false",
        "-c",
        "core.hooksPath=/dev/null",
        "-c",
        "maintenance.auto=false",
        ...args,
      ],
      {
        cwd: this.dir,
        env: {
          PATH: process.env.PATH ?? "/usr/bin:/bin", GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: "/dev/null", GIT_TERMINAL_PROMPT: "0", LC_ALL: "C",
          ...(index === undefined ? {} : { GIT_INDEX_FILE: index }),
          ...(author === undefined ? {} : { GIT_AUTHOR_NAME: author.name, GIT_AUTHOR_EMAIL: author.email }),
        },
      },
    );
    if (input !== undefined) {
      child.child.stdin?.on("error", () => {});
      child.child.stdin?.end(input);
    }
    return child;
  }
}

function literal(file: string): string { return `:(literal)${file}`; }

async function committedFiles(git: MemoryGit, head: string, names: string[]): Promise<Map<string, WorktreeFile>> {
  const entries = await git.tree(head, names);
  const selected = names.flatMap((name) => {
    const entry = entries.get(name);
    return entry ? [[name, entry] as const] : [];
  });
  const blobs = await git.blobs(selected.map(([, entry]) => entry));
  return new Map(selected.map(([name, entry]) => [name, { bytes: blobs.get(entry.id)!, executable: entry.mode === "100755" }]));
}
