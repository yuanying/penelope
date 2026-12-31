import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test, type TestContext } from "node:test";

import type { HouseAgentStatus, HouseConversationSyncResult, HouseEnterResult, HouseReplyResult, HouseView, HouseWidget } from "@penelope/contract";
import type { SenderCheck } from "@penelope/service-account-auth";

import { parseConfig } from "../src/config.ts";
import { House } from "../src/house.ts";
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

async function open(t: TestContext, options: { database?: string; now?: () => number; rooms?: unknown[]; agents?: unknown[] } = {}) {
  const stockDir = mkdtempSync(join(tmpdir(), "penelope-house-stock-"));
  t.after(() => rmSync(stockDir, { recursive: true, force: true }));
  const config = parseConfig({ ...fixture, agents: options.agents ?? fixture.agents, rooms: options.rooms ?? fixture.rooms, database: options.database ?? ":memory:", stock: { dir: stockDir } });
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

test("initial_resident rejects non-boolean settings", () => {
  for (const initial_resident of [null, "false", 0]) {
    assert.throws(() => parseConfig({ ...fixture, agents: [{ ...fixture.agents[0], initial_resident }] }), /initial_resident must be a boolean/);
  }
});

test("an upgrade must record unsynced residents before new agents can start outside", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "penelope-house-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const database = join(dir, "house.sqlite");
  const agents = fixture.agents.slice(0, 2);
  const old = await open(t, { database, agents });
  await old.request("fern", "/residence", "DELETE");
  await old.close();
  {
    using db = new DatabaseSync(database);
    db.exec("DROP TABLE agent_residence_initialized");
  }
  const outside = { ...fixture.agents[2], initial_resident: false };
  await assert.rejects(open(t, { database, agents: [...agents, outside] }), /initial_resident/);
  const upgraded = await open(t, { database, agents });
  await upgraded.close();
  const house = await open(t, { database, agents: [
    { ...agents[0], initial_resident: false }, { ...agents[1], initial_resident: true }, outside,
  ] });
  assert.equal((await house.view("plant")).resident, true);
  assert.equal((await house.view("fern")).resident, false);
  assert.equal((await house.view("moss")).resident, false);
});

test("re-registration keeps residence by service account, not by display ID", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "penelope-house-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const database = join(dir, "house.sqlite");
  const first = await open(t, { database, agents: fixture.agents.slice(0, 2) });
  await first.request("fern", "/residence", "DELETE");
  await first.close();
  const removed = await open(t, { database, agents: [] });
  await removed.close();
  const house = await open(t, { database, agents: [
    { ...fixture.agents[0], id: "new-id", initial_resident: false },
    { ...fixture.agents[1], initial_resident: true },
    { ...fixture.agents[2], id: "ivy", initial_resident: false },
  ] });
  assert.equal((await house.view("plant")).resident, true);
  assert.equal((await house.view("fern")).resident, false);
  assert.equal((await house.view("moss")).resident, false);
});

test("a failed startup rolls back both initial registrations and departures", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "penelope-house-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const database = join(dir, "house.sqlite");
  const empty = await open(t, { database, agents: [] });
  await empty.close();
  const agents = fixture.agents.slice(0, 2).map(agent => ({ ...agent, initial_resident: false }));
  {
    using db = new DatabaseSync(database);
    db.exec(`CREATE TRIGGER fail_departure BEFORE INSERT ON agent_departures
      WHEN NEW.agent_subject = 'system:serviceaccount:example:fern' BEGIN SELECT RAISE(ABORT, 'departure failed'); END`);
    await assert.rejects(open(t, { database, agents }), /departure failed/);
    db.exec("DROP TRIGGER fail_departure");
  }
  const retry = await open(t, { database, agents: [fixture.agents[0], agents[1]] });
  assert.equal((await retry.view("plant")).resident, true);
  assert.equal((await retry.view("fern")).resident, false);
});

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

test("a late description change after a move leaves both rooms alone", async t => {
  const house = await open(t);
  await house.enter("plant");
  await house.enter("plant", "bath");
  const late = await house.request("plant", "/rooms/description", "POST", { room_id: "living", description: "Book club" });
  assert.equal(late.status, 409);
  assert.deepEqual((await house.view("plant")).rooms.map(room => room.description), ["A place to talk", "One at a time"]);
});

test("only an explicit null resets a description and new text must fit one line", async t => {
  const house = await open(t);
  await house.enter("plant");
  const edit = (description: unknown) => house.request("plant", "/rooms/description", "POST", { room_id: "living", description });
  const text = "🌿".repeat(100);
  assert.equal((await edit(text)).status, 204);
  for (const invalid of [undefined, 1, "  ", "a\nb", "a\u0085b", "a\u2028b", "a\u2029b", "\ud800", text + "x"]) {
    assert.equal((await edit(invalid)).status, 400);
  }
  assert.equal((await house.enter("plant")).description, text);
});

test("repeating the current description does not claim authorship", async t => {
  let now = Date.parse("2026-12-26T09:00:00Z");
  const house = await open(t, { now: () => now });
  await house.enter("plant");
  const edit = (agent: string, description: string) => house.request(agent, "/rooms/description", "POST", { room_id: "living", description });
  assert.equal((await edit("plant", "A place to talk")).status, 204);
  assert.ok(!("description_edit" in await house.enter("plant")));
  assert.equal((await edit("plant", " Book club ")).status, 204);
  now += 1000;
  await house.enter("fern");
  assert.equal((await edit("fern", " Book club ")).status, 204);
  const room = await house.enter("fern");
  assert.equal(room.description, " Book club ");
  assert.deepEqual(room.description_edit, { author: { id: "ivy", kind: "agent", name: "Ivy" }, written_at: "2026-12-26T09:00:00.000Z" });
});

test("a room description reaches another agent in sync without a delivery", async t => {
  const house = await open(t);
  await house.enter("plant");
  await house.enter("fern");
  await house.request("plant", "/rooms/description", "POST", { room_id: "living", description: "Book club" });
  const { house: view, deliveries } = await house.sync("fern");
  assert.equal(view.rooms[0]?.description, "Book club");
  assert.deepEqual(deliveries, []);
});

test("an edit survives restart and another occupant can restore the new setting", async t => {
  const dir = mkdtempSync(join(tmpdir(), "penelope-house-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const database = join(dir, "house.sqlite");
  const before = await open(t, { database });
  await before.enter("plant");
  await before.request("plant", "/rooms/description", "POST", { room_id: "living", description: "Book club" });
  await before.close();

  const after = await open(t, { database, rooms: [{ ...fixture.rooms[0], description: "Tea", allowed_residents: ["fern"] }] });
  assert.equal((await after.enter("fern")).description, "Book club");
  assert.equal((await after.request("fern", "/rooms/description", "POST", { room_id: "living", description: null })).status, 204);
  assert.equal((await after.view("plant")).rooms[0]?.description, "Tea");
});

test("reassigning the author's account permanently clears their room description", async t => {
  const dir = mkdtempSync(join(tmpdir(), "penelope-house-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const database = join(dir, "house.sqlite");
  const before = await open(t, { database });
  await before.enter("plant");
  assert.equal((await before.request("plant", "/rooms/description", "POST", { room_id: "living", description: "Book club" })).status, 204);
  await before.close();
  const changed = await open(t, { database, agents: [{ ...fixture.agents[0], id: "oak" }] });
  await changed.close();
  const restored = await open(t, { database });
  assert.equal((await restored.view("plant")).rooms[0]?.description, "A place to talk");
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

for (const action of ["ABORT", "ROLLBACK"]) {
  test(`a failed move preserves the original error and room after SQLite RAISE(${action})`, t => {
    const dir = mkdtempSync(join(tmpdir(), "penelope-house-"));
    t.after(() => rmSync(dir, { recursive: true, force: true }));
    const config = parseConfig({ ...fixture, database: join(dir, "house.sqlite"), stock: { dir } });
    const house = new House(config, 0);
    t.after(() => house.close());
    const agent = config.agents[0]!;
    house.enter(agent, "living", 1);

    using sqlite = new DatabaseSync(config.database);
    sqlite.exec(`CREATE TRIGGER fail_move BEFORE INSERT ON room_members BEGIN SELECT RAISE(${action}, 'move failed'); END`);
    assert.throws(() => house.enter(agent, "bath", 2), { message: "move failed" });
    assert.equal(house.roomOf(agent), "living");
    sqlite.exec("DROP TRIGGER fail_move");
    house.enter(agent, "bath", 3);
    assert.equal(house.roomOf(agent), "bath");
  });
}

const board = "/rooms/living/widgets/board";
const draft = {
  title: "Board", components: [{ id: "root", component: "Text", text: "Notes" }],
  data: { notes: [{ id: "a", state: "open" }] },
};

const map = { id: "root", component: "Image", asset: "map", alt: "Garden plan" };
const tile = "iVBORw0KGgoAAAANSUhEUgAAAAMAAAACCAIAAAASFvFNAAAAEElEQVR4nGP8zwAFTDAGAwATKQED8NgHhAAAAABJRU5ErkJggg==";
const garden = { title: "Garden", components: [map], images: { map: tile } };

test("widget images must match exactly the names of the declared assets", async t => {
  const house = await open(t);
  for (const images of [undefined, { tree: tile }, { ...garden.images, tree: tile }]) {
    const response = await house.request("plant", "/widgets/check", "POST", { ...garden, images });
    assert.ok((await response.json()).problems.length);
  }
});

test("one truncated image header leaves the previous widget and all its images intact", async t => {
  const house = await open(t);
  await house.enter("plant");
  assert.equal((await house.request("plant", board, "PUT", garden)).status, 201);
  const next = { title: "New", rev: 1, components: [
    { id: "root", component: "Row", children: ["a", "b"] },
    { ...map, id: "a" }, { ...map, id: "b", asset: "other" },
  ], images: { map: tile, other: tile.slice(0, 28) } };
  assert.equal((await house.request("plant", board, "PUT", next)).status, 400);
  const current = await (await house.request("plant", board)).json();
  assert.equal(current.title, "Garden");
  assert.deepEqual(current.images, garden.images);
  assert.equal(current.rev, 1);
});

test("adding or removing widget images requires a revision even without data", async t => {
  const house = await open(t);
  await house.enter("plant");
  const plain = { title: draft.title, components: draft.components };
  await house.request("plant", board, "PUT", plain);
  assert.equal((await house.request("plant", board, "PUT", garden)).status, 400);
  assert.equal((await house.request("plant", board, "PUT", { ...garden, rev: 1 })).status, 200);
  assert.equal((await house.request("plant", board, "PUT", plain)).status, 400);
});

test("widget check reports too many actions without requiring a room", async t => {
  const house = await open(t);
  const actions = Object.fromEntries(Array.from({ length: 17 }, (_, i) => [String(i), { kind: "notify" }]));
  const response = await house.request("plant", "/widgets/check", "POST", { ...draft, actions });
  assert.equal(response.status, 200);
  const { problems } = await response.json() as { problems: { path: string }[] };
  assert.equal(problems[0]?.path, "/actions");
});

test("only a full read clears a visitor's widget change in the house view", async t => {
  const house = await open(t);
  await house.enter("plant");
  await house.request("plant", board, "PUT", garden);
  const entered = await house.enter("fern");
  assert.equal("images" in entered.widgets[0]!, false);
  assert.equal(entered.widgets[0]?.changed, true);
  const { rooms } = (await house.sync("fern")).house;
  assert.deepEqual(rooms[0]?.widgets, entered.widgets);
  assert.equal(rooms[1]?.widgets, undefined);
  assert.deepEqual((await (await house.request("fern", board)).json()).images, garden.images);
  assert.equal((await house.view("fern")).rooms[0]?.widgets?.[0]?.changed, false);
});

test("a visitor outside the room cannot distinguish a missing widget from another agent's", async t => {
  const house = await open(t);
  await house.enter("plant");
  assert.equal((await house.request("plant", board, "PUT", garden)).status, 201);
  for (const path of [board, board + "-missing"]) assert.equal((await house.request("fern", path)).status, 404);
  assert.deepEqual(await (await house.request("fern", "/rooms/living/widgets")).json(), { widgets: [] });
});

test("deleting from outside the room reveals no other author's widget", async t => {
  const house = await open(t);
  await house.enter("plant");
  await house.request("plant", board, "PUT", draft);
  for (const path of [board, board + "-missing"]) assert.equal((await house.request("fern", path, "DELETE")).status, 204);
  assert.equal((await house.request("plant", board)).status, 200);
});

test("only widget check and put have room for images on a full-sized widget", async t => {
  const house = await open(t);
  await house.enter("plant");
  await house.request("plant", board, "PUT", draft);
  const full = { ...draft, data: { text: "" } };
  full.data.text = "a".repeat(32768 - Buffer.byteLength(JSON.stringify(full)));
  assert.equal((await house.request("plant", board, "PUT", { ...full, rev: 1 })).status, 200);
  const images = { map: "a".repeat(40_000) };
  assert.equal((await house.request("plant", "/widgets/check", "POST", { ...garden, images })).status, 200);
  assert.equal((await house.request("plant", board + "/data", "POST", images)).status, 413);
  const oversized = { map: "a".repeat(1536 * 1024) };
  assert.equal((await house.request("plant", "/widgets/check", "POST", oversized)).status, 413);
  assert.equal((await house.request("plant", board, "PUT", oversized)).status, 413);
});

test("a widget author loses write access when permission to enter is withdrawn", async t => {
  const dir = mkdtempSync(join(tmpdir(), "house-widgets-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const database = join(dir, "house.sqlite");
  const before = await open(t, { database });
  await before.enter("plant");
  await before.request("plant", board, "PUT", draft);
  await before.close();
  const after = await open(t, { database, rooms: [{ ...fixture.rooms[0], allowed_residents: [] }] });
  assert.equal((await after.request("plant", board, "PUT", { ...draft, rev: 1 })).status, 403);
  assert.equal((await after.request("plant", board + "/data", "POST", { rev: 1, ops: [] })).status, 403);
});

test("another resident cannot patch author-only widget data", async t => {
  const house = await open(t);
  await house.enter("plant");
  await house.enter("fern");
  await house.request("plant", board, "PUT", draft);
  const ops = [{ op: "set", path: "/notes", value: [] }];
  assert.equal((await house.request("fern", board + "/data", "POST", { rev: 1, ops })).status, 403);
});

test("a shared widget patch selects by id even after appending and removing rows", async t => {
  const house = await open(t);
  await house.enter("plant");
  await house.enter("fern");
  await house.request("plant", board, "PUT", { ...draft, edit: "room" });
  await house.enter("plant", "bath");
  const ops = [
    { op: "append", path: "/notes", value: { id: "b" } },
    { op: "remove", path: "/notes/[a]" },
    { op: "set", path: "/notes/[b]/a~1b~0", value: "done" },
  ];
  assert.deepEqual(await (await house.request("fern", board + "/data", "POST", { rev: 1, ops })).json(), { rev: 2 });
  const { data, updated_by } = await (await house.request("plant", board)).json() as HouseWidget;
  assert.deepEqual(data, { notes: [{ id: "b", "a/b~": "done" }] });
  assert.equal(updated_by?.id, "fern");
});

test("an ambiguous widget selector rolls back the preceding append", async t => {
  const house = await open(t);
  await house.enter("plant");
  await house.request("plant", board, "PUT", draft);
  const ops = [{ op: "append", path: "/notes", value: { id: "a" } }, { op: "remove", path: "/notes/[a]" }];
  assert.equal((await house.request("plant", board + "/data", "POST", { rev: 1, ops })).status, 400);
  const current = await (await house.request("plant", board)).json() as HouseWidget;
  assert.equal(current.rev, 1);
  assert.deepEqual(current.data, draft.data);
});

test("a stale widget writer receives the current revision and cannot replace data", async t => {
  const house = await open(t);
  await house.enter("plant");
  await house.request("plant", board, "PUT", draft);
  assert.equal((await house.request("plant", board, "PUT", { title: "New", components: draft.components })).status, 200);
  const stale = await house.request("plant", board, "PUT", { ...draft, data: {}, rev: 1 });
  assert.equal(stale.status, 409);
  assert.deepEqual(await stale.json(), { error: "widget-changed", rev: 2 });
  assert.deepEqual((await (await house.request("plant", board)).json() as HouseWidget).data, draft.data);
});

test("a widget update that exceeds 32 KiB with the retained data leaves the old revision intact", async t => {
  const house = await open(t);
  await house.enter("plant");
  await house.request("plant", board, "PUT", { ...draft, data: { notes: "x".repeat(20000) } });
  const invalid = await house.request("plant", board, "PUT", {
    title: "New", components: [{ id: "root", component: "Text", text: "x".repeat(16000) }],
  });
  assert.equal(invalid.status, 400);
  assert.equal((await (await house.request("plant", board)).json() as HouseWidget).rev, 1);
});

test("an expired widget immediately releases its place in a full room", async t => {
  let now = Date.parse("2026-12-01T12:00:00Z");
  const house = await open(t, { now: () => now });
  await house.enter("plant");
  await house.request("plant", board, "PUT", { ...draft, expires_at: new Date(now + 1).toISOString() });
  for (let i = 1; i < 8; i++) await house.request("plant", board + i, "PUT", draft);
  const full = await house.request("plant", board + 8, "PUT", draft);
  assert.deepEqual(await full.json(), { error: "room-widgets-full" });
  now++;
  assert.equal((await house.request("plant", board + 8, "PUT", draft)).status, 201);
  assert.equal((await house.request("plant", board)).status, 404);
});

test("entering returns occupants and widgets but does not deliver earlier speech", async (t) => {
  const house = await open(t);
  await house.enter("plant");
  await house.say("plant", "Before Fern arrived");

  assert.deepEqual(await house.enter("fern"), { description: "A place to talk", widgets: [], occupants: [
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
