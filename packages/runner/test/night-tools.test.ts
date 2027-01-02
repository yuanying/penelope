import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, readdir, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";

import type { ExtensionToolContext, ToolDefinition } from "@earendil-works/pi-coding-agent";

import { splitTools } from "../src/memory-split.ts";
import { nightTools } from "../src/night-tools.ts";

async function workspace(t: TestContext) {
  const root = await mkdtemp(join(tmpdir(), "night-tools-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const config = { memoryDir: join(root, "memory"), sourcesDir: join(root, "sources"), sessionDir: join(root, "main"), subAgentDir: join(root, "agents") };
  await Promise.all(Object.values(config).map((dir) => mkdir(dir)));
  return config;
}

async function invoke(tools: ToolDefinition[], name: string, args: object): Promise<string> {
  const tool = tools.find((item) => item.name === name);
  assert.ok(tool, `missing ${name}`);
  const result = await tool.execute("test", args, undefined, undefined, {} as ExtensionToolContext);
  return result.content.map((part) => part.type === "text" ? part.text : "").join("\n");
}

const split = {
  parent: "Garden\n[Mint](garden/mint.md)\n[Tea](garden/tea.md)",
  cuts: [{ start: 1, child: "mint.md" }, { start: 3, child: "tea.md" }, { start: 5, child: "mint.md" }],
};

test("split copies even distant sections in order, preserving blank lines, BOM and line endings", async (t) => {
  const { memoryDir } = await workspace(t);
  const path = join(memoryDir, "garden.md");
  await writeFile(path, "\uFEFF# Mint\r\n\r\n# Tea\nSteep\n## More mint\n水");
  const { tools } = await splitTools(memoryDir, "garden.md");
  assert.equal(await invoke(tools, "read", { offset: 3, limit: 2 }), "3: # Tea\n4: Steep\n\n[Continue with offset=5, column=1]");
  await invoke(tools, "split", split);
  assert.equal(await readFile(join(memoryDir, "garden/mint.md"), "utf8"), "\uFEFF# Mint\r\n\r\n## More mint\n水");
  assert.equal(await readFile(join(memoryDir, "garden/tea.md"), "utf8"), "# Tea\nSteep\n");
  assert.equal(await readFile(path, "utf8"), split.parent);
  await assert.rejects(invoke(tools, "keep", {}));
});

test("read and split use the same line numbers even across a Unicode line separator", async (t) => {
  const { memoryDir } = await workspace(t);
  await writeFile(join(memoryDir, "garden.md"), "Mint\r\nx\u2028y\r# Tea\nSteep\nMint");
  const { tools } = await splitTools(memoryDir, "garden.md");
  assert.match(await invoke(tools, "read", {}), /^3: # Tea$/m);
  await invoke(tools, "split", split);
  assert.equal(await readFile(join(memoryDir, "garden/tea.md"), "utf8"), "# Tea\nSteep\n");
});

test("a missing child link names the child and leaves the original until the index is corrected", async (t) => {
  const { memoryDir } = await workspace(t);
  const path = join(memoryDir, "garden.md");
  await writeFile(path, "1\n2\n3\n4\n5");
  const { tools } = await splitTools(memoryDir, "garden.md");
  await assert.rejects(invoke(tools, "split", { ...split, parent: "[Mint](garden/mint.md) [Tea](garden/tree.md)" }), /tea\.md/);
  assert.deepEqual(await readdir(memoryDir), ["garden.md"]);
  assert.equal(await readFile(path, "utf8"), "1\n2\n3\n4\n5");
  const parent = "[Mint](./garden/mint.md#mint) [Tea][t]\n\n[t]: garden/tea.md";
  await invoke(tools, "split", { ...split, parent });
  assert.equal(await readFile(path, "utf8"), parent);
});

test("split rebases Markdown destinations but not examples, external links or fragments", async (t) => {
  const { memoryDir } = await workspace(t);
  await writeFile(join(memoryDir, "garden.md"), "[ref]: c.md\n[a](a.md?q#h) ![b](img/b.png)\nTea\n\n`[x](x.md)` [y](#y) [z](https://example.com)");
  const { tools } = await splitTools(memoryDir, "garden.md");
  await invoke(tools, "split", split);
  assert.equal(await readFile(join(memoryDir, "garden/mint.md"), "utf8"),
    "[ref]: ../c.md\n[a](../a.md?q#h) ![b](../img/b.png)\n`[x](x.md)` [y](#y) [z](https://example.com)");
});

test("a child name collision can be corrected in the same turn without touching existing files", async (t) => {
  const { memoryDir } = await workspace(t);
  const path = join(memoryDir, "garden.md");
  const body = "1\n2\n3\n4\n5";
  await writeFile(path, body);
  await mkdir(join(memoryDir, "garden"));
  await writeFile(join(memoryDir, "garden/tea.md"), "existing");
  const { tools } = await splitTools(memoryDir, "garden.md");
  await assert.rejects(invoke(tools, "split", split));
  assert.equal(await readFile(path, "utf8"), body);
  assert.deepEqual(await readdir(join(memoryDir, "garden")), ["tea.md"]);
  await invoke(tools, "split", {
    parent: "[Mint](garden/mint.md) [Tea](garden/hot.md)",
    cuts: [split.cuts[0], { start: 3, child: "hot.md" }, split.cuts[2]],
  });
  assert.equal(await readFile(join(memoryDir, "garden/hot.md"), "utf8"), "3\n4\n");
  assert.equal(await readFile(join(memoryDir, "garden/tea.md"), "utf8"), "existing");
});

test("a concurrent edit wins over a split and leaves no children or temporary file", async (t) => {
  const { memoryDir } = await workspace(t);
  const path = join(memoryDir, "garden.md");
  await writeFile(path, "1\n2\n3\n4\n5");
  const { tools } = await splitTools(memoryDir, "garden.md");
  await writeFile(path, "edited");
  await assert.rejects(invoke(tools, "split", split));
  await assert.rejects(invoke(tools, "keep", {}));
  assert.equal(await readFile(path, "utf8"), "edited");
  assert.deepEqual(await readdir(memoryDir, { recursive: true }).then((names) => names.filter((n) => n !== "garden")), ["garden.md"]);
});

test("split rejects missing or unordered lines, unsafe children and symlinked directories", async (t) => {
  const { memoryDir, sourcesDir } = await workspace(t);
  await writeFile(join(memoryDir, "garden.md"), "1\n2\n3\n4\n5\n");
  for (const cuts of [
    split.cuts.slice(1), [...split.cuts].reverse(), [...split.cuts, { start: 6, child: "past.md" }],
    ...["../outside.md", "INDEX.md", "file.txt"].map((child) => [{ start: 1, child }, ...split.cuts.slice(1)]),
  ]) {
    const { tools } = await splitTools(memoryDir, "garden.md");
    await assert.rejects(invoke(tools, "split", { ...split, cuts }));
  }
  await symlink(sourcesDir, join(memoryDir, "garden"));
  const { tools } = await splitTools(memoryDir, "garden.md");
  await assert.rejects(invoke(tools, "split", split));
  assert.deepEqual(await readdir(sourcesDir), []);
});

test("a verifier can page to the end of a long tool result on a single transcript line", async (t) => {
  const config = await workspace(t);
  const path = join(config.sessionDir, "today.jsonl");
  const evidence = "状態が変更されました。".repeat(5_000) + "END OF TOOL OUTPUT";
  await writeFile(path, `${JSON.stringify({
    type: "message", id: "6a761f60", parentId: null, timestamp: "2026-11-19T12:00:00.000Z",
    message: { role: "toolResult", toolName: "read", toolCallId: "one", content: [{ type: "text", text: evidence }], isError: false, timestamp: 1795089600000 },
  })}\n`);
  const tools = nightTools(config, [path]);
  let continuation = { offset: 1, column: 1 };
  let whole = "";
  for (let page = 0; page < 20; page++) {
    const result = await invoke(tools, "read", { path, ...continuation });
    const cursor = /\n\n\[Continue with offset=(\d+), column=(\d+)\]$/.exec(result);
    whole += cursor ? result.slice(0, cursor.index) : result;
    if (!cursor) break;
    continuation = { offset: Number(cursor[1]), column: Number(cursor[2]) };
  }
  assert.equal(JSON.parse(whole).message.content[0].text, evidence);
});

test("a transcript image does not use up the page before accompanying text", async (t) => {
  const config = await workspace(t);
  const path = join(config.sessionDir, "today.jsonl");
  const image = "AQID".repeat(16_000);
  await writeFile(path, `${JSON.stringify({
    type: "message", id: "6a761f60", parentId: null, timestamp: "2026-11-19T12:00:00.000Z",
    message: { role: "user", content: [{ type: "image", mimeType: "image/png", data: image }, { type: "text", text: "caption after image" }], timestamp: 1795089600000 },
  })}\n`);
  const text = await invoke(nightTools(config, [path]), "read", { path });
  const content = JSON.parse(text).message.content;
  assert.equal(content[1].text, "caption after image");
  assert.ok(content[0].data.length < 100);
});

test("content search locates evidence in an authorized transcript without searching neighboring records", async (t) => {
  const config = await workspace(t);
  const path = join(config.sessionDir, "today.jsonl");
  const other = join(config.sessionDir, "other.jsonl");
  await writeFile(path, `{}\n${JSON.stringify({ text: "x".repeat(58_000) + " the evidence" })}\n`);
  await writeFile(other, "private evidence\n");
  const tools = nightTools(config, [path]);
  const matches = await invoke(tools, "grep", { path: config.sessionDir, pattern: "evidence" });
  assert.match(matches, /today\.jsonl:2:\d+:.*the evidence/);
  assert.doesNotMatch(matches, /private evidence/);
  await assert.rejects(invoke(tools, "grep", { path: other, pattern: "private evidence" }));
});

test("night workers cannot discover or change recent summaries, even through a move", async (t) => {
  const config = await workspace(t);
  const path = "recent/history.md";
  await mkdir(join(config.memoryDir, "recent"));
  await writeFile(join(config.memoryDir, path), "example");
  await writeFile(join(config.memoryDir, "topic.md"), "example");
  for (const tools of [nightTools(config), nightTools(config, [])]) {
    assert.equal(await invoke(tools, "ls", { path: "." }), '["topic.md"]');
    assert.equal(await invoke(tools, "find", { pattern: "**/*.md" }), "topic.md");
    assert.doesNotMatch(await invoke(tools, "grep", { pattern: "example" }), /recent/);
    await assert.rejects(invoke(tools, "read", { path }));
    await assert.rejects(invoke(tools, "write", { path, content: "overwrite" }));
  }
  const curator = nightTools(config);
  await assert.rejects(invoke(curator, "move", { from: path, to: "old.md" }));
  await assert.rejects(invoke(curator, "move", { from: "topic.md", to: "recent/new.md" }));
  await assert.rejects(invoke(curator, "remove", { path }));
});

test("find searches nested memory files without crossing into the sources through symlinks", async (t) => {
  const config = await workspace(t);
  await mkdir(join(config.memoryDir, "diary"));
  await writeFile(join(config.memoryDir, "diary", "note.md"), "local");
  await writeFile(join(config.sourcesDir, "original.md"), "outside");
  await symlink(config.sourcesDir, join(config.memoryDir, "alias"));
  const tools = nightTools(config);
  assert.equal(await invoke(tools, "find", { pattern: "**/*.md" }), "diary/note.md");
  await assert.rejects(invoke(tools, "find", { path: config.sourcesDir, pattern: "**/*.md" }));
});
