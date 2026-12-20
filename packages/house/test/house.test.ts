import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";

import type { HouseAgentStatus, HouseConversationSyncResult, HouseEnterResult, HouseReplyResult, HouseView } from "@penelope/contract";
import type { SenderCheck } from "@penelope/service-account-auth";

import { parseConfig } from "../src/config.ts";
import { startHouse } from "../src/server.ts";

const awake: HouseAgentStatus = { mood: null, sleepiness: 4, sleep: { state: "awake" } };
const sleeping: HouseAgentStatus = { mood: "quiet", sleepiness: 95, sleep: { state: "falling_asleep", wake_at: "2026-11-27T11:00:00Z" } };
const fixture = {
  name: "Example house",
  listen: { host: "127.0.0.1", port: 0 },
  auth: { gated_assertion: { issuer: "https://gate.example.com", jwks_url: "https://gate.example.com/jwks", public_url: "https://house.example.com" } },
  rooms: [
    { id: "living", name: "居間", description: "A place to talk", capacity: null },
    { id: "bath", name: "風呂", description: "One at a time", capacity: 1 },
  ],
  agents: [
    { id: "ivy", name: "Ivy", service_account: "example/plant" },
    { id: "fern", name: "Fern", service_account: "example/fern" },
    { id: "moss", name: "Moss", service_account: "example/moss" },
  ],
};

const check: SenderCheck = {
  name: "test",
  precedence: 0,
  carries: (headers) => typeof headers["x-test-subject"] === "string",
  async check(headers) {
    return { kind: "subject", subject: `system:serviceaccount:example:${headers["x-test-subject"]}` };
  },
};

async function open(t: TestContext, options: { database?: string; now?: () => number; rooms?: unknown[] } = {}) {
  const stockDir = mkdtempSync(join(tmpdir(), "penelope-house-stock-"));
  t.after(() => rmSync(stockDir, { recursive: true, force: true }));
  const config = parseConfig({ ...fixture, rooms: options.rooms ?? fixture.rooms, database: options.database ?? ":memory:", stock: { dir: stockDir } });
  const server = await startHouse(config, { checks: [check], now: options.now });
  t.after(server.close);
  const request = (agent: string, path: string, method = "GET", body?: unknown) => fetch(`http://127.0.0.1:${server.port}/v1/agent${path}`, {
    method,
    headers: { "x-test-subject": agent, ...(body === undefined ? {} : { "content-type": "application/json" }) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const json = async <T>(response: Promise<Response>): Promise<T> => {
    const answer = await response;
    assert.equal(answer.status, 200);
    return await answer.json() as T;
  };
  return {
    close: server.close,
    request,
    view: (agent: string) => json<HouseView>(request(agent, "/house")),
    enter: (agent: string, room = "living") => json<HouseEnterResult>(request(agent, `/rooms/${room}/enter`, "POST")),
    say: (agent: string, text: string, to?: string[]) => json<HouseReplyResult>(request(agent, "/reply", "POST", { text, to })),
    sync: (agent: string, status = awake, ack?: string[]) => json<HouseConversationSyncResult>(request(agent, "/sync", "POST", { protocol: 5, status: { ...status, paused: false }, ack })),
  };
}

const conversations = ({ deliveries }: HouseConversationSyncResult) => deliveries.filter((row) => row.kind === "conversation");

test("without MCP settings the house does not open an MCP endpoint", async (t) => {
  const house = await open(t);
  assert.equal((await house.request("plant", "/mcp", "POST", { jsonrpc: "2.0", id: 1, method: "ping" })).status, 404);
});

test("sync rejects requests without protocol 5 and a boolean paused flag", async (t) => {
  const house = await open(t);
  assert.equal((await house.request("plant", "/sync", "POST", { protocol: 5, status: awake })).status, 400);
  for (const protocol of [undefined, 2, 3, 4]) {
    const response = await house.request("plant", "/sync", "POST", { status: { ...awake, paused: false }, protocol });
    assert.equal(response.status, 400);
  }
});

test("agent views include an empty person status map when no people are registered", async (t) => {
  const house = await open(t);
  assert.deepEqual((await house.view("plant")).person_statuses, {});
  assert.deepEqual((await house.sync("plant")).house.person_statuses, {});
});

test("a denied move returns 403 even when full and leaves the resident in place", async (t) => {
  const house = await open(t, { rooms: [fixture.rooms[0], { ...fixture.rooms[1], allowed_residents: ["fern"] }] });
  await house.enter("plant");
  await house.enter("fern", "bath");
  const denied = await house.request("plant", "/rooms/bath/enter", "POST");
  assert.equal(denied.status, 403);
  assert.deepEqual(await denied.json(), { error: "room access denied" });
  const { rooms } = await house.view("plant");
  assert.deepEqual(rooms.map((room) => room.occupants.map(({ id }) => id)), [["ivy"], ["fern"]]);
  assert.ok(!("allowed_residents" in rooms[1]!));
});

test("revoking entry on restart clears membership but keeps speech already addressed to the agent", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "penelope-house-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const database = join(dir, "house.sqlite");
  const before = await open(t, { database });
  await before.enter("plant");
  await before.enter("fern");
  await before.say("plant", "See you tomorrow");
  await before.close();

  const after = await open(t, { database, rooms: [{ ...fixture.rooms[0], allowed_residents: [] }] });
  assert.deepEqual((await after.view("fern")).rooms[0]?.occupants, []);
  assert.deepEqual(conversations(await after.sync("fern")).map(({ event }) => event.kind), ["speech"]);
  assert.equal((await after.request("fern", "/rooms/living/enter", "POST")).status, 403);
});

test("room access lists reject null, unregistered and repeated residents", () => {
  for (const allowed_residents of [null, ["plant"], ["ivy", "ivy"]]) {
    assert.throws(() => parseConfig({ ...fixture, rooms: [{ ...fixture.rooms[0], allowed_residents }] }), /allowed_residents/);
  }
});

test("a move to a full room leaves the resident in the old room", async (t) => {
  const house = await open(t);
  await house.enter("fern", "bath");
  await house.enter("plant");

  assert.equal((await house.request("plant", "/rooms/bath/enter", "POST")).status, 409);
  assert.deepEqual((await house.view("plant")).rooms.map((room) => room.occupants.map(({ id }) => id)), [["ivy"], ["fern"]]);
});

test("entering returns only occupants and does not deliver earlier speech", async (t) => {
  const house = await open(t);
  await house.enter("plant");
  await house.say("plant", "Before Fern arrived");

  assert.deepEqual(await house.enter("fern"), { occupants: [
    { id: "ivy", name: "Ivy", kind: "agent", status: null },
    { id: "fern", name: "Fern", kind: "agent", status: null },
  ] });
  assert.deepEqual(conversations(await house.sync("fern")), []);
});

test("entry and departure notify only the other occupants and include a snapshot after each change", async (t) => {
  const house = await open(t);
  await house.enter("plant");
  await house.enter("fern");
  assert.equal((await house.request("fern", "/room", "DELETE")).status, 204);

  const changes = conversations(await house.sync("plant")).map(({ event, delivery }) => {
    assert.ok("room" in event && event.kind !== "speech");
    return [event.kind, event.actor.id, delivery, event.occupants];
  });
  const ivy = { id: "ivy", name: "Ivy", kind: "agent" };
  const fern = { id: "fern", name: "Fern", kind: "agent" };
  assert.deepEqual(changes, [
    ["enter", "fern", "now", [ivy, fern]], ["leave", "fern", "batch", [ivy]],
  ]);
  assert.deepEqual(conversations(await house.sync("moss")), []);
});

test("speech reaches every eligible listener but only explicit addressees get a reply hint", async (t) => {
  const house = await open(t, { now: () => Date.parse("2026-11-27T10:00:00Z") });
  await house.enter("fern");
  await house.enter("moss");
  await house.enter("plant");
  const { id } = await house.say("plant", "@Moss is in the room", ["fern"]);

  const addressed = conversations(await house.sync("fern")).find(({ event }) => event.id === id);
  assert.deepEqual(addressed, {
    event: { kind: "speech", id, actor: { id: "ivy", name: "Ivy", kind: "agent" }, room: { id: "living", name: "居間" }, occurred_at: "2026-11-27T10:00:00.000Z", text: "@Moss is in the room", to: ["fern"] },
    kind: "conversation", delivery: "now", stream: "living", owner: false, answer_via: { tool: "reply" },
    appearance: [
      { id: "moss", name: "Moss", kind: "agent", status: null },
      { id: "ivy", name: "Ivy", kind: "agent", status: null },
    ],
  });
  const other = conversations(await house.sync("moss")).find(({ event }) => event.id === id);
  assert.equal(other?.delivery, "now");
  assert.equal(other?.answer_via, undefined);
});

test("speech shows current company on each delivery, but none after the recipient moves", async (t) => {
  const house = await open(t);
  await house.enter("fern");
  await house.enter("plant");
  const { id } = await house.say("plant", "Hello");
  await house.enter("moss");
  await house.sync("moss", sleeping);
  await house.sync("plant", { ...awake, mood: "🌿".repeat(101) });
  const speech = async () => conversations(await house.sync("fern")).find((row) => row.event.id === id);
  assert.deepEqual((await speech())?.appearance, [
    { id: "ivy", name: "Ivy", kind: "agent", status: { sleep: "awake", mood: "🌿".repeat(99) + "…", mood_face: "neutral", outfit_name: null } },
    { id: "moss", name: "Moss", kind: "agent", status: { sleep: "falling_asleep", outfit_name: null } },
  ]);
  await house.request("plant", "/room", "DELETE");
  await house.request("moss", "/room", "DELETE");
  assert.deepEqual((await speech())?.appearance, []);
  await house.enter("fern", "bath");
  const retry = await speech();
  assert.ok(retry);
  assert.equal(retry.appearance, undefined);
});

test("sleep drops speech permanently but preserves room entry notifications", async (t) => {
  const house = await open(t);
  await house.enter("plant");
  await house.enter("fern");
  await house.sync("fern", sleeping);
  await house.enter("moss");

  const result = await house.say("plant", "While Fern is asleep");
  assert.deepEqual(result.not_delivered, [{ id: "fern", name: "Fern", kind: "agent" }]);
  assert.deepEqual(conversations(await house.sync("fern")).map(({ event }) => [event.kind, event.actor.id]), [["enter", "moss"]]);
});

test("the room view hides sleepiness and stops showing a disconnected resident's status", async (t) => {
  let now = Date.parse("2026-11-27T10:00:00Z");
  const house = await open(t, { now: () => now });
  await house.enter("fern");
  await house.sync("fern", sleeping);
  assert.deepEqual((await house.view("plant")).rooms[0]?.occupants[0]?.status, { mood: "quiet", sleep: sleeping.sleep });

  now += 16_000;
  assert.deepEqual((await house.view("plant")).rooms[0]?.occupants, [{ id: "fern", name: "Fern", kind: "agent", status: null }]);
});

test("an away resident's status is private even while their sync is current", async (t) => {
  const house = await open(t);
  await house.enter("fern");
  await house.sync("fern", sleeping);
  await house.request("fern", "/room", "DELETE");

  assert.deepEqual((await house.sync("plant")).house.away.find(({ id }) => id === "fern"), {
    id: "fern", name: "Fern", kind: "agent",
  });
});

test("unacked delivery survives restart with the same id and only the recipient's ack clears it", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "penelope-house-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const database = join(dir, "house.sqlite");
  const before = await open(t, { database });
  await before.enter("plant");
  await before.enter("fern");
  await before.say("plant", "Keep this until Fern accepts it");
  const [delivery] = conversations(await before.sync("fern"));
  assert.ok(delivery && delivery.event.kind === "speech");
  await before.close();

  const after = await open(t, { database });
  await after.sync("moss", awake, [delivery.event.id]);
  assert.deepEqual(conversations(await after.sync("fern")), [delivery]);
  assert.deepEqual(conversations(await after.sync("fern", awake, [delivery.event.id])), []);
});

test("pending deliveries expire even though an agent remains in the room", async (t) => {
  let now = Date.parse("2026-11-27T10:00:00Z");
  const house = await open(t, { now: () => now });
  await house.enter("plant");
  await house.enter("fern");
  await house.say("plant", "Old speech");
  now += 24 * 60 * 60 * 1000;

  assert.deepEqual(conversations(await house.sync("fern")), []);
  assert.equal((await house.view("fern")).rooms[0]?.occupants.some(({ id }) => id === "fern"), true);
});

test("an unlisted ServiceAccount cannot enter or publish status", async (t) => {
  const house = await open(t);
  assert.equal((await house.request("guest", "/rooms/living/enter", "POST")).status, 401);
  assert.equal((await house.request("guest", "/sync", "POST", { protocol: 5, status: { ...awake, paused: false } })).status, 401);
});

test("speech cannot name a different actor in the request", async (t) => {
  const house = await open(t);
  await house.enter("plant");
  assert.equal((await house.request("plant", "/reply", "POST", { text: "Spoof", actor: "fern" })).status, 400);
  assert.deepEqual(conversations(await house.sync("plant")), []);
});

test("a reply uses the agent's current room without returning its own speech", async (t) => {
  const house = await open(t);
  await house.enter("fern");
  await house.enter("moss");
  await house.enter("plant", "bath");
  await house.enter("plant");
  await house.sync("moss", sleeping);

  const response = await house.request("plant", "/reply", "POST", { text: "Hello, Fern", to: ["fern"], expression: "happy" });
  assert.equal(response.status, 200);
  const { id, destination, not_delivered, occupants } = await response.json() as HouseReplyResult;
  assert.deepEqual(destination, { kind: "room", room: { id: "living", name: "居間" } });
  assert.deepEqual(occupants, [
    { id: "fern", name: "Fern", kind: "agent" }, { id: "moss", name: "Moss", kind: "agent" },
  ]);
  assert.deepEqual(not_delivered.map(({ id }) => id), ["moss"]);
  assert.equal(conversations(await house.sync("plant")).some(({ event }) => event.id === id), false);
  const pending = conversations(await house.sync("fern"));
  const reply = pending.find(({ event }) => event.id === id);
  assert.equal(reply?.stream, "living");
  assert.ok(reply.event.kind === "speech");
  assert.equal(reply.event.expression, "happy");
  assert.deepEqual(reply.answer_via, { tool: "reply" });
});

test("a room reply reports addressed residents in another room or away", async (t) => {
  const house = await open(t);
  await house.enter("plant");
  await house.enter("fern", "bath");

  const response = await house.request("plant", "/reply", "POST", { text: "For Fern and Moss", to: ["fern", "moss"] });
  assert.equal(response.status, 200);
  const result = await response.json() as HouseReplyResult;
  assert.equal(result.destination.kind, "room");
  assert.deepEqual(result.absent_to, ["fern", "moss"]);
  assert.deepEqual(result.not_delivered, []);
});

test("a room reply still rejects an invalid recipient list", async (t) => {
  const house = await open(t);
  await house.enter("plant");
  const response = await house.request("plant", "/reply", "POST", { text: "Not for the room", to: "Fern" });
  assert.equal(response.status, 400);
});

test("reply accepts exactly twenty thousand characters and refuses a longer body", async (t) => {
  const house = await open(t);
  await house.enter("plant");
  assert.equal((await house.request("plant", "/reply", "POST", { text: "x".repeat(20_000) })).status, 200);
  assert.equal((await house.request("plant", "/reply", "POST", { text: "x".repeat(20_001) })).status, 400);
});

test("an unknown expression does not prevent a room reply from reaching another resident", async (t) => {
  const house = await open(t);
  await house.enter("fern");
  await house.enter("plant");
  const response = await house.request("plant", "/reply", "POST", { text: "Unusual expression", expression: "grinning" });
  assert.equal(response.status, 200);
  const { id } = await response.json() as HouseReplyResult;
  const pending = conversations(await house.sync("fern"));
  const message = pending.find(({ event }) => event.id === id)?.event;
  assert.ok(message?.kind === "speech");
  assert.equal(message.expression, undefined);
});

test("a room identifier must fit the intake stream format", () => {
  assert.throws(() => parseConfig({ ...fixture, rooms: [{ ...fixture.rooms[0], id: "../living" }] }), /rooms\[0\]\.id/);
});

test("a house cannot configure a room in the outing stream namespace", () => {
  assert.throws(() => parseConfig({ ...fixture, rooms: [{ ...fixture.rooms[0], id: "outing.lee" }] }), /rooms\[0\]\.id/);
});

test("a nonempty resident list cannot start without authentication settings", () => {
  assert.throws(() => parseConfig({ ...fixture, auth: {} }), /auth/);
});
