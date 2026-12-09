// The commits of /memory (ADR-0006): at the end of each turn the backend
// commits what changed, as it is, with no checks. Only the backend writes
// `.git`; the sandbox mounts it read-only.
import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdtemp, readFile, rename, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { promisify } from "node:util";

import { isGitObjectId, type MemorySaveRequest, type MemorySaveResponse, type NightTurnStage, type RecordMemoryChange } from "@penelope/contract";

import { MemoryGit, memoryMessage } from "./memory-git.ts";
import type { MemoryView } from "./memory-view.ts";
import { updateMemoryFile, type WorktreeFile } from "./memory-worktree.ts";

const run = promisify(execFile);

type CommitStep = "init" | "add" | "status" | "commit";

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
type PathEdit = { file: string; replacement: WorktreeFile | null };
type EditJournal = { head: string; commit: string; paths: string[] };

export class Memory {
  private readonly dir: string;
  private readonly author: Author;
  /** Commits run one after another; a turn's end waits for the one before. */
  private last: Promise<unknown> = Promise.resolve();
  private maintainedAt = -Infinity;
  /** Called after each commit that made one. */
  private readonly listeners: (() => void | Promise<void>)[] = [];

  constructor(dir: string, author: Author) {
    this.dir = dir;
    this.author = author;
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

  save(request: MemorySaveRequest, view: MemoryView): Promise<MemorySaveResponse> {
    return this.queue<MemorySaveResponse>(async () => {
      const plan = await view.planSave(request);
      if (plan.kind !== "write") return plan;
      const { head, file, original, body, author } = plan;
      const before = { bytes: original, executable: file.mode === "100755" };
      const conflict = { kind: "worktree_conflict", head } as const;
      if (!updateMemoryFile(this.dir, request.path, before)) return conflict;
      if (body.equals(original)) return { kind: "unchanged", head };

      // Build from HEAD so other edits and Git filters cannot affect the owner commit.
      const scratch = await mkdtemp(path.join(this.dir, ".git", "owner-save-"));
      try {
        const git = (args: string[], input?: Buffer) => this.runGit(args, { index: path.join(scratch, "index"), author, input });
        const oid = async (args: string[], input?: Buffer) => {
          const id = (await git(args, input)).stdout.trim();
          if (!isGitObjectId(id)) throw new Error("memory save did not produce an object id");
          return id;
        };
        await git(["read-tree", head]);
        const blob = await oid(["hash-object", "-w", "--stdin"], body);
        await git(["update-index", "--cacheinfo", `${file.mode},${blob},${request.path}`]);
        const tree = await oid(["write-tree"]);
        const subject = memoryMessage.ownerSave;
        const id = await oid(["commit-tree", tree, "-p", head, "-m", subject]);
        if (!updateMemoryFile(this.dir, request.path, before)) return conflict;
        await this.git("update-ref", "-m", subject, "HEAD", id, head);
        try {
          updateMemoryFile(this.dir, request.path, before, { ...before, bytes: body }, scratch);
        } catch (error) {
          await this.git("update-ref", "-m", subject, "HEAD", head, id).catch(() => {});
          throw error;
        }
        await this.git("reset", "--quiet", "--no-refresh", id, "--", literal(request.path));
        return { kind: "saved", head: id, id };
      } finally { await rm(scratch, { recursive: true, force: true }); }
    }, (result) => result.kind === "saved");
  }

  async recoverOwnerSave(): Promise<void> {
    const git = new MemoryGit(this.dir);
    const head = await git.head();
    if (!head) return;
    const save = await git.ownerSaveAt(head);
    if (!save) return;
    const { parent, file } = save;
    const original = (await git.tree(parent, [file])).get(file);
    if (!original) return;
    const { stdout } = await this.git("ls-files", "--stage", "-z", "--", literal(file));
    if (stdout !== `${original.mode} ${original.id} 0\t${file}\0`) return;

    const replacement = (await git.tree(head, [file])).get(file);
    if (!replacement) return;
    const blobs = await git.blobs([original, replacement]);
    const before = { bytes: blobs.get(original.id)!, executable: original.mode === "100755" };
    const after = { bytes: blobs.get(replacement.id)!, executable: replacement.mode === "100755" };
    if (!updateMemoryFile(this.dir, file, before)) return;
    if (updateMemoryFile(this.dir, file, before, after, path.join(this.dir, ".git"))) {
      await this.git("reset", "--quiet", "--no-refresh", head, "--", literal(file));
    }
  }

  editPaths<T>(message: string[], author: Author | undefined, plan: (input: {
    head: string; clean: (paths: string[]) => Promise<void>;
  }) => Promise<{ result: T; edits?: PathEdit[] }>, log: (message: string) => void): Promise<T> {
    return this.queue(async () => {
      const gitRead = new MemoryGit(this.dir);
      const head = await gitRead.head();
      if (!head) throw new Error("no committed memory");
      const clean = async (paths: string[]) => {
        const { stdout } = await this.git("--no-optional-locks", "status", "--porcelain", "--untracked-files=all", "--ignored=matching", "--no-renames", "--", ...paths.map(literal));
        if (stdout !== "") throw new MemoryPathConflict();
      };
      const { result, edits } = await plan({ head, clean });
      if (!edits?.length) return { result, committed: false };
      const paths = edits.map(({ file }) => file);
      const before = await committedFiles(gitRead, head, paths);
      await clean(paths);
      const scratch = await mkdtemp(path.join(this.dir, ".git", "path-edit-"));
      const journal = this.editJournal();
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
        const prepared = path.join(scratch, "journal");
        await writeFile(prepared, JSON.stringify({ head, commit, paths } satisfies EditJournal), { mode: 0o600 });
        await rename(prepared, journal);
        const applied: PathEdit[] = [];
        let indexed = false;
        try {
          for (const edit of edits) {
            if (!updateMemoryFile(this.dir, edit.file, before.get(edit.file) ?? null, edit.replacement)) throw new MemoryPathConflict();
            applied.push(edit);
          }
          await this.git("reset", "--quiet", "--no-refresh", commit, "--", ...paths.map(literal));
          indexed = true;
          for (const { file, replacement } of edits) {
            if (!updateMemoryFile(this.dir, file, replacement)) throw new MemoryPathConflict();
          }
          await this.git("update-ref", "-m", message[0]!, "HEAD", commit, head);
        } catch (error) {
          for (const { file, replacement } of applied.reverse()) {
            const original = before.get(file) ?? null;
            if (!updateMemoryFile(this.dir, file, replacement, original)) log("memory: kept a concurrent hand edit during rollback");
          }
          if (indexed) await this.git("reset", "--quiet", "--no-refresh", head, "--", ...paths.map(literal));
          await rm(journal, { force: true });
          throw error;
        }
        await rm(journal, { force: true }).catch(() => log("memory: could not remove the completed edit journal"));
        return { result, committed: true };
      } finally { await rm(scratch, { recursive: true, force: true }); }
    }, ({ committed }) => committed).then(({ result }) => result);
  }

  async recoverPathEdit(log: (message: string) => void): Promise<void> {
    const journal = this.editJournal();
    let pending: EditJournal;
    try { pending = JSON.parse(await readFile(journal, "utf8")) as EditJournal; }
    catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") return; throw error; }
    const git = new MemoryGit(this.dir);
    const current = await git.head();
    if (current === pending.head) {
      const before = await committedFiles(git, pending.head, pending.paths);
      const after = await committedFiles(git, pending.commit, pending.paths);
      for (const file of pending.paths) {
        const original = before.get(file) ?? null;
        if (!updateMemoryFile(this.dir, file, original) && !updateMemoryFile(this.dir, file, after.get(file) ?? null, original)) {
          log("memory: kept a concurrent hand edit during recovery");
        }
      }
      await this.git("reset", "--quiet", "--no-refresh", pending.head, "--", ...pending.paths.map(literal));
    } else if (current !== pending.commit) {
      log("memory: left worktree unchanged after history moved during an edit");
    }
    await rm(journal, { force: true });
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
