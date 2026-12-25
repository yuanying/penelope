import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";

import { runHouse } from "../src/house.ts";

function board(t: TestContext, notes: string[]) {
  const dir = mkdtempSync(join(tmpdir(), "preview-"));
  t.after(() => rmSync(dir, { recursive: true }));
  const input = join(dir, "board.json");
  writeFileSync(input, JSON.stringify({
    title: "伝言板",
    components: [
      { id: "root", component: "List", children: { path: "/notes", componentId: "note" } },
      { id: "note", component: "Text", text: { "@path": "text" } },
    ],
    data: { notes: notes.map(text => ({ text })) },
  }));
  return { input, output: join(dir, "board.png") };
}

test("preview makes a 360 px PNG of the message board without a house connection", { timeout: 12_000 }, async t => {
  const { input, output } = board(t, ["お茶が入りました。", "窓辺の棚にあります。"]);
  const result = await runHouse(["widget", "preview", input, output], { CHROMIUM: process.env.CHROMIUM });
  assert.equal(result.code, 0, result.stderr);
  const png = readFileSync(output);
  assert.equal(png.subarray(0, 8).toString("hex"), "89504e470d0a1a0a");
  assert.equal(png.readUInt32BE(16), 360);
  assert.ok(png.readUInt32BE(20) > 40);
});

test("preview never requests a URL in a resident's text, even with the house configured", { timeout: 12_000 }, async t => {
  const requests: string[] = [];
  const server = createServer((req, res) => {
    requests.push(req.url!);
    res.end();
  });
  t.after(() => { server.close(); server.closeAllConnections(); });
  await new Promise<void>((resolve, reject) => server.once("error", reject).listen(0, "127.0.0.1", resolve));
  const address = server.address();
  assert.ok(address && typeof address !== "string");
  const origin = `http://127.0.0.1:${address.port}`;
  const { input, output } = board(t, [`</script><img src="${origin}/image">`]);
  const result = await runHouse(["widget", "preview", input, output], {
    CHROMIUM: process.env.CHROMIUM, HOUSE_URL: origin, HOUSE_TOKEN: "fake-house-surrogate",
  });
  assert.equal(result.code, 0, result.stderr);
  assert.deepEqual(requests, []);
});

test("a browser startup failure does not blame the widget's components", { timeout: 12_000 }, async t => {
  const { input, output } = board(t, ["お茶"]);
  const result = await runHouse(["widget", "preview", input, output], { CHROMIUM: input + ".missing" });
  assert.equal(result.code, 1);
  assert.match(result.stderr, /^house: widget preview: .*missing/);
});

test("preview refuses a board taller than 8000 px rather than cropping it", { timeout: 12_000 }, async t => {
  const { input, output } = board(t, Array(400).fill("お茶"));
  const result = await runHouse(["widget", "preview", input, output], { CHROMIUM: process.env.CHROMIUM });
  assert.equal(result.code, 1);
  assert.match(result.stderr, /\/components: .*8000/);
  assert.equal(existsSync(output), false);
});
