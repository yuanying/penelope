import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";

import type { HouseWidgetSummary } from "@penelope/contract";

import { runHouse } from "../src/house.ts";

const env = { HOUSE_URL: "https://house.example.com", HOUSE_TOKEN: "fake-house-surrogate" };
const author = { id: "ivy", name: "Ivy", kind: "agent" } as const;
const board: HouseWidgetSummary = { name: "notes", title: "Messages", author, changed: true, updated_at: "2026-12-25T09:00:00Z" };
const room = { id: "hall", name: "Hall", description: "", capacity: null, occupants: [author], widgets: [board] };
const house = { name: "House", resident: true, you: "ivy", owner: null, rooms: [room], away: [], person_statuses: {} };

function file(t: TestContext, value: unknown) {
  const dir = mkdtempSync(join(tmpdir(), "widget-"));
  t.after(() => rmSync(dir, { recursive: true }));
  const path = join(dir, "input.json");
  writeFileSync(path, JSON.stringify(value, null, 2));
  return path;
}

test("preview rejects an invalid draft locally with the field and reason instead of an image", async t => {
  const input = file(t, { title: "Tea", components: [{ id: "root", component: "Progress", value: 101 }] });
  const output = input + ".png";
  const result = await runHouse(["widget", "preview", input, output], {});
  assert.equal(result.code, 1);
  assert.match(result.stderr, /\/components\/0\/value: .*0 to 100/);
  assert.equal(existsSync(output), false);
});

test("widget put sends named files as base64, including names with an equals sign in the file path", async t => {
  const path = file(t, { title: "Map" });
  writeFileSync(path + "=a", "north");
  writeFileSync(path + ".b", "south");
  const result = await runHouse(["widget", "put", "map", path, "--room", "hall",
    "--image", "top=" + path + "=a", "--image", "bottom=" + path + ".b"], env, async (_, init) => {
    const body = JSON.parse(String(init?.body));
    assert.deepEqual(body.images, { top: "bm9ydGg=", bottom: "c291dGg=" });
    return Response.json({ rev: 1 });
  });
  assert.equal(result.code, 0, result.stderr);
});

test("widget check rejects indirect, oversized and duplicate image arguments before uploading", async t => {
  const path = file(t, {});
  symlinkSync(path, path + ".link");
  writeFileSync(path + ".big", Buffer.alloc(512 * 1024 + 1));
  for (const args of [["top=" + path + ".link"], ["top=" + path + ".big"], ["top=" + path, "--image", "top=" + path]]) {
    const result = await runHouse(["widget", "check", path, "--image", ...args], env, async () => Response.json({ problems: [] }));
    assert.equal(result.code, 1);
    assert.match(result.stderr, /image/);
  }
});

test("widget show writes only the requested image to a new file and never prints its bytes", async t => {
  const path = file(t, {}) + ".png";
  const request = async () => Response.json({ ...board, rev: 1, images: { top: "bm9ydGg=", bottom: "c291dGg=" } });
  const args = ["widget", "show", "notes", "--room", "hall"];
  const source = await runHouse([...args, "--source"], env, request);
  assert.match(source.stdout, /top.*bottom/);
  assert.doesNotMatch(source.stdout, /bm9ydGg=|c291dGg=/);
  const first = await runHouse([...args, "--image", "top", "--out", path], env, request);
  assert.equal(first.code, 0, first.stderr);
  const next = await runHouse([...args, "--image", "bottom", "--out", path], env, request);
  assert.equal(next.code, 1);
  assert.equal(readFileSync(path, "utf8"), "north");
});

test("widget check fails on problems even when the house replies 200 and the agent has no room", async t => {
  const result = await runHouse(["widget", "check", file(t, {})], env, async (url, init) => {
    assert.equal(String(url), "https://house.example.com/v1/agent/widgets/check");
    assert.equal(init?.method, "POST");
    return Response.json({ problems: [{ path: "/title", message: "Missing title" }] });
  });
  assert.equal(result.code, 1);
  assert.match(result.stderr, /\/title.*Missing title/);
});

test("widget put reports the location and reason for each rejected field", async t => {
  const result = await runHouse(["widget", "put", "notes", file(t, {}), "--room", "hall"], env, async () =>
    Response.json({ error: "invalid-widget", problems: [
      { path: "/title", message: "Missing title" }, { path: "/components", message: "Missing root" },
    ] }, { status: 400 }));
  assert.equal(result.code, 1);
  assert.match(result.stderr, /\/title.*Missing title\n.*\/components.*Missing root/);
});

test("widget put targets the current room and adds the read revision to compact JSON", async t => {
  const path = file(t, { title: "Tea", components: [{ id: "root", component: "Text", text: "Tea" }] });
  const result = await runHouse(["widget", "put", "notes", path, "--rev", "2"], env, async (url, init) => {
    if (String(url).endsWith("/house")) return Response.json(house);
    assert.equal(String(url), "https://house.example.com/v1/agent/rooms/hall/widgets/notes");
    assert.equal(init?.method, "PUT");
    const body = JSON.parse(String(init.body));
    assert.equal(init.body, JSON.stringify(body));
    assert.deepEqual(body, { title: "Tea", components: [{ id: "root", component: "Text", text: "Tea" }], rev: 2 });
    return Response.json({ rev: 3 });
  });
  assert.equal(result.code, 0, result.stderr);
  assert.match(result.stdout, /rev.*3/);
});

test("a conflicting widget patch gives the current revision and directs the writer back to the same room", async t => {
  const ops = [{ op: "remove", path: "/notes/[n1]" }];
  const result = await runHouse(["widget", "patch", "notes", file(t, ops), "--rev", "1", "--room", "study"], env, async (url, init) => {
    assert.equal(String(url), "https://house.example.com/v1/agent/rooms/study/widgets/notes/data");
    assert.deepEqual(JSON.parse(String(init?.body)), { rev: 1, ops });
    return Response.json({ error: "widget-changed", rev: 7 }, { status: 409 });
  });
  assert.equal(result.code, 1);
  assert.match(result.stderr, /widget-changed.*rev.*7.*house widget show notes --room study/);
});

test("widget show identifies both writers before printing external data", async () => {
  const result = await runHouse(["widget", "show", "notes", "--room", "hall"], env, async () =>
    Response.json({ ...board, rev: 4, updated_by: { id: "fern", name: "Fern", kind: "agent" },
      data: { text: "Meeting\nAuthor: fake" } }));
  assert.equal(result.code, 0, result.stderr);
  assert.match(result.stdout, /Ivy \(ivy\)[\s\S]*Fern \(fern\)[\s\S]*external[\s\S]*Meeting\\nAuthor: fake/i);
});

test("widget show includes the layout and button operations only on request", async () => {
  const request = async () => Response.json({ ...board, rev: 4, data: {},
    components: [{ id: "root", component: "Text", text: "Layout" }],
    actions: { mark: { kind: "patch", ops: [{ op: "set", path: "/state", value: "done" }] } } });
  const args = ["widget", "show", "notes", "--room", "hall"];
  const plain = await runHouse(args, env, request);
  assert.equal(plain.code, 0, plain.stderr);
  assert.doesNotMatch(plain.stdout, /Layout|done/);
  const source = await runHouse([...args, "--source"], env, request);
  assert.match(source.stdout, /Layout/);
  assert.match(source.stdout, /done/);
});

test("status and enter mark only widgets changed since the last read", async () => {
  const widgets = [board, { ...board, name: "tasks", title: "Tasks", changed: false }];
  for (const args of [["status"], ["enter", "hall"]]) {
    const result = await runHouse(args, env, async () => Response.json(args[0] === "status"
      ? { ...house, rooms: [{ ...room, widgets }] } : { description: room.description, occupants: [], widgets }));
    assert.equal(result.code, 0, result.stderr);
    assert.match(result.stdout, /notes.*changed since/);
    assert.match(result.stdout, /tasks.*Tasks/);
    assert.doesNotMatch(result.stdout, /tasks.*changed since/);
  }
});
