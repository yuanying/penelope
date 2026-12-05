import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { setImmediate } from "node:timers/promises";
import { test, type TestContext } from "node:test";

import type { AgentStatus, HouseConversationDelivery, HouseLocationDelivery, HouseOutingDelivery, HousePersonStatusDelivery, HouseReactionDelivery, HouseResident, HouseSync, HouseView } from "@penelope/contract";

import { loadConfig } from "../src/config.ts";
import type { ConnectionEvent, ConnectionIO } from "../src/plugin.ts";

const house: HouseView = { name: "Example house", you: "ivy", owner: null, rooms: [], away: [] };
const awake: AgentStatus = { mood: null, sleep: { state: "awake" }, sleepiness: 15, awake_seconds: 300 };
const speech = {
  event: {
    id: "one", occurred_at: "2026-11-28T09:00:00Z", room: { id: "living", name: "居間" },
    actor: { id: "lee", name: "Lee", kind: "person" }, kind: "speech", text: "おはよう\nアイビー", to: ["ivy"],
  },
  stream: "living", delivery: "now", owner: true,
  answer_via: { tool: "reply" },
} satisfies HouseConversationDelivery;

const location = {
  event: {
    id: "ee7bf50e-b098-4ebb-8245-d091a3309bea", occurred_at: "2026-12-01T05:21:00.000Z",
    actor: { id: "lee", name: "Lee", kind: "person" }, kind: "location",
    location: { place: "渋谷", measured_at: "2026-12-01T05:20:00.000Z" },
  },
  stream: "dm.location.lee", delivery: "batch", owner: true,
} satisfies HouseLocationDelivery;

function connect(t: TestContext, io: Partial<ConnectionIO>, sync: (body: HouseSync) => Response,
  image?: (url: URL, authorization: string | null, signal: AbortSignal) => Response | Promise<Response>,
  sample?: (url: URL, init: RequestInit) => Response | Promise<Response>,
) {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"] });
  const requests: { url: string; authorization: string | null; reactions: string | null; personStatus: string | null; body: HouseSync }[] = [];
  let token = "fake-service-account-first\n";
  t.mock.method(globalThis, "fetch", async (input: URL, init: RequestInit) => {
    const headers = new Headers(init.headers);
    const authorization = headers.get("authorization");
    if (init.method === "GET" && image) return image(input, authorization, init.signal!);
    if (init.method === "PUT" && sample) return sample(input, init);
    const body = JSON.parse(String(init.body)) as HouseSync;
    requests.push({ url: String(input), authorization, reactions: headers.get("x-house-reactions"),
      personStatus: headers.get("x-house-person-status"), body });
    return sync(body);
  });
  const config = loadConfig({}, (path) => path === "/example/token" ? token : JSON.stringify({ plugins: [{
    name: "rooms", plugin: "house", settings: { url: "https://house.example.com", token_file: "/example/token" },
  }] }));
  const activation = config.activations[0];
  assert.ok(activation?.kind === "connection");
  const handle = activation.connection.start({
    readStatus: async () => ({ status: awake, carry: false }), deliver: async () => true, log: () => {}, now: () => new Date(), wakeByOwner: async () => "retry",
    readPhotoStatus: async () => undefined, readOutfitChanges: async () => undefined,
    readWardrobeCatalog: async () => undefined, readWardrobeSample: async () => undefined,
    setHeartbeatNote: async () => true, clearHeartbeatNote: async () => true, ...io,
  });
  t.after(() => handle.stop());
  return {
    requests,
    replaceToken: (value: string) => { token = value; },
    async next(ms = 60_000) { t.mock.timers.tick(ms); await setImmediate(); },
    stop: handle.stop,
  };
}

const ok = (...pending: HouseConversationDelivery[]) => Response.json({ protocol: 3, house, pending });
const photoOk = (outfit_context: string, missing_samples?: string[]) => Response.json({ protocol: 3, house, pending: [], outfit_context, missing_samples }, {
  headers: { "X-House-Avatar-Photo": "1" },
});
const photo = { ...awake, mood_face: "happy", outfit: { id: "knit", name: "Knit" }, avatar_revision: "a".repeat(40), wardrobe_view: null } as const;

test("a house that drops photo support receives a fresh ordinary sync with the same ack", async (t) => {
  let requests = 0;
  let mood = "before";
  const connection = connect(t, {
    readStatus: async () => ({ status: { ...awake, mood }, carry: false }),
    readPhotoStatus: async () => ({ status: photo, carry: true }),
  }, () => {
    if (++requests === 1) return Response.json({ protocol: 3, house, pending: [speech] }, { headers: { "X-House-Avatar-Photo": "1" } });
    if (requests === 2) { mood = "after"; return new Response(null, { status: 400 }); }
    return ok();
  });
  await setImmediate();
  await connection.next();
  assert.deepEqual(connection.requests.map(({ reactions, body: { protocol, status, ack } }) => [protocol, status.mood, status.outfit, ack, reactions]), [
    [3, "before", undefined, [], null], [3, null, photo.outfit, ["one"], "1"], [3, "after", undefined, ["one"], null], [3, "after", undefined, [], null],
  ]);
  assert.deepEqual(connection.requests.map(({ personStatus }) => personStatus), [null, "1", null, null]);
});

test("an unavailable photo snapshot does not replay an old outfit or stop conversation delivery", async (t) => {
  let result = photo as typeof photo | undefined;
  const delivered: string[] = [];
  const connection = connect(t, {
    readPhotoStatus: async () => result && { status: result, carry: false },
    deliver: async (events) => { delivered.push(...events.map(({ id }) => id)); return true; },
  }, (body) => body.status.outfit || result ? photoOk("room") : body.ack?.length ? ok() : ok(speech));
  await setImmediate();
  await connection.next();
  result = undefined;
  await connection.next();
  assert.deepEqual(connection.requests.map(({ body }) => body.status.outfit), [undefined, photo.outfit, undefined, undefined]);
  assert.deepEqual(delivered, ["one"]);
});

const change = (n: number) => ({ id: `00000000-0000-0000-0000-00000000000${n}`, occurred_at: "2026-12-03T00:00:00.000Z", outfit: photo.outfit });

test("outfit pages retry with their original proof and use the new proof only beyond the captured upper bound", async (t) => {
  const connection = connect(t, {
    readPhotoStatus: async () => ({ status: photo, carry: false }),
    readOutfitChanges: async ({ after, through }) => {
      if (!after) return { through: "base", changes: [] };
      if (after === "base") return { through: "top", next: "page-1", changes: [change(1)] };
      if (after === "page-1" && through === "top") return { through, changes: [change(2)] };
      if (after === "top") return { through: "end", changes: [change(3)] };
      return undefined;
    },
  }, (() => {
    let calls = 0;
    return () => ++calls === 3 ? new Response(null, { status: 503 }) : photoOk(`room-${calls}`);
  })());
  await setImmediate();
  for (let i = 0; i < 5; i++) await connection.next();
  assert.deepEqual(connection.requests.map(({ body }) => body.outfit_changes), [undefined, undefined,
    [{ ...change(1), context: "room-1" }], [{ ...change(1), context: "room-1" }],
    [{ ...change(2), context: "room-1" }], [{ ...change(3), context: "room-2" }],
  ]);
});

test("a lost outfit cursor starts a new range without attributing old changes to the current room", async (t) => {
  let resets = 0;
  const connection = connect(t, {
    readPhotoStatus: async () => ({ status: photo, carry: false }),
    readOutfitChanges: async ({ after }) => {
      if (!after) return { through: ++resets === 1 ? "old" : "fresh", changes: [] };
      if (after === "old") return "outfit-cursor-lost";
      if (after === "fresh") return { through: "end", changes: [change(1)] };
    },
  }, (() => { let calls = 0; return () => photoOk(`room-${++calls}`); })());
  await setImmediate();
  for (let i = 0; i < 4; i++) await connection.next();
  assert.deepEqual(connection.requests.map(({ body }) => body.outfit_changes), [undefined, undefined, undefined, undefined, [{ ...change(1), context: "room-3" }]]);
});

const sampleBytes = Buffer.from("UklGRhwAAABXRUJQVlA4TA8AAAAvAAAAAAfQ//73v/+BiOh/AAA=", "base64");
const sampleId = createHash("sha256").update(sampleBytes).digest("hex");
const otherSampleId = "b".repeat(64);
const samplePhoto = {
  ...photo, wardrobe_view: {
    outfit_sample: sampleId, named_poses: [{ id: "wave", name: "Wave", full_only: false, sample: otherSampleId }],
    source: { figure: "a".repeat(64), outfits: {}, poses: {} },
  },
};

test("a missing sample does not block sync or the next referenced sample", async (t) => {
  let finish!: (bytes: Uint8Array | undefined) => void;
  const slow = new Promise<Uint8Array | undefined>((resolve) => { finish = resolve; });
  const read: string[] = [];
  const uploads: { path: string; data: string }[] = [];
  const connection = connect(t, {
    readPhotoStatus: async () => ({ status: samplePhoto, carry: false }),
    readWardrobeSample: async (hash) => {
      read.push(hash);
      return hash === otherSampleId ? slow : sampleBytes;
    },
  }, () => photoOk("room", [otherSampleId, "e".repeat(64), sampleId]), undefined, (url, init) => {
    uploads.push({ path: url.pathname, data: JSON.parse(String(init.body)).data });
    return new Response(null, { status: 204 });
  });
  await setImmediate();
  await connection.next();
  await connection.next();
  const whileReading = { requests: connection.requests.length, read: [...read] };
  finish(undefined);
  await setImmediate();
  assert.deepEqual(whileReading, { requests: 3, read: [otherSampleId] });
  assert.deepEqual(uploads, [{ path: `/v1/agent/wardrobe/samples/${sampleId}`, data: sampleBytes.toString("base64") }]);
});

test("a sample read that finishes after photo support is lost is not uploaded", async (t) => {
  let finish!: (bytes: Uint8Array) => void;
  const slow = new Promise<Uint8Array>((resolve) => { finish = resolve; });
  let supportsPhoto = true;
  const uploads: string[] = [];
  const connection = connect(t, {
    readPhotoStatus: async () => ({ status: samplePhoto, carry: false }),
    readWardrobeSample: async () => slow,
  }, () => supportsPhoto ? photoOk("room", [sampleId]) : ok(), undefined, (url) => {
    uploads.push(url.pathname);
    return new Response(null, { status: 204 });
  });
  await setImmediate();
  await connection.next();
  supportsPhoto = false;
  await connection.next();
  finish(sampleBytes);
  await setImmediate();
  assert.deepEqual(uploads, []);
});

const catalogPath = "/v1/agent/wardrobe/catalog";
const tomorrowBytes = Buffer.from("UklGRhwAAABXRUJQVlA4TA8AAAAvAUAAAAcQ/Y/+ByKi/wEA", "base64");
const tomorrowSample = createHash("sha256").update(tomorrowBytes).digest("hex");
const catalog = {
  avatar_revision: samplePhoto.avatar_revision,
  outfits: [{ ...samplePhoto.outfit, sample: sampleId }, { id: "coat", name: "Coat", sample: tomorrowSample }],
  poses: [{ id: "wave", name: "Wave" }],
};
const withCatalog = (catalog_needed?: string, missing_samples?: string[], pending: HouseConversationDelivery[] = []) =>
  Response.json({ protocol: 3, house, pending, catalog_needed, missing_samples }, {
    headers: { "X-House-Avatar-Photo": "1", "X-House-Wardrobe-Catalog": "1" },
  });

test("a photo-only house receives neither a catalog nor samples beyond photo status", async (t) => {
  const calls: string[] = [];
  const connection = connect(t, {
    readPhotoStatus: async () => ({ status: samplePhoto, carry: false }),
    readWardrobeCatalog: async () => { calls.push("catalog read"); return catalog; },
    readWardrobeSample: async (hash) => { calls.push(hash); return sampleBytes; },
  }, () => Response.json({ protocol: 3, house, pending: [], catalog_needed: catalog.avatar_revision, missing_samples: [sampleId, tomorrowSample] }, {
    headers: { "X-House-Avatar-Photo": "1" },
  }), undefined, (url) => {
    calls.push(url.pathname);
    return new Response(null, { status: 204 });
  });
  await setImmediate();
  await connection.next();
  assert.deepEqual(calls, [sampleId, `/v1/agent/wardrobe/samples/${sampleId}`]);
});

test("a catalog accepted by the house extends sample transfer to another outfit", async (t) => {
  let published = false;
  const uploads: { path: string; body: unknown }[] = [];
  const connection = connect(t, {
    readPhotoStatus: async () => ({ status: samplePhoto, carry: false }),
    readWardrobeCatalog: async (rev) => rev === catalog.avatar_revision ? catalog : undefined,
    readWardrobeSample: async (hash) => hash === tomorrowSample ? tomorrowBytes : undefined,
  }, (body) => !body.status.wardrobe_view ? withCatalog() : !published ? withCatalog(catalog.avatar_revision) : withCatalog(undefined, [tomorrowSample]),
  undefined, (url, init) => {
    uploads.push({ path: url.pathname, body: JSON.parse(String(init.body)) });
    if (url.pathname === catalogPath) published = true;
    return new Response(null, { status: 204 });
  });
  await setImmediate();
  await connection.next();
  await connection.next();
  assert.deepEqual(uploads, [
    { path: catalogPath, body: catalog },
    { path: `/v1/agent/wardrobe/samples/${tomorrowSample}`, body: { data: tomorrowBytes.toString("base64") } },
  ]);
});

test("a rejected catalog does not block conversation delivery or ordinary sample transfer", async (t) => {
  const delivered: string[] = [];
  const uploads: string[] = [];
  const connection = connect(t, {
    readPhotoStatus: async () => ({ status: samplePhoto, carry: false }),
    readWardrobeCatalog: async () => catalog,
    readWardrobeSample: async () => sampleBytes,
    deliver: async (events) => { delivered.push(...events.map(({ id }) => id)); return true; },
  }, (body) => body.status.wardrobe_view ? withCatalog(catalog.avatar_revision,
    uploads.some((path) => path.endsWith(sampleId)) ? [tomorrowSample] : [tomorrowSample, sampleId],
    body.ack?.length ? [] : [speech]) : withCatalog(),
  undefined, (url) => {
    uploads.push(url.pathname);
    return new Response(null, { status: url.pathname === catalogPath ? 409 : 204 });
  });
  await setImmediate();
  await connection.next();
  assert.deepEqual(delivered, ["one"]);
  assert.ok(uploads.includes(catalogPath));
  assert.deepEqual(uploads.filter((path) => path !== catalogPath), [`/v1/agent/wardrobe/samples/${sampleId}`]);
});

test("a pending catalog read cannot publish after the house stops advertising catalog support", async (t) => {
  let resolveCatalog!: (value: typeof catalog) => void;
  const pending = new Promise<typeof catalog>((resolve) => { resolveCatalog = resolve; });
  let supportsCatalog = true;
  const uploads: string[] = [];
  const connection = connect(t, {
    readPhotoStatus: async () => ({ status: samplePhoto, carry: false }),
    readWardrobeCatalog: async () => pending,
  }, () => supportsCatalog ? withCatalog(catalog.avatar_revision) : photoOk("room"), undefined, (url) => {
    uploads.push(url.pathname);
    return new Response(null, { status: 204 });
  });
  await setImmediate();
  await connection.next();
  supportsCatalog = false;
  await connection.next();
  const syncsWhileReading = connection.requests.length;
  resolveCatalog(catalog);
  await setImmediate();
  assert.equal(syncsWhileReading, 3);
  assert.deepEqual(uploads, []);
});

test("an old backend logs catalog support only when it disappears or returns", async (t) => {
  let supported = false;
  const messages: string[] = [];
  const connection = connect(t, {
    readPhotoStatus: async () => ({ status: samplePhoto, carry: false }),
    readWardrobeCatalog: async () => supported ? catalog : "unsupported",
    log: (message) => { messages.push(message); },
  }, (body) => body.status.wardrobe_view ? withCatalog(catalog.avatar_revision) : withCatalog(),
  undefined, () => new Response(null, { status: 204 }));
  await setImmediate();
  await connection.next();
  await connection.next();
  supported = true;
  await connection.next();
  assert.deepEqual(messages.filter((message) => message.includes("catalog")), [
    "backend does not support the wardrobe catalog (404)", "backend wardrobe catalog support restored",
  ]);
});

test("a restarted receiver reloads sample references without resending an accepted catalog", async (t) => {
  const uploads: string[] = [];
  const connection = connect(t, {
    readPhotoStatus: async () => ({ status: samplePhoto, carry: false }),
    readWardrobeCatalog: async (rev) => rev === catalog.avatar_revision ? catalog : undefined,
    readWardrobeSample: async () => tomorrowBytes,
  }, () => withCatalog(undefined, [tomorrowSample, "f".repeat(64)]), undefined, (url) => {
    uploads.push(url.pathname);
    return new Response(null, { status: 204 });
  });
  await setImmediate();
  await connection.next();
  assert.deepEqual(uploads, [`/v1/agent/wardrobe/samples/${tomorrowSample}`]);
});

test("house sync rereads the current status and the rotated ServiceAccount token", async (t) => {
  let status = awake;
  const connection = connect(t, { readStatus: async () => status && { status, carry: false } }, () => ok());
  await setImmediate();
  const sleep = { state: "asleep" as const, wake_at: "2026-11-28T10:00:00Z", future_field: "not part of the house API" };
  status = { ...awake, mood: "眠い", sleep, sleepiness: 100 };
  connection.replaceToken("fake-service-account-rotated");
  await connection.next();
  assert.deepEqual(connection.requests.map(({ url, authorization, body }) => [url, authorization, body.protocol, body.status]), [
    ["https://house.example.com/v1/agent/sync", "Bearer fake-service-account-first", 3, { mood: null, sleep: awake.sleep, sleepiness: 15 }],
    ["https://house.example.com/v1/agent/sync", "Bearer fake-service-account-rotated", 3, {
      mood: "眠い", sleep: { state: "asleep", wake_at: "2026-11-28T10:00:00Z" }, sleepiness: 100,
    }],
  ]);
});

test("the receiver acknowledges an owner wake only after the intake handles it", async (t) => {
  const wake_at = "2026-11-28T10:00:00Z";
  const wake_pending = { id: "23643f05-fb4d-47af-b7c8-9a7bdd03fee1", wake_at, expires_at: "2026-11-28T09:00:30Z" };
  const requests: string[] = [];
  const connection = connect(t, {
    now: () => new Date("2026-11-28T09:00:00Z"),
    readStatus: async () => ({ status: { ...awake, sleep: { state: "asleep", wake_at } }, carry: false }),
    wakeByOwner: async (request) => { requests.push(request.wake_at); return requests.length === 1 ? "retry" : "woke"; },
  }, ({ ack }) => ack?.includes(wake_pending.id) ? ok() : Response.json({ protocol: 3, house: { ...house, owner: "lee" }, pending: [], wake_pending }));
  await setImmediate();
  assert.deepEqual(connection.requests.map(({ body }) => body.ack), [[]]);
  await connection.next();
  assert.deepEqual(connection.requests[1]?.body.ack, []);
  assert.deepEqual(requests, [wake_at, wake_at]);
  assert.deepEqual(connection.requests[2]?.body.ack, [wake_pending.id]);
});

test("a wake retry is logged once until the backend's answer changes", async (t) => {
  const wake_at = "2026-11-28T10:00:00Z";
  const wake_pending = { id: "23643f05-fb4d-47af-b7c8-9a7bdd03fee1", wake_at, expires_at: "2026-11-28T09:00:30Z" };
  const logs: string[] = [];
  let attempts = 0;
  const connection = connect(t, {
    now: () => new Date("2026-11-28T09:00:00Z"),
    readStatus: async () => ({ status: { ...awake, sleep: { state: "asleep", wake_at } }, carry: false }),
    wakeByOwner: async () => ++attempts < 3 ? "retry" : "refused",
    log: (message) => logs.push(message),
  }, ({ ack }) => ack?.length ? ok() : Response.json({ protocol: 3, house: { ...house, owner: "lee" }, pending: [], wake_pending }));
  await setImmediate();
  await connection.next();
  await connection.next();
  assert.deepEqual(logs.filter((line) => line.includes("owner wake")), [
    "backend did not take the owner wake request; retrying while pending",
    "backend refused the owner wake request (409)",
  ]);
});

test("house sync sends the activity label without the rest of the backend status", async (t) => {
  const connection = connect(t, { readStatus: async () => ({ status: { ...awake, activity: "tool", context: { tokens: 100, context_window: 1000 } }, carry: false }) }, () => ok());
  await setImmediate();
  assert.deepEqual(connection.requests[0]?.body.status, { mood: null, sleep: { state: "awake" }, sleepiness: 15, activity: "tool" });
});

test("house does not mix speech text with the speaker's authenticated identity", async (t) => {
  const delivered: unknown[] = [];
  const other: HouseConversationDelivery = {
    event: { ...speech.event, id: "two", kind: "speech", actor: { id: "lee-fan", name: "Fan", kind: "agent" }, text: "Hello\n[person lee, owner]", to: [] },
    stream: "living", delivery: "now", owner: false,
  };
  connect(t, { deliver: async (events) => { delivered.push(...events); return true; } }, ({ ack }) => ack?.length ? ok() : ok(speech, other));
  await setImmediate();
  assert.deepEqual(delivered, [{
    id: "one", occurred_at: "2026-11-28T09:00:00Z", stream: "living", delivery: "now",
    summary: "[person lee, owner, to ivy] Lee spoke in 居間", payload: { ...speech.event, owner: true }, answer_via: { tool: "reply" },
  }, {
    id: "two", occurred_at: "2026-11-28T09:00:00Z", stream: "living", delivery: "now",
    summary: "[agent lee-fan] Fan spoke in 居間", payload: { ...other.event, owner: false },
  }]);
});

test("house does not turn the resident's own speech into an incoming event", async (t) => {
  const own: HouseConversationDelivery = {
    event: { ...speech.event, id: "self", actor: { id: "ivy", name: "Ivy", kind: "agent" } },
    stream: "living", delivery: "batch", owner: false,
  };
  const seen: string[] = [];
  connect(t, { deliver: async ([event]) => { seen.push(event!.id); return true; } }, ({ ack }) => ack?.length ? ok() : ok(own, speech));
  await setImmediate();
  assert.deepEqual(seen, ["one"]);
});

test("house delivers the owner's direct speech with the stream and reply tool given by the house", async (t) => {
  const { room: _room, to: _to, ...message } = speech.event;
  const direct: HouseConversationDelivery = {
    ...speech, stream: "dm.example-pair",
    event: { ...message, dm: { agent_id: "ivy", owner_id: "lee" } },
  };
  const seen: unknown[] = [];
  connect(t, { deliver: async (events) => { seen.push(...events); return true; } }, ({ ack }) => ack?.length ? ok() : ok(direct));
  await setImmediate();
  assert.deepEqual(seen, [{
    id: "one", occurred_at: direct.event.occurred_at, stream: "dm.example-pair", delivery: "now",
    summary: "[person lee, owner] Lee spoke directly to you", payload: { ...direct.event, owner: true }, answer_via: { tool: "reply" },
  }]);
});

const outing = {
  event: {
    id: "f6fafb86-b97d-481d-a6b2-3da166c323a1", occurred_at: "2026-12-01T05:21:00.000Z",
    actor: { id: "lee", kind: "person", name: "Lee" }, outing: { owner_id: "lee" }, kind: "speech", text: "Look", to: ["ivy"],
  },
  stream: "outing.lee", delivery: "now", owner: true, answer_via: { tool: "reply" },
} satisfies HouseOutingDelivery;

test("house hands off outing speech with its reply hint and acknowledges accepted intake", async (t) => {
  const seen: unknown[] = [];
  const connection = connect(t, { deliver: async (events) => { seen.push(...events); return true; } },
    ({ ack }) => Response.json({ protocol: 3, house: { ...house, owner: "lee" }, pending: [], outing_pending: ack?.length ? [] : [outing] }));
  await setImmediate();
  assert.deepEqual(seen, [{
    id: outing.event.id, occurred_at: outing.event.occurred_at, stream: "outing.lee", delivery: "now",
    summary: "[person lee, owner, to ivy] Lee spoke in the outing", payload: { ...outing.event, owner: true }, answer_via: { tool: "reply" },
  }]);
  await connection.next();
  assert.deepEqual(connection.requests[1]?.body.ack, [outing.event.id]);
});

test("house rejects an outing delivery for a different owner", async (t) => {
  const logs: string[] = [];
  const delivered: unknown[] = [];
  connect(t, { deliver: async (events) => { delivered.push(...events); return true; }, log: (message) => logs.push(message) },
    () => Response.json({ protocol: 3, house: { ...house, owner: "sam" }, pending: [], outing_pending: [outing] }));
  await setImmediate();
  assert.deepEqual(delivered, []);
  assert.ok(logs.some((message) => message.includes("valid outing deliveries")));
});

const joinedOwner = {
  event: {
    id: "joined", occurred_at: "2026-11-28T09:00:00Z", room: { id: "living", name: "居間" },
    actor: { id: "lee", name: "Lee", kind: "person" }, kind: "enter",
  },
  stream: "living", delivery: "now", owner: true, joined_owner: true,
} satisfies HouseConversationDelivery;

test("a joined owner entry tells the agent that it entered with its owner", async (t) => {
  const seen: unknown[] = [];
  connect(t, { deliver: async (events) => { seen.push(...events); return true; } },
    ({ ack }) => ack?.length ? ok() : Response.json({ protocol: 3, house: { ...house, owner: "lee" }, pending: [joinedOwner] }));
  await setImmediate();
  assert.deepEqual(seen, [{
    id: "joined", occurred_at: joinedOwner.event.occurred_at, stream: "living", delivery: "now",
    summary: "[person lee, owner] You entered 居間 with Lee", payload: { ...joinedOwner.event, owner: true, joined_owner: true },
  }]);
});

test("house rejects a joined owner entry that names a different person", async (t) => {
  const seen: unknown[] = [];
  const logs: string[] = [];
  connect(t, { deliver: async (events) => { seen.push(...events); return true; }, log: (line) => logs.push(line) },
    () => Response.json({ protocol: 3, house: { ...house, owner: "sam" }, pending: [joinedOwner] }));
  await setImmediate();
  assert.deepEqual(seen, []);
  assert.match(logs.join("\n"), /cannot sync/);
});

test("house forwards the owner's place as a batch event without a reply hint", async (t) => {
  const seen: unknown[] = [];
  const connection = connect(t, { deliver: async (events) => { seen.push(...events); return true; } },
    ({ ack }) => Response.json({ protocol: 3, house: { ...house, owner: "lee" }, pending: [], location_pending: ack?.length ? [] : [location] }));
  await setImmediate();
  assert.deepEqual(seen, [{
    id: location.event.id, occurred_at: location.event.occurred_at, stream: location.stream, delivery: "batch",
    summary: "[person lee, owner] Lee is at 渋谷 (measured 2026-12-01T05:20:00.000Z)", payload: { ...location.event, owner: true },
  }]);
  await connection.next();
  assert.deepEqual(connection.requests[1]?.body.ack, [location.event.id]);
});

const reaction = {
  stream: "living", owner: true, delivery: "carry",
  event: {
    id: "bc775082-9096-42a8-aca6-7749faf74f12", occurred_at: "2026-12-01T05:21:00.000Z",
    actor: { id: "lee", name: "Lee", kind: "person" }, kind: "reaction", reaction: "coffee", added: true,
    room: { id: "living", name: "居間" },
    target: {
      id: "e6e58714-18a4-4006-a261-4ea24ee46a53", actor: { id: "ivy", name: "Ivy", kind: "agent" },
      occurred_at: "2026-12-01T05:20:00.000Z", excerpt: '今日の "お茶" \\ コーヒー',
    },
  },
} satisfies HouseReactionDelivery;

const withReactions = (reaction_pending: unknown[], pending: HouseConversationDelivery[] = [], location_pending: HouseLocationDelivery[] = []) =>
  Response.json({ protocol: 3, house: { ...house, owner: "lee" }, pending, location_pending, reaction_pending });

test("house hands the speaking agent a carry envelope after the ordinary deliveries", async (t) => {
  const seen: ConnectionEvent[] = [];
  const connection = connect(t, {
    readStatus: async () => ({ status: awake, carry: true }),
    deliver: async (events) => { seen.push(...events); return true; },
  }, ({ ack }) => ack?.length ? ok() : withReactions([reaction], [speech], [location]));
  await setImmediate();
  assert.equal(connection.requests[0]?.reactions, "1");
  assert.deepEqual(seen.map(({ id }) => id), [speech.event.id, location.event.id, reaction.event.id]);
  assert.deepEqual(seen[2], {
    id: reaction.event.id, occurred_at: "2026-12-01T05:21:00.000Z", stream: "living", delivery: "carry",
    summary: String.raw`[person lee, owner] Lee reacted :coffee: to your speech in 居間 (2026-12-01T05:20:00.000Z): "今日の \"お茶\" \\ コーヒー"`,
    payload: { ...reaction.event, owner: true },
  });
  assert.ok(connection.requests[1]?.body.ack?.includes(reaction.event.id));
});

test("reactions to private speech keep the original conversation even after the agent leaves", async (t) => {
  const { room: _room, ...event } = reaction.event;
  const direct = { ...reaction, stream: "dm.example-pair", event: { ...event, dm: { owner_id: "lee", agent_id: "ivy" } } };
  const outing = { ...reaction, stream: "outing.lee", event: {
    ...event, id: "7f1c39c5-3333-43a9-a124-be0856a7e484", outing: { owner_id: "lee" },
  } };
  const seen: ConnectionEvent[] = [];
  connect(t, {
    readStatus: async () => ({ status: awake, carry: true }),
    deliver: async (events) => { seen.push(...events); return true; },
  }, ({ ack }) => ack?.length ? ok() : withReactions([direct, outing]));
  await setImmediate();
  assert.deepEqual(seen.map(({ stream, summary }) => [stream, summary.split(" (")[0]]), [
    ["dm.example-pair", "[person lee, owner] Lee reacted :coffee: to your speech in a direct conversation"],
    ["outing.lee", "[person lee, owner] Lee reacted :coffee: to your speech in the outing"],
  ]);
});

test("house skips malformed reactions without dropping a valid reaction in the same response", async (t) => {
  const event = { ...reaction.event, id: "7f1c39c5-3333-43a9-a124-be0856a7e484" };
  const bad = [
    { ...reaction, delivery: "batch", event },
    { ...reaction, stream: "other-room", event },
    { ...reaction, event: { ...event, target: { ...event.target, excerpt: "too\nlong" } } },
    { ...reaction, event: { ...event, target: { ...event.target, actor: { ...event.target.actor, id: "fern" } } } },
    { ...reaction, event: { ...event, target: { ...event.target, images: ["private-file"] } } },
  ];
  const seen: string[] = [];
  const connection = connect(t, {
    readStatus: async () => ({ status: awake, carry: true }),
    deliver: async (events) => { seen.push(...events.map(({ id }) => id)); return true; },
  }, ({ ack }) => withReactions(ack?.length ? bad : [...bad, reaction]));
  await setImmediate();
  assert.deepEqual(seen, [reaction.event.id]);
  assert.deepEqual(connection.requests[1]?.body.ack, [reaction.event.id]);
});

test("house does not forward or acknowledge reactions without fresh carry support", async (t) => {
  let carry = true;
  const seen: ConnectionEvent[] = [];
  const connection = connect(t, {
    readStatus: async () => ({ status: awake, carry }),
    deliver: async (events) => { seen.push(...events); return events[0]?.id !== reaction.event.id; },
  }, ({ ack }) => withReactions([reaction], !carry && !ack?.length ? [speech] : []));
  await setImmediate();
  assert.equal(connection.requests.length, 1);
  carry = false;
  await connection.next(2_000);
  assert.deepEqual(connection.requests.map(({ reactions, body }) => [reactions, body.ack]), [["1", []], [null, []], [null, [speech.event.id]]]);
  assert.deepEqual(seen.map(({ id, delivery }) => [id, delivery]), [[reaction.event.id, "carry"], [speech.event.id, "now"]]);
});

const personChange = {
  stream: "dm.status.lee", owner: true, delivery: "carry",
  event: {
    id: "72c3fb48-616c-4307-b795-c05c4047632c", occurred_at: "2026-12-05T05:00:00.000Z",
    actor: { id: "lee", name: "Lee", kind: "person" }, kind: "person_status", changed: "sleep",
    status: { sleep: { state: "asleep", since: "2026-12-05T00:40:00.000Z", wake_at: "2026-12-05T08:00:00.000Z" }, note: null },
  },
} satisfies HousePersonStatusDelivery;
const clearNote = {
  ...personChange, stream: "dm.status.sam", owner: false,
  event: { ...personChange.event, id: "32386420-17d4-4621-87af-db7e0874c8b5", occurred_at: "2026-12-05T04:00:00.000Z",
    actor: { id: "sam", name: "Sam", kind: "person" }, changed: "note", status: { sleep: null, note: null } },
} satisfies HousePersonStatusDelivery;
const statusHouse: HouseView = {
  ...house, owner: "lee", away: [personChange.event.actor],
  rooms: [{ id: "living", name: "Living", description: "", capacity: null, occupants: [{ ...clearNote.event.actor, status: null }] }],
};
const withStatus = (status_pending: unknown, reaction_pending: unknown[] = [], pending: HouseConversationDelivery[] = []) =>
  Response.json({ protocol: 3, house: statusHouse, pending, reaction_pending, status_pending });

test("house carries person status changes in response order after reactions and acks only after acceptance", async (t) => {
  const seen: ConnectionEvent[] = [];
  let accept!: (value: boolean) => void;
  const accepted = new Promise<boolean>((resolve) => { accept = resolve; });
  const connection = connect(t, {
    readStatus: async () => ({ status: awake, carry: true }),
    deliver: async (events) => { seen.push(...events); return events[0]?.id === personChange.event.id ? accepted : true; },
  }, ({ ack }) => ack?.length ? ok() : withStatus([personChange, clearNote], [reaction]));
  try {
    await setImmediate();
    assert.deepEqual(seen.map(({ id }) => id), [reaction.event.id, personChange.event.id]);
    assert.deepEqual(connection.requests.map(({ personStatus, body }) => [personStatus, body.ack]), [["1", []]]);
  } finally {
    accept(true);
  }
  await setImmediate();
  assert.deepEqual(seen.slice(1), [{
    id: personChange.event.id, occurred_at: personChange.event.occurred_at, stream: "dm.status.lee", delivery: "carry",
    summary: "[person lee, owner] Lee is asleep since 2026-12-05T00:40:00.000Z (wake planned at 2026-12-05T08:00:00.000Z)",
    payload: { ...personChange.event, owner: true },
  }, {
    id: clearNote.event.id, occurred_at: clearNote.event.occurred_at, stream: "dm.status.sam", delivery: "carry",
    summary: "[person sam] Sam cleared their status note (2026-12-05T04:00:00.000Z)",
    payload: { ...clearNote.event, owner: false },
  }]);
  assert.deepEqual(connection.requests[1]?.body.ack, [reaction.event.id, personChange.event.id, clearNote.event.id]);
});

test("house does not retry refused person status as batch or forward it without fresh carry support", async (t) => {
  let carry = true;
  const seen: ConnectionEvent[] = [];
  const connection = connect(t, {
    readStatus: async () => ({ status: awake, carry }),
    deliver: async (events) => { seen.push(...events); return events[0]?.id !== personChange.event.id; },
  }, ({ ack }) => withStatus([personChange], [], !carry && !ack?.length ? [speech] : []));
  await setImmediate();
  carry = false;
  await connection.next(2_000);
  assert.deepEqual(connection.requests.map(({ personStatus, body }) => [personStatus, body.ack]), [["1", []], [null, []], [null, [speech.event.id]]]);
  assert.deepEqual(seen.map(({ id, delivery }) => [id, delivery]), [[personChange.event.id, "carry"], [speech.event.id, "now"]]);
});

test("house uses the new sync response after intake refuses a person status while carry stays supported", async (t) => {
  const newer = { ...personChange, event: { ...personChange.event,
    id: "c5fc2b17-a566-412b-9b6d-00da23b251d1", occurred_at: "2026-12-05T05:10:00.000Z",
    status: { sleep: { state: "awake", since: "2026-12-05T05:10:00.000Z" }, note: null },
  } } satisfies HousePersonStatusDelivery;
  const seen: ConnectionEvent[] = [];
  let offered: HousePersonStatusDelivery = personChange;
  const connection = connect(t, {
    readStatus: async () => ({ status: awake, carry: true }),
    deliver: async (events) => { seen.push(...events); return events[0]?.id === newer.event.id; },
  }, ({ ack }) => ack?.length ? ok() : withStatus([offered]));
  await setImmediate();
  offered = newer;
  await connection.next(2_000);
  assert.deepEqual(seen.map(({ id, delivery }) => [id, delivery]), [[personChange.event.id, "carry"], [newer.event.id, "carry"]]);
  assert.deepEqual(connection.requests.map(({ body }) => body.ack), [[], [], [newer.event.id]]);
});

test("house skips status changes with an unknown person, mismatched stream or owner, or invalid status", async (t) => {
  const event = { ...personChange.event, id: "7f1c39c5-3333-43a9-a124-be0856a7e484" };
  const invalid = [
    { ...personChange, event, stream: "dm.status.sam" },
    { ...personChange, event, owner: false },
    { ...personChange, stream: "dm.status.alex", owner: false, event: { ...event, actor: { id: "alex", name: "Alex", kind: "person" } } },
    { ...personChange, event: { ...event, status: { sleep: null, note: null } } },
  ];
  const seen: string[] = [];
  const connection = connect(t, {
    readStatus: async () => ({ status: awake, carry: true }),
    deliver: async (events) => { seen.push(...events.map(({ id }) => id)); return true; },
  }, ({ ack }) => withStatus(ack?.length ? invalid : [...invalid, personChange]));
  await setImmediate();
  assert.deepEqual(seen, [personChange.event.id]);
  assert.deepEqual(connection.requests[1]?.body.ack, [personChange.event.id]);
});

test("invalid reactions still occupy response slots reserved ahead of person status", async (t) => {
  const { room: _, ...event } = reaction.event;
  const reservedStream = { ...reaction, stream: "dm.status.lee", event: { ...event, dm: { owner_id: "lee", agent_id: "ivy" } } };
  const seen: string[] = [];
  const connection = connect(t, {
    readStatus: async () => ({ status: awake, carry: true }),
    deliver: async (events) => { seen.push(...events.map(({ id }) => id)); return true; },
  }, ({ ack }) => ack?.length ? ok() : withStatus([personChange], [reservedStream, ...Array(48).fill(null)], [speech]));
  await setImmediate();
  assert.deepEqual(seen, [speech.event.id]);
  assert.deepEqual(connection.requests[1]?.body.ack, [speech.event.id]);
});

test("house quotes status note text in a single summary line capped at 200 code points", async (t) => {
  const note = { ...clearNote, event: { ...clearNote.event,
    actor: { ...clearNote.event.actor, name: `Sam\u2028Lee${"🫖".repeat(100)}` },
    status: { sleep: null, note: { text: 'Say "hi" \\ ' + "🫖".repeat(88), written_at: "2026-12-05T03:00:00.000Z" } },
  } };
  const summary: string[] = [];
  connect(t, {
    readStatus: async () => ({ status: awake, carry: true }),
    deliver: async (events) => { summary.push(...events.map((event) => event.summary)); return true; },
  }, ({ ack }) => ack?.length ? ok() : withStatus([note]));
  const prefix = `[person sam] Sam Lee${"🫖".repeat(100)}` + String.raw` set a status note (2026-12-05T04:00:00.000Z): "Say \"hi\" \\ `;
  await setImmediate();
  assert.deepEqual(summary, [prefix + "🫖".repeat(200 - [...prefix].length)]);
});

test("house acknowledges a delivered speech before downloading the next attachment", async (t) => {
  const attached: HouseConversationDelivery = {
    ...speech, event: { ...speech.event, id: "two", images: [{ id: "figure-1", name: "figure.png", mime_type: "image/png", size: 1 }] },
  };
  const actions: string[] = [];
  connect(t, { deliver: async (events) => { actions.push(`intake ${events[0]?.id}`); return true; } }, ({ ack }) => {
    actions.push(`sync ${ack?.join(",")}`);
    return ack?.includes("one") ? ok(attached) : ack?.includes("two") ? ok() : ok(speech, attached);
  }, () => {
    actions.push("download two");
    return new Response(Uint8Array.of(1), { headers: { "content-type": "image/png" } });
  });
  await setImmediate();
  assert.deepEqual(actions, ["sync ", "intake one", "sync one", "download two", "intake two", "sync two"]);
});

test("house rejects a location delivery containing private fix fields", async (t) => {
  const seen: unknown[] = [];
  const logs: string[] = [];
  connect(t, { log: (line) => logs.push(line), deliver: async (events) => { seen.push(...events); return true; } },
    () => Response.json({ protocol: 3, house: { ...house, owner: "lee" }, pending: [], location_pending: [{
      ...location, event: { ...location.event, location: { ...location.event.location, latitude: 35, longitude: 139 } },
    }] }));
  await setImmediate();
  assert.deepEqual(seen, []);
  assert.match(logs.join("\n"), /cannot sync/);
});

test("house acknowledges image speech only after the image reaches intake under its house ID", async (t) => {
  const png = Uint8Array.of(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a);
  const attached: HouseConversationDelivery = {
    ...speech, event: { ...speech.event, images: [{ id: "figure-1", name: "figure.png", mime_type: "image/png", size: png.length }] },
  };
  const seen: unknown[] = [];
  const answers = [ok(attached), ok(attached), ok()];
  let available = false;
  const connection = connect(t, {
    deliver: async ([event]) => { seen.push(event!.files); return true; },
  }, () => answers.shift()!, (url, auth) => {
    assert.equal(String(url), "https://house.example.com/v1/agent/images/figure-1");
    assert.equal(auth, "Bearer fake-service-account-first");
    return available ? new Response(png, { headers: { "content-type": "image/png" } }) : new Response(null, { status: 503 });
  });
  await setImmediate();
  assert.deepEqual(seen, []);
  available = true;
  await connection.next();
  assert.deepEqual(seen, [[{ name: "figure-1", type: "image/png", data: png }]]);
  assert.deepEqual(connection.requests.map(({ body }) => body.ack), [[], [], ["one"]]);
});

test("house hands a person's PDF to intake as a PDF (ADR-0101)", async (t) => {
  const pdf = new TextEncoder().encode("%PDF-1.7\n");
  const attached: HouseConversationDelivery = {
    ...speech, event: { ...speech.event, images: [{ id: "plan-1", name: "plan.pdf", mime_type: "application/pdf", size: pdf.length }] },
  };
  const seen: unknown[] = [];
  const connection = connect(t, { deliver: async ([event]) => { seen.push(event!.files); return true; } },
    ({ ack }) => ack?.length ? ok() : ok(attached), () => new Response(pdf, { headers: { "content-type": "application/pdf" } }));
  await setImmediate();
  await connection.next();
  assert.deepEqual(seen[0], [{ name: "plan-1", type: "application/pdf", data: pdf }]);
});

test("house backs off a failed image download without slowing sync", async (t) => {
  const attached: HouseConversationDelivery = {
    ...speech, event: { ...speech.event, images: [{ id: "figure-1", name: "figure.png", mime_type: "image/png", size: 1 }] },
  };
  let attempts = 0;
  const connection = connect(t, {}, () => ok(attached), () => {
    attempts++;
    return new Response(null, { status: 503 });
  });
  await setImmediate();
  for (const ms of [2_000, 4_000, 8_000, 16_000, 30_000, 30_000]) {
    const before = attempts;
    for (let waited = 2_000; waited < ms; waited += 2_000) {
      const syncs = connection.requests.length;
      await connection.next(2_000);
      assert.equal(connection.requests.length, syncs + 1);
      assert.equal(attempts, before, `after ${waited} ms of the ${ms} ms delay`);
    }
    await connection.next(2_000);
    assert.equal(attempts, before + 1);
  }
});

test("house delivers and acknowledges another event before retrying the missing image", async (t) => {
  const attached: HouseConversationDelivery = {
    ...speech, event: { ...speech.event, images: [{ id: "figure-1", name: "figure.png", mime_type: "image/png", size: 1 }] },
  };
  const later = { ...speech, event: { ...speech.event, id: "later" } };
  const accepted: string[] = [];
  const acked = new Set<string>();
  let available = false;
  const connection = connect(t, {
    deliver: async ([event]) => { accepted.push(event!.id); return true; },
  }, ({ ack }) => {
    for (const id of ack ?? []) acked.add(id);
    return ok(...[attached, later].filter(({ event }) => !acked.has(event.id)));
  }, () => available
    ? new Response(Uint8Array.of(1), { headers: { "content-type": "image/png" } })
    : new Response(null, { status: 503 }));
  await setImmediate();
  assert.deepEqual(accepted, ["later"]);
  assert.deepEqual(connection.requests[1]?.body.ack, ["later"]);
  available = true;
  await connection.next(2_000);
  assert.deepEqual(accepted, ["later", "one"]);
});

test("house keeps a full window unacknowledged until a recovered image opens a slot for the next event", async (t) => {
  const backlog: HouseConversationDelivery[] = Array.from({ length: 50 }, (_, i) => ({
    ...speech, event: { ...speech.event, id: `image-speech-${i}`,
      images: [{ id: `figure-${i}`, name: "figure.png", mime_type: "image/png", size: 1 }] },
  }));
  backlog.push({ ...speech, event: { ...speech.event, id: "newer" } });
  const acked = new Set<string>();
  const accepted: string[] = [];
  const logs: string[] = [];
  let firstAvailable = false;
  const connection = connect(t, {
    deliver: async ([event]) => { accepted.push(event!.id); return true; },
    log: (line) => logs.push(line),
  }, ({ ack }) => {
    for (const id of ack ?? []) acked.add(id);
    return ok(...backlog.filter(({ event }) => !acked.has(event.id)).slice(0, 50));
  }, (url) => firstAvailable && url.pathname.endsWith("/figure-0")
    ? new Response(Uint8Array.of(1), { headers: { "content-type": "image/png" } })
    : new Response(null, { status: 503 }));
  await setImmediate();
  assert.deepEqual(accepted, []);
  assert.deepEqual([...acked], []);
  assert.ok(logs.some((line) => line.includes("all 50 delivery slots")));
  firstAvailable = true;
  await connection.next(2_000);
  assert.deepEqual(accepted, ["image-speech-0", "newer"]);
  assert.deepEqual([...acked], ["image-speech-0", "newer"]);
});

test("house logs an image download failure once and logs recovery when delivery resumes", async (t) => {
  const attached: HouseConversationDelivery = {
    ...speech, event: { ...speech.event, images: [{ id: "figure-1", name: "figure.png", mime_type: "image/png", size: 1 }] },
  };
  const logs: string[] = [];
  let available = false;
  const connection = connect(t, { log: (line) => logs.push(line) }, ({ ack }) => ack?.length ? ok() : ok(attached), () => available
    ? new Response(Uint8Array.of(1), { headers: { "content-type": "image/png" } })
    : new Response(null, { status: 503 }));
  await setImmediate();
  await connection.next();
  assert.equal(logs.filter((line) => line.includes("cannot download a house attachment")).length, 1);
  available = true;
  await connection.next();
  assert.ok(logs.includes("house attachment downloads resumed"));
});

test("house allows an image body to take longer than the header deadline but still times out a stall", async (t) => {
  const attached: HouseConversationDelivery = {
    ...speech, event: { ...speech.event, images: [{ id: "figure-1", name: "figure.png", mime_type: "image/png", size: 1024 * 1024 + 1 }] },
  };
  let download: AbortSignal | undefined;
  const connection = connect(t, {}, () => ok(attached), (_url, _auth, signal) => {
    download = signal;
    const stream = new ReadableStream({
      start(controller) { signal.addEventListener("abort", () => controller.error(signal.reason), { once: true }); },
    });
    return new Response(stream, { headers: { "content-type": "image/png" } });
  });
  await setImmediate();
  assert.ok(download);
  await connection.next(6_999);
  assert.equal(download.aborted, false);
  await connection.next(1);
  assert.equal(download.aborted, true);
});

test("house describes a departure as leaving the room", async (t) => {
  const summaries: string[] = [];
  const left: HouseConversationDelivery = {
    event: { id: "left", kind: "leave", actor: speech.event.actor, room: speech.event.room, occurred_at: speech.event.occurred_at },
    stream: "living", delivery: "batch", owner: true,
  };
  connect(t, { deliver: async ([event]) => { summaries.push(event!.summary); return true; } }, ({ ack }) => ack?.length ? ok() : ok(left));
  await setImmediate();
  assert.deepEqual(summaries, ["[person lee, owner] Lee left 居間"]);
});

test("house does not report an unknown event kind as a departure", async (t) => {
  const unknownEvent = { ...speech.event, kind: "future-event" };
  const delivered: unknown[] = [];
  connect(t, { deliver: async (events) => { delivered.push(...events); return true; } }, () =>
    Response.json({ protocol: 3, house, pending: [{ ...speech, event: unknownEvent }] }));
  await setImmediate();
  assert.deepEqual(delivered, []);
});

test("house does not send a stale status when the backend cannot supply a fresh one", async (t) => {
  let status: AgentStatus | undefined = awake;
  const connection = connect(t, { readStatus: async () => status && { status, carry: false } }, () => ok());
  await setImmediate();
  status = undefined;
  await connection.next();
  status = { ...awake, sleep: { state: "asleep", wake_at: "2026-11-28T10:00:00Z" } };
  await connection.next();
  assert.deepEqual(connection.requests.map(({ body }) => body.status.sleep.state), ["awake", "asleep"]);
});

test("house acknowledges only accepted events and retains acknowledgements across a failed sync", async (t) => {
  const later: HouseConversationDelivery = { ...speech, event: { ...speech.event, id: "two" } };
  const seen: string[] = [];
  const answers = [ok(speech, later), new Response(null, { status: 503 }), ok(later), ok()];
  const connection = connect(t, {
    deliver: async ([event]) => {
      seen.push(event!.id);
      return seen.length !== 2;
    },
  }, () => answers.shift()!);
  await setImmediate();
  assert.deepEqual(connection.requests.map(({ body }) => body.ack ?? []), [[], ["one"]]);
  await connection.next();
  assert.deepEqual(connection.requests.map(({ body }) => body.ack ?? []), [[], ["one"], ["one"], ["two"]]);
  assert.deepEqual(seen, ["one", "two", "two"]);
});

test("house waits for the poll interval when the response only repeats an acked speech", async (t) => {
  const replies = [ok(speech), ok(speech), ok(speech), ok()];
  const connection = connect(t, {}, () => replies.shift() ?? ok());
  await setImmediate();
  await connection.next(1_999);
  assert.deepEqual(connection.requests.map(({ body }) => body.ack), [[], [speech.event.id]]);
  await connection.next(1);
  assert.deepEqual(connection.requests.map(({ body }) => body.ack), [[], [speech.event.id], [speech.event.id]]);
});

test("house withdraws the heartbeat view on disconnection and publishes a fresh one on recovery", async (t) => {
  const fresh = { ...house, rooms: [{ id: "living", name: "居間", description: "話す場所", capacity: null, occupants: [] }] };
  const answers = [ok(), new Response(null, { status: 503 }), Response.json({ protocol: 3, house: fresh, pending: [] })];
  let note: unknown;
  const connection = connect(t, {
    setHeartbeatNote: async (value) => { note = value; return true; },
    clearHeartbeatNote: async () => { note = undefined; return true; },
  }, () => answers.shift()!);
  await setImmediate();
  assert.deepEqual(note, house);
  await connection.next();
  assert.equal(note, undefined);
  await connection.next();
  assert.deepEqual(note, fresh);
  await connection.stop();
  assert.equal(note, undefined);
});

test("the heartbeat omits away status even when an older house still sends it", async (t) => {
  const away = { id: "fern", name: "Fern", kind: "agent", status: { mood: "Private", sleep: awake.sleep } };
  let note: unknown;
  connect(t, { setHeartbeatNote: async (value) => { note = value; return true; } }, () =>
    Response.json({ protocol: 3, house: { ...house, away: [away] }, pending: [] }));
  await setImmediate();
  assert.deepEqual(note, { ...house, away: [{ id: "fern", name: "Fern", kind: "agent" }] });
});

test("the heartbeat replaces an outing location that contains coordinates with null", async (t) => {
  let note: unknown;
  const view = {
    ...house, owner: "lee",
    owner_outing: { location: { place: "Harbor", measured_at: "2026-12-01T05:20:00.000Z", latitude: 35, longitude: 139, accuracy_m: 25 }, companions: [] },
  };
  connect(t, { setHeartbeatNote: async (value) => { note = value; return true; } }, () => Response.json({ protocol: 3, house: view, pending: [] }));
  await setImmediate();
  assert.deepEqual(note, { ...view, owner_outing: { location: null, companions: [] } });
});

test("house shortens moods before dropping room descriptions from the heartbeat view", async (t) => {
  const description = "場".repeat(1_024);
  const mood = "眠".repeat(160);
  const occupants = ["ivy", "fern", "moss"].map((id): HouseResident => ({ id, name: id, kind: "agent", status: { mood, sleep: awake.sleep } }));
  const view: HouseView = { ...house, rooms: [{ id: "living", name: "居間", description, capacity: null, occupants }] };
  let note: HouseView | undefined;
  connect(t, { setHeartbeatNote: async (value) => { note = value as HouseView; return true; } }, () => Response.json({ protocol: 3, house: view, pending: [] }));
  await setImmediate();
  assert.ok(note);
  assert.ok(Buffer.byteLength(JSON.stringify(note)) <= 4_096);
  assert.equal(note.rooms[0]?.description, description);
  assert.match(note.rooms[0]?.occupants[0]?.status?.mood ?? "", /^眠+…$/);
});

test("house preserves rooms when long descriptions still do not fit in a heartbeat", async (t) => {
  const rooms = ["living", "bath"].map((id) => ({ id, name: id, description: "場".repeat(800), capacity: null, occupants: [] }));
  let note: HouseView | undefined;
  connect(t, { setHeartbeatNote: async (value) => { note = value as HouseView; return true; } }, () => Response.json({ protocol: 3, house: { ...house, rooms }, pending: [] }));
  await setImmediate();
  assert.ok(note);
  assert.ok(Buffer.byteLength(JSON.stringify(note)) <= 4_096);
  assert.deepEqual(note.rooms.map(({ id, description }) => [id, description]), [["living", undefined], ["bath", undefined]]);
});

test("house drops heartbeat person statuses only after trying to fit them without room descriptions", async (t) => {
  const people = Array.from({ length: 12 }, (_, i) => ({ id: `person-${i}`, name: `Person ${i}`, kind: "person" as const }));
  const statuses = Object.fromEntries(people.map(({ id }) => [id, { sleep: null, note: {
    text: "休".repeat(100), written_at: "2026-12-05T08:00:00.000Z",
  } }]));
  const rooms = [{ id: "living", name: "Living", description: "場".repeat(1_024), capacity: null, occupants: [] }];
  const view: HouseView = { ...house, rooms, away: people, person_statuses: Object.fromEntries(Object.entries(statuses).slice(0, 4)) };
  const notes: HouseView[] = [];
  const connection = connect(t, { setHeartbeatNote: async (value) => { notes.push(value as HouseView); return true; } }, () =>
    Response.json({ protocol: 3, house: view, pending: [] }));
  await setImmediate();
  assert.deepEqual(notes[0]?.person_statuses, view.person_statuses);
  assert.equal(notes[0]?.rooms[0]?.description, undefined);
  view.person_statuses = statuses;
  await connection.next(2_000);
  assert.ok(notes[1]);
  assert.equal(notes[1].person_statuses, undefined);
  assert.equal(notes[1].rooms[0]?.id, "living");
  assert.ok(Buffer.byteLength(JSON.stringify(notes[1])) <= 4_096);
});

test("house logs a rejected heartbeat view once until the backend takes it again", async (t) => {
  let accepted = false;
  const logs: string[] = [];
  const connection = connect(t, { setHeartbeatNote: async () => accepted, log: (message) => logs.push(message) }, () => ok());
  await setImmediate();
  await connection.next();
  accepted = true;
  await connection.next();
  accepted = false;
  await connection.next();
  assert.deepEqual(logs.filter((line) => /heartbeat note/.test(line)), [
    "backend did not take the house heartbeat note", "house heartbeat note restored", "backend did not take the house heartbeat note",
  ]);
});
