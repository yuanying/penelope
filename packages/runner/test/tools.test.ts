import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, truncateSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, before, beforeEach, test } from "node:test";

import { REPLY_IMAGE_MAX_BYTES } from "@penelope/contract";

import type { ToolDefinition } from "@earendil-works/pi-coding-agent";
import { Backend } from "@penelope/sandbox-client";

import { Jobs } from "../src/jobs.ts";
import { backendTools, jobTools } from "../src/tools.ts";
import { FakeBackend, TOKEN } from "./fake-backend.ts";

let fake: FakeBackend;
let tools: Map<string, ToolDefinition>;
let home: string;

before(() => { process.env.TZ = "Asia/Tokyo"; });

// Each test has a backend and a home of its own, so that what one sent is not seen by the next.
beforeEach(async () => {
  fake = new FakeBackend();
  home = mkdtempSync(join(tmpdir(), "runner-tools-"));
  const backend = new Backend({ url: await fake.url, token: TOKEN, agent: "main" });
  tools = new Map(backendTools(backend, { home, house: { origin: new URL(await fake.url), token: TOKEN } }).map((tool) => [tool.name, tool]));
});
afterEach(() => {
  rmSync(home, { recursive: true, force: true });
  return fake.close();
});

async function call(name: string, params: Record<string, unknown>): Promise<string> {
  const tool = tools.get(name);
  assert.ok(tool, `no tool ${name}`);
  const result = await tool.execute("c-1", params as never, undefined, undefined, {} as never);
  return result.content.map((part) => (part.type === "text" ? part.text : "")).join("");
}

test("the tools", () => {
  assert.deepEqual([...tools.keys()].sort(), ["dm", "mood", "react", "reply", "reply_to_agent", "schedule_add", "schedule_list", "schedule_remove", "self_event", "sleep"]);
  for (const tool of tools.values()) assert.ok(tool.description.length > 0);
});

test("sleep shows the accepted local wake time and duration when it clamps the request", async () => {
  const requested = "2026-11-17T09:00:00Z";
  fake.sleepResponse = { wake_at: "2026-11-16T16:00:00-05:00", duration_seconds: 41_400, clamped: true };
  const result = await call("sleep", { wake_at: requested });
  assert.match(result, /^Wake time clamped to 2026-11-17T06:00:00\+09:00 \(11h 30m from now\) by the maximum sleep duration\./);
  assert.deepEqual(fake.sent("POST", "/v1/sleep"), [{ agent: "main", wake_at: requested }]);
});

for (const clamped of [false, true]) {
  test(`sleep says how to start the session switch when the request is ${clamped ? "clamped" : "accepted as given"}`, async () => {
    const wake_at = "2026-11-16T16:00:00-05:00";
    fake.sleepResponse = { wake_at, duration_seconds: 41_400, clamped };
    const result = await call("sleep", { wake_at });
    assert.match(result, /End this turn without calling another tool to start sleep and the session switch/);
  });
}

test("job_list returns started_at in the runner's time zone", async (t) => {
  const limits = { max: 1, maxSeconds: 60, tailChars: 100 };
  const jobs = new Jobs({
    home, dir: join(home, "jobs"), limits,
    backend: new Backend({ url: await fake.url, token: TOKEN, agent: "main" }),
    log: () => {}, retryMs: 20,
  });
  t.mock.method(jobs, "list", () => [{
    id: "a12b34cd", command: "make all", cwd: home, started_at: "2026-12-05T16:20:00.000Z",
    timeout_seconds: 60, output: join(home, "jobs/a12b34cd/output.log"),
  }]);
  for (const tool of jobTools(jobs, limits)) tools.set(tool.name, tool);
  const [job] = JSON.parse(await call("job_list", {}));
  assert.equal(job.started_at, "2026-12-06T01:20:00.000+09:00");
});

test("mood lets the main session set a lasting face with its sentence", async () => {
  const mood = "Calm and curious.";
  assert.equal(await call("mood", { mood, face: "thinking" }), "Mood set.");
  assert.deepEqual(fake.sent("POST", "/v1/mood"), [{ agent: "main", mood, face: "thinking" }]);
});

test("reply distinguishes addressees who are absent from those who are not awake", async () => {
  fake.houseReplyResult = {
    id: "s-one", destination: { kind: "room", room: { id: "living", name: "居間" } },
    absent_to: ["moss"], not_delivered: [{ id: "fern", name: "Fern", kind: "agent" }],
    occupants: [{ id: "lee", name: "Lee", kind: "person" }, { id: "fern", name: "Fern", kind: "agent" }],
  };
  const result = await call("reply", { text: "done", expression: "happy", to: ["fern", "moss"] });
  assert.equal(result, "Sent to 居間 (living), id s-one.\nHere now: Lee (lee)\nNot in the room: moss\nNot delivered (not awake): Fern (fern)");
  assert.deepEqual(fake.sent("POST", "/v1/agent/reply"), [{ text: "done", expression: "happy", to: ["fern", "moss"] }]);
});

test("reply tells the speaker when no one else is in the room", async () => {
  fake.houseReplyResult = {
    id: "s-one", destination: { kind: "room", room: { id: "living", name: "居間" } },
    absent_to: [], not_delivered: [], occupants: [],
  };
  assert.match(await call("reply", { text: "Hello?" }), /\nNo one else is in the room$/);
});

test("reply reports a confirmed outing destination and any absent addressees", async () => {
  fake.houseReplyResult = {
    id: "s-one", destination: { kind: "outing", outing: { owner_id: "lee" } },
    absent_to: ["moss"], not_delivered: [], occupants: [{ id: "lee", name: "Lee", kind: "person" }],
  };
  assert.match(await call("reply", { text: "done", to: ["moss"] }), /Destination: outing conversation\nHere now: Lee \(lee\)\nNot in the outing: moss/);
});

test("reply rejects an outing confirmation without an owner ID", async () => {
  fake.houseReplyResult = {
    id: "s-one", destination: { kind: "outing", outing: {} }, absent_to: [], not_delivered: [], occupants: [],
  };
  await assert.rejects(call("reply", { text: "done" }), /invalid reply confirmation/);
});

test("reply does not confirm a room delivery without an occupant snapshot", async () => {
  fake.houseReplyResult = {
    id: "s-one", destination: { kind: "room", room: { id: "living", name: "居間" } }, absent_to: [], not_delivered: [],
  };
  await assert.rejects(call("reply", { text: "done" }), /invalid reply confirmation; the speech may already have been recorded/);
});

test("reply cannot confirm a DM as a room or outing delivery", async () => {
  fake.houseReplyResult = {
    id: "s-one", destination: { kind: "dm", dm: { agent_id: "ivy", owner_id: "lee" } }, not_delivered: [],
  };
  await assert.rejects(call("reply", { text: "hello" }), /invalid reply confirmation/);
});

test("reply outside a conversation suggests dm without forwarding the message", async (t) => {
  const paths: string[] = [];
  t.mock.method(globalThis, "fetch", async (url: URL) => {
    paths.push(url.pathname);
    return Response.json({ error: "not-in-a-conversation" }, { status: 409 });
  });
  await assert.rejects(call("reply", { text: "hello" }), /Not sent: .*dm.*owner/);
  assert.deepEqual(paths, ["/v1/agent/reply"]);
});

test("dm sends an image and expression privately without a room addressee", async () => {
  writeFileSync(join(home, "cat.png"), "cat");
  const result = await call("dm", { images: ["cat.png"], expression: "happy" });
  assert.deepEqual(fake.sent("POST", "/v1/agent/dm"), [
    { text: "", images: [{ name: "cat.png", data: "Y2F0" }], expression: "happy" },
  ]);
  assert.match(result, /Destination: direct message to lee/);
});

test("dm reports a missing owner without sending the message elsewhere", async (t) => {
  const paths: string[] = [];
  t.mock.method(globalThis, "fetch", async (url: URL) => {
    paths.push(url.pathname);
    return Response.json({ error: "owner-not-configured" }, { status: 409 });
  });
  await assert.rejects(call("dm", { text: "private" }), /owner-not-configured/);
  assert.deepEqual(paths, ["/v1/agent/dm"]);
});

test("reply accepts 20,000 characters but does not send a longer message", async () => {
  const text = "あ".repeat(20_000);
  await assert.rejects(call("reply", { text: text + "い" }), /20000/);
  assert.match(await call("reply", { text }), /^Sent to /);
  assert.deepEqual(fake.sent("POST", "/v1/agent/reply"), [{ text }]);
});

test("reply sends nothing when the text is blank and there are no images", async () => {
  await assert.rejects(call("reply", { text: " \n", images: [] }), /text or an image/);
  assert.deepEqual(fake.sent("POST", "/v1/agent/reply"), []);
});

test("reply does not resend a speech whose confirmation could not be read", async () => {
  fake.houseReplyResult = { id: "s-one" };
  await assert.rejects(call("reply", { text: "done" }), /may already have been recorded/);
  assert.deepEqual(fake.sent("POST", "/v1/agent/reply"), [{ text: "done" }]);
});

test("reply posts the speech to the house as JSON with the house token and does not follow redirects", async (t) => {
  const requests: Request[] = [];
  t.mock.method(globalThis, "fetch", async (url: URL, init: RequestInit) => {
    requests.push(new Request(url, init));
    return Response.json({ id: "s-one", destination: { kind: "outing", outing: { owner_id: "lee" } }, absent_to: [], occupants: [], not_delivered: [] });
  });
  await call("reply", { text: "done" });
  const [request] = requests;
  assert.equal(request?.url, `${await fake.url}/v1/agent/reply`);
  assert.equal(request.method, "POST");
  assert.equal(request.redirect, "manual");
  assert.equal(request.headers.get("authorization"), `Bearer ${TOKEN}`);
  assert.equal(request.headers.get("content-type"), "application/json");
  assert.deepEqual(await request.json(), { text: "done" });
});

test("reply treats a house server error as an unconfirmed delivery", async (t) => {
  t.mock.method(globalThis, "fetch", async () => new Response(null, { status: 503 }));
  await assert.rejects(call("reply", { text: "done" }), /may already have been recorded/);
});

test("reply treats a transport error as an unconfirmed delivery", async (t) => {
  t.mock.method(globalThis, "fetch", async () => { throw new TypeError("connection closed"); });
  await assert.rejects(call("reply", { text: "done" }), /may already have been recorded/);
});

test("reply accepts a confirmed room delivery with an extra field", async () => {
  fake.houseReplyResult = {
    id: "s-one", destination: { kind: "room", room: { id: "living", name: "居間" } },
    absent_to: [], not_delivered: [], occupants: [], ignored_to: ["fern"],
  };
  assert.equal(await call("reply", { text: "done" }), "Sent to 居間 (living), id s-one.\nNo one else is in the room");
});

test("reply and dm without a configured house fail without sending to the backend", async () => {
  const backend = new Backend({ url: await fake.url, token: TOKEN, agent: "main" });
  tools = new Map(backendTools(backend, { home }).map((tool) => [tool.name, tool]));
  await assert.rejects(call("reply", { text: "done" }), /house is not configured/);
  await assert.rejects(call("dm", { text: "done" }), /house is not configured/);
  assert.deepEqual(fake.order(), []);
});

test("reply sends images in order even when given no text", async () => {
  mkdirSync(join(home, "out"));
  const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1]);
  const jpeg = Buffer.from([0xff, 0xd8, 0xff, 2]);
  writeFileSync(join(home, "out", "cat.png"), png);
  writeFileSync(join(home, "dog.jpg"), jpeg);
  assert.match(await call("reply", { images: ["out/cat.png", join(home, "dog.jpg")] }), /r-1/);
  assert.deepEqual(fake.sent("POST", "/v1/agent/reply"), [
    {
      text: "",
      images: [
        { name: "cat.png", data: png.toString("base64") },
        { name: "dog.jpg", data: jpeg.toString("base64") },
      ],
    },
  ]);
});

test("reply sends nothing when an image cannot be read, and says which", async () => {
  // Guards against: a reply that reaches the owner without an image she meant to show.
  writeFileSync(join(home, "ok.png"), "x");
  mkdirSync(join(home, "folder"));
  await assert.rejects(call("reply", { text: "見て", images: ["ok.png", "missing.png"] }), /missing\.png/);
  await assert.rejects(call("reply", { text: "見て", images: ["folder"] }), /folder/);
  await assert.rejects(call("reply", { text: "見て", images: ["1", "2", "3", "4", "5"] }), /at most 4/);
  assert.deepEqual(fake.sent("POST", "/v1/agent/reply"), []);
});

test("reply sends nothing for an image over the size limit, and does not read it", async () => {
  // Guards against: a file of any size read into memory and sent through the Sentinel.
  writeFileSync(join(home, "huge.png"), "");
  truncateSync(join(home, "huge.png"), REPLY_IMAGE_MAX_BYTES + 1);
  await assert.rejects(call("reply", { text: "見て", images: ["huge.png"] }), /huge\.png/);
  assert.deepEqual(fake.sent("POST", "/v1/agent/reply"), []);
});

test("reply gives the house's refusal of an image as its error", async () => {
  fake.refuseReplies = "not sent: image 1 (notes.png) is not a PNG, JPEG, GIF or WebP image";
  writeFileSync(join(home, "notes.png"), "just text");
  await assert.rejects(call("reply", { text: "見て", images: ["notes.png"] }), /notes\.png\) is not a PNG/);
});

test("reply_to_agent answers in the task of the a2a event it names", async () => {
  // Guards against: her answer to another agent not reaching the backend's reply path, or a refusal taken as sent.
  assert.match(await call("reply_to_agent", { in_reply_to: 7, state: "input-required", text: "Which one?" }), /input-required/);
  assert.match(await call("reply_to_agent", { in_reply_to: 7, state: "completed" }), /completed/);
  assert.deepEqual(fake.sent("POST", "/v1/a2a/replies"), [
    { agent: "main", in_reply_to: 7, state: "input-required", text: "Which one?" },
    { agent: "main", in_reply_to: 7, state: "completed" },
  ]);
  await assert.rejects(call("reply_to_agent", { in_reply_to: 404, state: "completed" }), /404/);
});

test("reply_to_agent uploads the bytes of a sandbox image as the completed answer", async () => {
  const image = Buffer.from("R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7", "base64");
  writeFileSync(join(home, "diagram.gif"), image);
  assert.match(await call("reply_to_agent", { in_reply_to: 7, state: "completed", images: ["diagram.gif"] }), /completed/);
  assert.deepEqual(fake.sent("POST", "/v1/a2a/replies"), [{
    agent: "main", in_reply_to: 7, state: "completed", images: [{ name: "diagram.gif", data: image.toString("base64") }],
  }]);
});

test("schedules are added, listed and removed", async () => {
  const added = JSON.parse(await call("schedule_add", { reason: "look at CI", at: "2026-11-15T09:00:00Z" }));
  assert.deepEqual(added, { id: "s-1", agent: "main", reason: "look at CI", at: "2026-11-15T09:00:00Z" });
  assert.deepEqual(JSON.parse(await call("schedule_list", {})), [added]);
  await call("schedule_remove", { id: "s-1" });
  assert.deepEqual(JSON.parse(await call("schedule_list", {})), []);
});

test("a schedule takes a cron expression or a time, not both", async () => {
  await assert.rejects(call("schedule_add", { reason: "x" }), /cron or at/);
  await assert.rejects(call("schedule_add", { reason: "x", cron: "0 9 * * *", at: "2026-11-15T09:00:00Z" }), /cron or at/);
});

test("self_event sends the event to herself", async () => {
  await call("self_event", { id: "e-1", summary: "the build is done", payload: { ok: true } });
  await call("self_event", { id: "e-2", summary: "no payload" });
  assert.deepEqual(fake.sent("POST", "/v1/self-events"), [
    { agent: "main", id: "e-1", summary: "the build is done", payload: { ok: true } },
    { agent: "main", id: "e-2", summary: "no payload", payload: null },
  ]);
});

test("a failure of the backend is the tool's error", async () => {
  await assert.rejects(call("schedule_remove", { id: "missing" }), /404/);
});
