import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { before, test } from "node:test";

import { memoryMap } from "../src/memory-map.ts";
import { memorySnapshot } from "../src/night-memory.ts";

before(() => { process.env.TZ = "Asia/Tokyo"; });

const today = "2026-11-21";

test("the map shows Markdown sections and local file links without copying the body", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "memory-map-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  await mkdir(join(root, "topics"));
  await writeFile(join(root, "topics/index.md"), [
    "# Current", "body outside the map", "[live][topic] [missing](../gone.md#section)",
    "", "[topic]: ../topic%20name.md#section", "", "Next", "----", "```md", "# example", "[example](none.md)", "```", "",
  ].join("\n"));
  await writeFile(join(root, "topic name.md"), "# Detail\n");
  await writeFile(join(root, "unlinked.md"), "No links\n");
  const { text: map } = await memoryMap(root, await memorySnapshot(root), [], today);
  assert.match(map, /"topic name\.md",9,null,null,null,0,1/);
  assert.match(map, /"unlinked\.md",9,null,null,null,0,0/);
  assert.match(map, /"topics\/"\n\["index\.md",\d+,null,null,null,0,0,\[\["Current",6\],\["Next",6\]\],\["gone\.md"\],\["topic name\.md"\]\]/);
  assert.doesNotMatch(map, /body outside the map|none\.md|# example/);
});

test("the map omits recent summaries and does not list links to them as broken", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "memory-map-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  await mkdir(join(root, "recent"));
  await writeFile(join(root, "recent/history.md"), "[topic](../topic.md)");
  await writeFile(join(root, "topic.md"), "[history](recent/history.md)");
  const { text: map } = await memoryMap(root, await memorySnapshot(root), [], today);
  assert.doesNotMatch(map, /recent|history.md/);
  assert.match(map, /"topic\.md",\d+,null,null,null,0,0/);
});

test("the map counts each use of a reference and resolves its destination the same way as a repaired link", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "memory-map-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  await writeFile(join(root, "index.md"), "[TOPIC] [read][topic] ![topic][] [not a file](https://example.com/gone.md)\n\n[topic]: /memory/topic%20name.md&#35;section\n[unused]: missing.md\n");
  await writeFile(join(root, "topic name.md"), "# Topic\n");
  const { text: map } = await memoryMap(root, await memorySnapshot(root), [], today);
  assert.match(map, /"topic name\.md",8,null,null,null,0,3/);
  assert.doesNotMatch(map, /gone\.md|missing\.md/);
});

test("only paths through indexes from the root count, even when topics link to one another", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "memory-map-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  await mkdir(join(root, "archive"));
  await mkdir(join(root, "diary"));
  await writeFile(join(root, "INDEX.md"), "[old](archive/INDEX.md) [one](one.md) [folder](diary/)");
  await writeFile(join(root, "archive/INDEX.md"), "[trip](trip.md) [back](../INDEX.md)");
  await writeFile(join(root, "archive/trip.md"), "");
  await writeFile(join(root, "archive/other.md"), "");
  await writeFile(join(root, "one.md"), "[two](two.md)");
  await writeFile(join(root, "two.md"), "[three](three.md)");
  await writeFile(join(root, "three.md"), "[two](two.md)");
  await writeFile(join(root, "diary/day.md"), "");
  await writeFile(join(root, "always.md"), "");
  const { text } = await memoryMap(root, await memorySnapshot(root), [], today, new Map());
  assert.ok(text.includes('["archive/other.md","three.md","two.md"]'));
});

test("the map uses the index target only for a parent up to 15,000 bytes linking to a child file", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "memory-map-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  await writeFile(join(root, "INDEX.md"), "[a](a.md) [b](b.md) [c](c.md)");
  for (const name of ["a", "b", "c"]) {
    await mkdir(join(root, name, "dir"), { recursive: true });
    await writeFile(join(root, name, "dir/child.md"), "");
    const link = name === "c" ? "[dir](c/dir/)" : `[child](${name}/dir/child.md)`;
    await writeFile(join(root, name + ".md"), link.padEnd(name === "b" ? 15001 : 15000, "x"));
  }
  const { text } = await memoryMap(root, await memorySnapshot(root), [], today, new Map());
  assert.ok(text.includes('[["a.md",15000]]'));
  assert.ok(text.includes('[["b.md",15001]]'));
  assert.ok(text.includes('["b/dir/child.md","c/dir/child.md"]'));
});

test("daytime commits advance the last change but not the last write by a night worker", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "memory-map-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const git = (...args: string[]) => execFileSync("git", args, { cwd: root, stdio: "ignore" });
  git("init", "--quiet");
  for (const [day, subject, trailer] of [["01", "Old turn", ""], ["02", "Night turn", "Night-stage: curator"], ["03", "Day turn", ""]]) {
    await writeFile(join(root, "topic.md"), `# Topic ${day}\n`);
    git("add", "topic.md");
    execFileSync("git", ["-c", "user.name=Test", "-c", "user.email=test@example.com", "-c", "commit.gpgsign=false",
      "commit", "--quiet", "-m", subject!, ...(trailer ? ["-m", trailer] : [])], {
      cwd: root,
      env: { ...process.env, GIT_COMMITTER_DATE: `2026-11-${day}T23:30:00Z` },
    });
  }
  assert.match((await memoryMap(root, await memorySnapshot(root), [], today)).text, /"topic\.md",11,"2026-11-04","2026-11-03"/);
});
