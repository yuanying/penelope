import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { type FileHandle, link, mkdir, mkdtemp, open, readFile, rm, symlink, unlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";

import type { ExtensionToolContext } from "@earendil-works/pi-coding-agent";

import { memorySnapshot } from "../src/night-memory.ts";
import { recentMemoryFiles } from "../src/recent-memory.ts";
import { type RecentMemory, type SummaryTask, summarize } from "../src/summarizer.ts";

const files = recentMemoryFiles(Date.parse("2027-01-04"), "UTC");
const week = "recent/weeks/2026-12-21.md";
const diary = "diary/2026-12-22.md";
const history = "recent/history.md";
const priority = "The current text has been corrected. It takes precedence over older accounts in the source material.";

async function invoke(task: SummaryTask, name: string, args: object) {
  const tool = task.tools.find((t) => t.name === name);
  assert.ok(tool);
  const result = await tool.execute("test", args, undefined, undefined, {} as ExtensionToolContext);
  return result.content.map((part) => part.type === "text" ? part.text : "").join("");
}

async function workspace(t: TestContext) {
  const root = await mkdtemp(join(tmpdir(), "summaries-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  await mkdir(join(root, "diary"));
  await mkdir(join(root, "recent/weeks"), { recursive: true });
  const put = (path: string, body: string) => writeFile(join(root, path), body);
  const state: RecentMemory = { firstSeq: 1, outputs: {} };
  async function night(seq: number, act: (task: SummaryTask) => Promise<void>, fail = false, periods = files) {
    const tasks: SummaryTask[] = [];
    const report = await summarize({
      root, files: periods, state, seq, memory: await memorySnapshot(root), save: async () => {},
      turn: async (task) => {
        tasks.push(task);
        await act(task);
        return { result: fail ? "failed" : "done", turn_id: String(tasks.length) };
      },
    });
    return { report, tasks, paths: tasks.map(({ path }) => path) };
  }
  return { root, put, night, state };
}

const write = (content: string) => async (task: SummaryTask) => {
  await invoke(task, "write", { path: task.path, content });
};

for (const initial of [undefined, "corrected"]) {
  test(`a partial write leaves ${initial ? "the human correction" : "no new file"} and retries next night`, async (t) => {
    const { root, put, night } = await workspace(t);
    await put(diary, "source");
    if (initial) await put(week, initial);
    const handle = await open(join(root, diary));
    const prototype = Object.getPrototypeOf(handle);
    await handle.close();
    const failure = t.mock.method(prototype, "write", async function (this: FileHandle) {
      await this.writeFile("part");
      throw Object.assign(new Error("Disk full"), { code: "ENOSPC" });
    });
    const failed = await night(1, write("partial summary"));
    failure.mock.restore();
    assert.equal(failed.report.result, "failed");
    if (initial) assert.equal(await readFile(join(root, week), "utf8"), initial);
    else assert.equal(existsSync(join(root, week)), false);

    const retry = await night(2, write("finished"));
    assert.deepEqual(retry.paths, [week]);
    assert.equal(retry.tasks[0]!.input.includes(priority), !!initial);
    assert.equal(await readFile(join(root, week), "utf8"), "finished");
  });
}

test("replaying the same sleep after publication uses the saved intent, not a supposed human correction", async (t) => {
  const { root, put, state, night } = await workspace(t);
  await put(diary, "source");
  let saved = structuredClone(state);
  await summarize({
    root, state, seq: 1, files, memory: await memorySnapshot(root),
    save: async () => {
      if (existsSync(join(root, week))) throw new Error("Stopped after publication");
      saved = structuredClone(state);
    },
    turn: async (task) => {
      await write("incomplete")(task);
      throw new Error("Stopped after publication");
    },
  });
  assert.equal(await readFile(join(root, week), "utf8"), "incomplete");
  state.outputs = saved.outputs;
  const retry = await night(1, async (task) => { await invoke(task, "unchanged", {}); });
  assert.doesNotMatch(retry.tasks[0]!.input, /corrected/);
  assert.equal(retry.report.result, "failed");
  assert.equal((await night(1, write("complete"))).report.result, "done");
  assert.equal(await readFile(join(root, week), "utf8"), "complete");
});

test("a failed progress save prevents publication", async (t) => {
  const { root, put, state } = await workspace(t);
  await put(diary, "source");
  let full = false;
  const report = await summarize({
    root, state, seq: 1, files, memory: await memorySnapshot(root),
    save: async () => { if (full) throw new Error("Disk full"); },
    turn: async (task) => {
      full = true;
      await write("unfinished")(task);
      return { result: "done", turn_id: "one" };
    },
  });
  assert.equal(report.result, "failed");
  assert.equal(existsSync(join(root, week)), false);
});

test("the new writing style refreshes only the last seven days and four completed weeks once", async (t) => {
  const { put, night, state } = await workspace(t);
  for (const day of ["2026-11-30", "2026-12-07", "2026-12-28", "2026-12-29", "2027-01-04"]) {
    await put(`diary/${day}.md`, day);
  }
  await night(1, write("old"), false, recentMemoryFiles(Date.parse("2027-01-03"), "UTC"));
  await night(2, write("old"));
  delete state.subjectRefresh;

  const refresh = await night(3, write("with names"));
  assert.deepEqual(refresh.paths, [
    "recent/days/2027-01-04.md", "recent/days/2026-12-29.md", "recent/weeks/2026-12-28.md", "recent/weeks/2026-12-07.md",
  ]);
  assert.deepEqual((await night(3, write("replay"))).paths, []);
  assert.deepEqual((await night(4, write("duplicate"))).paths, []);
});

test("a style refresh leaves both earlier and newly detected human corrections out of the summarizer", async (t) => {
  const { put, night, state, root } = await workspace(t);
  const other = "recent/weeks/2026-12-14.md";
  await put(diary, "source");
  await put("diary/2026-12-14.md", "other source");
  await put(week, "correction");
  await night(1, write("updated"));
  await put(other, "new correction");
  delete state.subjectRefresh;

  const refresh = await night(2, write("overwrite"));
  assert.deepEqual(refresh.report.turns, []);
  assert.deepEqual(refresh.paths, []);
  assert.equal(await readFile(join(root, week), "utf8"), "updated");
  assert.equal(await readFile(join(root, other), "utf8"), "new correction");
});

test("only a failed refresh follows a week out of the window and keeps it out of history until it succeeds", async (t) => {
  const { put, night, state } = await workspace(t);
  const oldest = "recent/weeks/2026-12-07.md";
  await put(diary, "source");
  await put("diary/2026-12-07.md", "older source");
  await night(1, write("old"));
  delete state.subjectRefresh;

  const refresh = await night(2, async (task) => {
    if (task.path !== oldest) await write("with names")(task);
  });
  assert.equal(refresh.report.result, "failed");
  const next = recentMemoryFiles(Date.parse("2027-01-11"), "UTC");
  assert.deepEqual((await night(3, async () => {}, false, next)).paths, [oldest]);
  assert.deepEqual((await night(4, write("complete"), false, next)).paths, [oldest, history]);
});

test("a second sleep on the same day requires a rewrite from the amended diary", async (t) => {
  const { put, night } = await workspace(t);
  await put("diary/2027-01-04.md", "morning");
  await night(1, write("morning"));
  await put("diary/2027-01-04.md", "morning and evening");
  const second = await night(2, async (task) => { await invoke(task, "unchanged", {}).catch(() => {}); });
  assert.deepEqual(second.report.turns.map(({ result }) => result), ["failed", "done"]);
  assert.deepEqual((await night(3, write("whole day"))).paths, ["recent/days/2027-01-04.md"]);
});

test("a deleted corrected summary has no current text to prioritize", async (t) => {
  const { root, put, night } = await workspace(t);
  await put(diary, "source");
  await put(week, "amended");
  await night(1, write("corrected"));
  await unlink(join(root, week));
  const retry = await night(2, write("from diary"));
  assert.ok(!retry.tasks[0]!.input.includes(priority));
});

test("a failed weekly write needs the same diary and a real replacement, not an unchanged decision", async (t) => {
  const { night, put } = await workspace(t);
  await put(diary, "source");
  await night(1, write("unfinished"), true);
  const retry = await night(2, async (task) => { await invoke(task, "unchanged", {}); });
  assert.deepEqual(retry.paths, [week]);
  assert.equal(retry.report.result, "failed");
  let source;
  const replaced = await night(3, async (task) => {
    source = await invoke(task, "read", { path: diary });
    await write("complete")(task);
  });
  assert.equal(source, "source");
  assert.equal(replaced.report.result, "done");
  assert.doesNotMatch(replaced.tasks[0]!.input, /corrected/);
  assert.deepEqual((await night(4, write("duplicate"))).paths, []);
});

test("a human edit after a failed write becomes the starting text", async (t) => {
  const { night, put } = await workspace(t);
  await put(diary, "source");
  await night(1, write("unfinished"), true);
  await put(week, "amended");
  let start;
  const retry = await night(2, async (task) => {
    start = await invoke(task, "read", { path: week });
    await invoke(task, "unchanged", {});
  });
  assert.equal(start, "amended");
  assert.ok(retry.tasks[0]!.input.includes(priority));
  assert.equal(retry.report.result, "done");
});

test("two committed failures in a row still start the third night from the original correction", async (t) => {
  const { root, put, night, state } = await workspace(t);
  const git = (...args: string[]) => execFileSync("git", ["-C", root, "-c", "user.name=Test", "-c", "user.email=test@example.com", ...args]);
  git("init", "-q");
  await put(diary, "source");
  await put(week, "original correction");
  for (const seq of [1, 2]) {
    git("add", ".");
    git("commit", "-qm", "before attempt");
    await night(seq, write(`discard ${seq}`), true);
    assert.equal(await readFile(join(root, week), "utf8"), `discard ${seq}`);
  }
  git("commit", "-qam", "second attempt");
  assert.doesNotMatch(JSON.stringify(state), /original correction|discard/);
  let start;
  const retry = await night(3, async (task) => {
    start = await invoke(task, "read", { path: week });
    await write("complete")(task);
  });
  assert.equal(start, "original correction");
  assert.equal(retry.report.result, "done");
});

test("a history correction still outranks a late older week after the summarizer adds new facts", async (t) => {
  const { night, put } = await workspace(t);
  await put("diary/2026-11-23.md", "A");
  await night(2, write("A"));
  await put(history, "B");
  await put("diary/2026-11-30.md", "C");
  await night(3, async (task) => write(task.path === history ? "B and C" : "C")(task));
  await put("diary/2026-11-16.md", "A");
  let start;
  const late = await night(4, async (task) => {
    if (task.path === history) {
      start = await invoke(task, "read", { path: history });
      await invoke(task, "unchanged", {});
    } else await write("A")(task);
  });
  assert.equal(start, "B and C");
  assert.ok(late.tasks.at(-1)!.input.includes(priority));
  assert.match(late.tasks.at(-1)!.input, /2026-11-16/);
  assert.deepEqual((await night(5, write("duplicate"))).paths, []);
});

test("the first sleep and its replay leave older weeks for later, two newest first, without stale history", async (t) => {
  const { night, put, root } = await workspace(t);
  for (const day of ["2026-11-16", "2026-11-24", "2026-11-30", "2026-12-01", "2026-12-22", "2027-01-03", "2027-01-04"]) {
    await put(`diary/${day}.md`, day);
  }
  assert.deepEqual((await night(1, write("ok"))).paths, [
    "recent/days/2027-01-04.md", "recent/days/2027-01-03.md", "recent/weeks/2026-12-28.md", week, "recent/routines.md",
  ]);
  assert.deepEqual((await night(1, write("duplicate"))).paths, []);
  assert.deepEqual((await night(2, write("old"))).paths, ["recent/weeks/2026-11-30.md", "recent/weeks/2026-11-23.md", history]);
  await unlink(join(root, "diary/2026-12-01.md"));
  const failed = await night(3, write("partial"), true);
  assert.deepEqual(failed.paths, ["recent/weeks/2026-11-30.md", "recent/weeks/2026-11-16.md"]);
  await put("diary/2027-01-04.md", "updated");
  assert.deepEqual((await night(4, write("fixed"))).paths, [
    "recent/days/2027-01-04.md", "recent/weeks/2026-11-30.md", "recent/weeks/2026-11-16.md", "recent/routines.md", history,
  ]);
});

test("sleep after midnight updates yesterday and routines without a diary for the new day", async (t) => {
  const { night, put } = await workspace(t);
  await put("diary/2027-01-04.md", "a walk");
  await night(1, write("first walk"));
  await put("diary/2027-01-04.md", "a regular evening walk");
  const afterMidnight = recentMemoryFiles(Date.parse("2027-01-04T15:10:00Z"), "Asia/Tokyo");
  const updated = await night(2, write("regular walk"), false, afterMidnight);
  assert.deepEqual(updated.paths, ["recent/days/2027-01-04.md", "recent/routines.md"]);
  assert.equal(updated.report.result, "done");
});

test("a failed routines update still has its unprocessed diary when the seven-day window moves", async (t) => {
  const { night, put } = await workspace(t);
  await put("diary/2026-12-29.md", "a walk");
  await night(1, write("incomplete"), true);
  const tomorrow = recentMemoryFiles(Date.parse("2027-01-05"), "UTC");
  const retry = await night(2, write("complete"), false, tomorrow);
  assert.equal(retry.paths.at(-1), "recent/routines.md");
  assert.match(retry.tasks.at(-1)!.input, /diary\/2026-12-29.md/);
});

test("an explicit decision not to start routines consumes the diary until it changes", async (t) => {
  const { night, put } = await workspace(t);
  await put("diary/2027-01-04.md", "a single walk");
  await night(1, async (task) => {
    if (task.path === "recent/routines.md") await invoke(task, "unchanged", {});
    else await write("complete")(task);
  });
  assert.deepEqual((await night(2, write("duplicate"))).paths, []);
  await put("diary/2027-01-04.md", "a regular walk");
  assert.deepEqual((await night(3, write("updated"))).paths, ["recent/days/2027-01-04.md", "recent/routines.md"]);
});

test("unchanged history advances through backfill even before there is a file to write", async (t) => {
  const { night, put } = await workspace(t);
  for (const start of ["02", "09", "16", "23", "30"]) await put(`recent/weeks/2026-11-${start}.md`, "routine");
  const keep = async (task: SummaryTask) => { await invoke(task, "unchanged", {}); };
  const batch = await night(2, keep);
  assert.doesNotMatch(batch.tasks[0]!.input, /2026-11-02/);
  const rest = await night(3, keep);
  assert.match(rest.tasks[0]!.input, /2026-11-02/);
  assert.deepEqual((await night(4, keep)).paths, []);
});

test("the summarizer cannot read other files or write its sources, always.md or another output", async (t) => {
  const { night, put, root } = await workspace(t);
  await put(diary, "source");
  await put("always.md", "private");
  const { tasks } = await night(1, write("ok"));
  const task = tasks[0]!;
  await assert.rejects(invoke(task, "read", { path: "always.md" }));
  for (const path of [diary, "always.md", history]) {
    await assert.rejects(invoke(task, "write", { path, content: "overwrite" }));
  }
  assert.equal(await readFile(join(root, diary), "utf8"), "source");
  assert.equal(await readFile(join(root, "always.md"), "utf8"), "private");
});

for (const initial of [undefined, "old"]) {
  test(`a concurrent ${initial ? "edit" : "creation"} is not overwritten even if the turn reports success`, async (t) => {
    const { night, put, root } = await workspace(t);
    await put(diary, "source");
    if (initial) await put(week, initial);
    const conflict = await night(1, async (task) => {
      await put(week, "human");
      await write("overwrite")(task).catch(() => {});
    });
    assert.equal(conflict.report.result, "failed");
    assert.equal(await readFile(join(root, week), "utf8"), "human");
  });
}

test("linked sources and parent directories cannot extend the summarizer's scope", async (t) => {
  const { night, put, root } = await workspace(t);
  await put("always.md", "private");
  await link(join(root, "always.md"), join(root, diary));
  await put("diary/2027-01-04.md", "today");
  await symlink(join(root, "diary"), join(root, "recent/days"));
  const { report, paths } = await night(1, write("overwrite"));
  assert.deepEqual(paths, ["recent/routines.md"]);
  assert.deepEqual(report.turns.map(({ result }) => result), ["failed", "failed", "done"]);
  assert.equal(await readFile(join(root, "diary/2027-01-04.md"), "utf8"), "today");
});
