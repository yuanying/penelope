import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { chmodSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { describe, it } from "node:test";

import { Memory } from "../src/memory.ts";
import { tempDir } from "./support.ts";

const author = { name: "penelope-backend", email: "backend@penelope.invalid" };

function git(dir: string, ...args: string[]): string {
  return execFileSync("git", ["-c", `safe.directory=${dir}`, ...args], { cwd: dir, encoding: "utf8" });
}

describe("the memory", () => {
  it("makes the repository when /memory has none yet", async (t) => {
    const dir = tempDir(t);
    writeFileSync(path.join(dir, "always.md"), "# always\n");
    const memory = new Memory(dir, author);
    assert.equal(await memory.commit({ agent: "main", turnId: "t-1" }), "committed");
    assert.equal(git(dir, "ls-files"), "always.md\n");
  });

  it("makes the repository in an empty .git, the mount point a Pod gives it", async (t) => {
    const dir = tempDir(t);
    mkdirSync(path.join(dir, ".git"));
    writeFileSync(path.join(dir, "always.md"), "# always\n");
    const memory = new Memory(dir, author);
    assert.equal(await memory.commit({ agent: "main", turnId: "t-1" }), "committed");
    assert.equal(git(dir, "ls-files"), "always.md\n");
    assert.equal(git(dir, "rev-parse", "--abbrev-ref", "HEAD").trim(), "main");
  });

  it("commits what changed as it is, as the backend, saying which turn", async (t) => {
    const dir = tempDir(t);
    const memory = new Memory(dir, author);
    writeFileSync(path.join(dir, "always.md"), "# always\n");
    mkdirSync(path.join(dir, "diary"));
    writeFileSync(path.join(dir, "diary/2026-11-14.md"), "today\n");
    await memory.commit({ agent: "main", turnId: "t-1" });
    rmSync(path.join(dir, "always.md"));
    writeFileSync(path.join(dir, "diary/2026-11-14.md"), "today, later\n");
    writeFileSync(path.join(dir, "notes.bin"), Buffer.from([0, 1, 2]));
    assert.equal(await memory.commit({ agent: "main", turnId: "t-2" }), "committed");

    assert.equal(git(dir, "log", "-1", "--format=format:%an <%ae>%n%B"), [
      "penelope-backend <backend@penelope.invalid>",
      "Turn t-2",
      "",
      "Agent: main",
      "",
    ].join("\n"));
    assert.equal(git(dir, "show", "--name-status", "--format=", "HEAD").trim(), [
      "D\talways.md",
      "M\tdiary/2026-11-14.md",
      "A\tnotes.bin",
    ].join("\n"));
  });

  it("identifies writes by a night worker in the memory history", async (t) => {
    const dir = tempDir(t);
    writeFileSync(path.join(dir, "topic.md"), "current\n");
    await new Memory(dir, author).commit({ agent: "main", turnId: "v-1", night: { stage: "verifier", seq: 7 } });
    assert.equal(git(dir, "log", "-1", "--format=format:%B"), "Turn v-1\n\nAgent: main\n\nNight-stage: verifier\nNight: 7\n");
  });

  it("counts binary files in the first night commit without counting them as text lines", async (t) => {
    const dir = tempDir(t);
    const memory = new Memory(dir, author);
    writeFileSync(path.join(dir, "notes.bin"), Buffer.from([0, 1, 2]));
    writeFileSync(path.join(dir, "handoff.md"), "one\ntwo\n");
    writeFileSync(path.join(dir, "notes\n\t.md"), "three\n");
    let measured: unknown;
    await memory.commit({ agent: "main", turnId: "r-1", onChange: (change) => { measured = change; } });
    assert.deepEqual(measured, { files: 3, added: 3, removed: 0, handoff_changed: true });
  });

  it("makes no commit when nothing changed", async (t) => {
    const dir = tempDir(t);
    const memory = new Memory(dir, author);
    writeFileSync(path.join(dir, "always.md"), "# always\n");
    await memory.commit({ agent: "main", turnId: "t-1" });
    assert.equal(await memory.commit({ agent: "main", turnId: "t-2" }), "clean");
    assert.equal(git(dir, "rev-list", "--count", "HEAD").trim(), "1");
  });

  it("makes no commit in a new repository with nothing in it", async (t) => {
    const memory = new Memory(tempDir(t), author);
    assert.equal(await memory.commit({ agent: "main", turnId: "t-1" }), "clean");
  });

  it("commits one turn after another when two ends come at once", async (t) => {
    const dir = tempDir(t);
    const memory = new Memory(dir, author);
    writeFileSync(path.join(dir, "a.md"), "a\n");
    const first = memory.commit({ agent: "main", turnId: "t-1" });
    const second = memory.commit({ agent: "main", turnId: "t-2" });
    assert.deepEqual(await Promise.all([first, second]), ["committed", "clean"]);
  });

  // The avatar's copy at the start does not take in what the owner or a turn left uncommitted.
  it("commits only the paths it is given, leaving the rest for the next turn", async (t) => {
    const dir = tempDir(t);
    const memory = new Memory(dir, author);
    mkdirSync(path.join(dir, "avatar"));
    writeFileSync(path.join(dir, "avatar/avatar.json"), "{}");
    writeFileSync(path.join(dir, "always.md"), "# always\n");
    assert.equal(await memory.commitPaths(["avatar"], ["Avatar iris"]), "committed");
    assert.equal(git(dir, "ls-files"), "avatar/avatar.json\n");
    assert.equal(git(dir, "status", "--porcelain"), "?? always.md\n");
  });

  it("fails, saying why, when git fails", async (t) => {
    const dir = path.join(tempDir(t), "not-there");
    await assert.rejects(new Memory(dir, author).commit({ agent: "main", turnId: "t-1" }));
  });
});

/** Leaves in .git the journal of an edit of note.md to "corrected\n" that a backend stopped writing. */
function stoppedEdit(dir: string, token: string): void {
  const head = git(dir, "rev-parse", "HEAD").trim();
  const blob = execFileSync("git", ["hash-object", "-w", "--stdin"], { cwd: dir, input: "corrected\n", encoding: "utf8" }).trim();
  const tree = execFileSync("git", ["mktree"], { cwd: dir, input: `100644 blob ${blob}\tnote.md\n`, encoding: "utf8" }).trim();
  const commit = git(dir, "commit-tree", tree, "-p", head, "-m", "Owner: save memory file").trim();
  writeFileSync(path.join(dir, ".git/path-edit.json"), JSON.stringify({ head, commit, paths: ["note.md"], token }));
}

describe("a path edit that stops part way", () => {
  // A backend stopped before it renamed its temporary file must not leave the edit's text for a turn to commit.
  it("removes the stopped edit's temporary file before the next turn commits", async (t) => {
    const dir = tempDir(t);
    const memory = new Memory(dir, author);
    writeFileSync(path.join(dir, "note.md"), "original\n");
    await memory.commit({ agent: "main", turnId: "t-1" });
    stoppedEdit(dir, "stopped");
    writeFileSync(path.join(dir, ".penelope-save-stopped"), "corrected\n");
    await memory.recoverPathEdit();
    assert.equal(await memory.commit({ agent: "main", turnId: "t-2" }), "clean");
  });

  // When undoing a failed edit fails too, the next turn must not commit the edit's text as its own.
  it("undoes a failed edit that could not be undone before the next turn commits", async (t) => {
    const dir = tempDir(t);
    const memory = new Memory(dir, author);
    const note = path.join(dir, "note.md");
    writeFileSync(note, "original\n");
    await memory.commit({ agent: "main", turnId: "t-1" });
    // A git whose update-ref fails and leaves the work tree read-only, so that the undo cannot write.
    const bin = tempDir(t);
    const real = execFileSync("sh", ["-c", "command -v git"], { encoding: "utf8" }).trim();
    writeFileSync(path.join(bin, "git"), `#!/bin/sh\ncase " $* " in *" update-ref "*) chmod 555 . ; exit 1 ;; esac\nexec ${real} "$@"\n`, { mode: 0o755 });
    const PATH = process.env.PATH;
    process.env.PATH = `${bin}:${PATH}`;
    try {
      await assert.rejects(memory.editPaths(["Owner: save memory file"], undefined, async () => ({
        result: undefined, edits: [{ file: "note.md", replacement: { bytes: Buffer.from("corrected\n"), executable: false } }],
      })));
    } finally {
      process.env.PATH = PATH;
      chmodSync(dir, 0o755);
    }
    assert.equal(await memory.commit({ agent: "main", turnId: "t-2" }), "clean");
    assert.equal(readFileSync(note, "utf8"), "original\n");
  });

  // A reset stopped part way leaves .git/index.lock; the backend must still start and undo the edit.
  it("undoes a stopped edit at start despite the index lock its reset left", async (t) => {
    const dir = tempDir(t);
    const logs: string[] = [];
    const memory = new Memory(dir, author, (line) => logs.push(line));
    const note = path.join(dir, "note.md");
    writeFileSync(note, "original\n");
    await memory.commit({ agent: "main", turnId: "t-1" });
    stoppedEdit(dir, "stopped");
    writeFileSync(note, "corrected\n");
    writeFileSync(path.join(dir, ".git/index.lock"), "");
    await memory.recoverPathEdit();
    assert.equal(readFileSync(note, "utf8"), "original\n");
    assert.deepEqual(logs, []);
  });
});
