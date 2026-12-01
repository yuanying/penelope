import assert from "node:assert/strict";
import { createDecipheriv, createECDH, createHash, generateKeyPairSync, hkdfSync } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test, type TestContext } from "node:test";

import type {
  HouseAgentStatus, HouseAppDevicesResponse, HouseConversationSyncResult, HouseDirectHistory, HouseHistory, HouseLocationSender, HouseLocationUpload,
  HouseOutingHistory, HousePersonDirectEvent, HousePersonEvent, HousePersonOutingEvent, HousePersonView, HouseReplyResult, HouseSpeechResult, HouseStreamReady, HouseSyncResult, HouseView,
} from "@penelope/contract";
import type { SenderCheck } from "@penelope/service-account-auth";

import { parseConfig } from "../src/config.ts";
import type { ApnsRequest, ApnsResponse } from "../src/apns.ts";
import { startHouse } from "../src/server.ts";

const origin = "http://127.0.0.1";
const appOrigin = "https://house.example.com";
const verifier = "a".repeat(43);
const challenge = createHash("sha256").update(verifier).digest("base64url");
const check: SenderCheck = {
  name: "test",
  precedence: 0,
  carries: (headers) => headers["x-test-agent"] === "fern" || headers["x-test-agent"] === "ivy",
  async check(headers) { return { kind: "subject", subject: `system:serviceaccount:example:${headers["x-test-agent"]}` }; },
};

function databaseFile(t: TestContext): string {
  const dir = mkdtempSync(join(tmpdir(), "penelope-house-people-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return join(dir, "house.sqlite");
}

async function open(t: TestContext, database = ":memory:", people = [{ login: "Lee", name: "Lee at home" }, { login: "sam", name: "Sam" }], { otherOwner, livingCapacity, ...agentSettings }: { owner_login?: string; personal_url?: string; otherOwner?: string; livingCapacity?: number } = {}, publicUrl = origin,
  push?: { config: unknown; send: (request: ApnsRequest) => Promise<ApnsResponse> }) {
  let now = Date.parse("2026-11-27T10:00:00Z");
  const config = parseConfig({
    name: "Example house", database, listen: { host: "127.0.0.1", port: 0 },
    rooms: [
      { id: "living", name: "Living", description: "A place to talk", capacity: livingCapacity ?? null },
      { id: "bath", name: "Bath", description: "One at a time", capacity: 1 },
    ],
    agents: [{
      id: "fern", name: "Fern", service_account: "example/fern", avatar_url: "https://agent.example.com/avatar.png", chat_url: "https://agent.example.com/",
      ...agentSettings,
    }, ...(otherOwner === undefined ? [] : [{ id: "ivy", name: "Ivy", service_account: "example/ivy", owner_login: otherOwner }])],
    people,
    ...(push ? { apns: push.config } : {}),
    web_dir: new URL("./web/", import.meta.url).pathname,
    auth: {
      gated_assertion: { issuer: "https://gate.example.com", jwks_url: "https://gate.example.com/jwks", public_url: "https://house.example.com" },
      github: { client_id: "test-app", client_secret_file: new URL("./oauth-secret.txt", import.meta.url).pathname, public_url: publicUrl },
    },
  });
  const github = async (url: URL | RequestInfo, init?: RequestInit) => {
    if (String(url) === "https://github.com/login/oauth/access_token") {
      const form = new URLSearchParams(init?.body as URLSearchParams);
      return Response.json({ access_token: `example-${form.get("code")}` });
    }
    assert.equal(String(url), "https://api.github.com/user");
    const [login, id] = new Headers(init?.headers).get("authorization")!.replace("Bearer example-", "").split(":");
    return Response.json({ id: Number(id), login, avatar_url: `https://avatars.example.com/u/${id}` });
  };
  const server = await startHouse(config, { checks: [check], now: () => now, github, log: () => {}, ...(push ? { apnsSend: push.send } : {}) });
  t.after(server.close);
  const request = (path: string, headers?: HeadersInit, method = "GET", body?: unknown) => {
    const requestHeaders = new Headers(headers);
    requestHeaders.set("connection", "close");
    if (body !== undefined) requestHeaders.set("content-type", "application/json");
    return fetch(`${origin}:${server.port}${path}`, { headers: requestHeaders, redirect: "manual", method, body: body === undefined ? undefined : JSON.stringify(body) });
  };
  const agent = (path: string, method = "GET", body?: unknown) => request(`/v1/agent${path}`, { "x-test-agent": "fern" }, method, body);
  async function login(login: string, { withCookie = true, id = login === "sam" ? 43 : 42, app = false, denied = false } = {}) {
    const start = await request(app ? `/auth/app/start?code_challenge=${challenge}&code_challenge_method=S256` : "/auth/github/start");
    assert.equal(start.status, 302);
    const url = new URL(start.headers.get("location")!);
    assert.equal(url.searchParams.get("code_challenge_method"), "S256");
    const cookie = start.headers.get("set-cookie")!.split(";", 1)[0]!;
    const outcome = denied ? "error=access_denied" : `code=${login}:${id}`;
    return request(`/auth/github/callback?state=${url.searchParams.get("state")}&${outcome}`, withCookie ? { cookie } : {});
  }
  async function signIn(loginName = "LEE") {
    const result = await login(loginName);
    assert.equal(result.status, 302);
    const cookieName = publicUrl.startsWith("https:") ? "__Host-house_session=" : "house_session=";
    const session = result.headers.getSetCookie().find((value) => value.startsWith(cookieName))!;
    const cookie = session.split(";", 1)[0]!;
    return { ...asPerson({ cookie }), cookie };
  }
  async function appCode(loginName = "lee") {
    const result = await login(loginName, { app: true });
    assert.equal(result.status, 302);
    assert.equal(result.headers.get("set-cookie"), null);
    const url = new URL(result.headers.get("location")!);
    assert.equal(`${url.protocol}//${url.host}`, "penelope://auth");
    const code = url.searchParams.get("code");
    assert.ok(code);
    return code;
  }
  const exchange = (code: string, proof = verifier, device_name = "Lee’s iPhone") =>
    request("/auth/app/token", {}, "POST", { code, code_verifier: proof, device_name });
  async function signInApp(name?: string, loginName?: string) {
    const result = await exchange(await appCode(loginName), verifier, name);
    assert.equal(result.status, 200);
    const { token } = await result.json() as { token: string };
    const headers = { authorization: `Bearer ${token}` };
    return { ...asPerson(headers), headers };
  }
  function asPerson(headers: Record<string, string>) {
    const call = (path: string, method = "GET", connection?: string, body?: unknown) => request(path, {
      ...headers, ...(connection ? { "x-house-connection": connection } : {}),
    }, method, body);
    return {
      call,
      foreground: (connection: string, conversation: unknown, origin = publicUrl) =>
        request("/api/stream/view", { ...headers, origin, "x-house-connection": connection }, "PUT", { conversation }),
      view: async () => await (await call("/api/house")).json() as HousePersonView,
      readThrough: (path: string, through: string) => request(`${path}/read`, { ...headers, origin: publicUrl }, "POST", { through }),
      stream: async (extra?: Record<string, string>) => {
        const response = await request("/api/stream", { ...headers, accept: "text/event-stream", ...extra });
        assert.equal(response.status, 200);
        const reader = response.body!.pipeThrough(new TextDecoderStream()).getReader();
        let buffer = "";
        async function next<T>(name: string, forbidden?: string): Promise<T> {
          while (true) {
            const end = buffer.indexOf("\n\n");
            if (end === -1) {
              const { done, value } = await reader.read();
              assert.ok(!done, `stream closed before ${name}`);
              buffer += value;
              continue;
            }
            const frame = buffer.slice(0, end);
            buffer = buffer.slice(end + 2);
            if (forbidden !== undefined) assert.ok(!frame.startsWith(`event: ${forbidden}\n`), `unexpected ${forbidden} frame`);
            if (frame.startsWith(`event: ${name}\n`)) return JSON.parse(frame.split("\ndata: ")[1]!) as T;
          }
        }
        const ready = await next<HouseStreamReady>("ready");
        return { ready, next, read: () => reader.read(), close: () => reader.cancel(), enter: (room: string) => call(`/api/rooms/${room}/enter`, "POST", ready.connection) };
      },
    };
  }
  return { request, agent, login, signIn, withCookie: (cookie: string) => asPerson({ cookie }), appCode, exchange, signInApp, close: server.close, advance: (ms: number) => { now += ms; } };
}

const phoneKey = createECDH("prime256v1");
phoneKey.setPrivateKey(Buffer.from("01".padStart(64, "0"), "hex"));
const registration = { environment: "sandbox", device_token: "AB42", public_key: phoneKey.getPublicKey().toString("base64") };

function pushConfig(t: TestContext, curve = "prime256v1") {
  const key_file = `${databaseFile(t)}.p8`;
  writeFileSync(key_file, generateKeyPairSync("ec", { namedCurve: curve }).privateKey.export({ type: "pkcs8", format: "pem" }));
  return { team_id: "EXAMPLE123", key_id: "ABCDEF0123", key_file, topic: "com.example.phone" };
}

async function openPush(t: TestContext, send?: (request: ApnsRequest) => Promise<ApnsResponse>, database?: string) {
  const requests: ApnsRequest[] = [];
  const push = {
    config: pushConfig(t),
    send: async (request: ApnsRequest) => {
      requests.push(request);
      return send ? send(request) : { status: 200 };
    },
  };
  const house = await open(t, database, undefined, { owner_login: "lee" }, appOrigin, push);
  const phone = await house.signInApp();
  assert.equal((await phone.call("/api/app/push", "PUT", undefined, registration)).status, 204);
  return { ...house, phone, requests, push };
}

test("only a valid device credential can register or remove an APNs destination", async (t) => {
  const house = await open(t, undefined, undefined, { owner_login: "lee" }, appOrigin);
  const lee = await house.signIn();
  for (const verb of ["PUT", "DELETE"]) {
    const body = verb === "PUT" ? registration : undefined;
    const cookieOnly = await lee.call("/api/app/push", verb, undefined, body);
    assert.equal(cookieOnly.status, 403);
    assert.deepEqual(await cookieOnly.json(), { error: "wrong-credential" });
    assert.equal((await house.request("/api/app/push", { cookie: lee.cookie, authorization: "Bearer invalid" }, verb, body)).status, 401);
  }
});

test("device registration rejects invalid tokens and noncanonical P-256 public keys", async (t) => {
  const house = await open(t, undefined, undefined, { owner_login: "lee" }, appOrigin);
  const phone = await house.signInApp();
  const invalidPoint = Buffer.alloc(65);
  invalidPoint[0] = 4;
  for (const changed of [
    { public_key: invalidPoint.toString("base64") },
    { public_key: registration.public_key.replace(/=$/, "") },
    { public_key: phoneKey.getPublicKey(undefined, "compressed").toString("base64") },
    { device_token: "f" }, { device_token: "ab ".repeat(22) }, { environment: "unknown" },
  ]) {
    const result = await phone.call("/api/app/push", "PUT", undefined, { ...registration, ...changed });
    assert.equal(result.status, 400);
    assert.deepEqual(await result.json(), { error: "invalid-apns-registration" });
  }
});

test("deleting a push registration stops delivery without signing the device out", async (t) => {
  const house = await openPush(t);
  assert.equal((await house.phone.call("/api/app/push", "DELETE")).status, 204);
  assert.equal((await house.phone.call("/api/app/push", "DELETE")).status, 204);
  assert.equal((await house.phone.call("/api/house")).status, 200);
  assert.equal((await house.agent("/reply", "POST", { text: "No destination" })).status, 200);
  assert.equal(house.requests.length, 0);
});

test("invalid APNs settings disable delivery without stopping the house or preventing registration", async (t) => {
  const config = pushConfig(t, "secp384r1");
  for (const settings of [{ ...config, topic: undefined }, { ...config, key_file: "/no-such-apns-key.p8" }, config]) {
    const requests: ApnsRequest[] = [];
    const house = await open(t, undefined, undefined, { owner_login: "lee" }, appOrigin, {
      config: settings,
      send: async (request) => { requests.push(request); return { status: 200 }; },
    });
    const phone = await house.signInApp();
    assert.equal((await phone.call("/api/app/push", "PUT", undefined, registration)).status, 204);
    assert.equal((await house.agent("/reply", "POST", { text: "Still recorded" })).status, 200);
    assert.equal(requests.length, 0);
  }
});

test("an unread room address sends an encrypted preview with the speaker ID even from another room", async (t) => {
  const house = await openPush(t);
  const lee = await house.signIn();
  const tab = await lee.stream();
  assert.equal((await tab.enter("bath")).status, 200);
  assert.equal((await house.agent("/rooms/living/enter", "POST")).status, 200);
  assert.equal((await house.agent("/reply", "POST", { text: "Room chatter" })).status, 200);
  assert.equal(house.requests.length, 0);
  const reply = await house.agent("/reply", "POST", { text: "Owner's update\nDo not preview this line", to: ["lee"], expression: "happy" });
  assert.equal(reply.status, 200);
  const { id } = await reply.json() as HouseReplyResult;
  const [request] = house.requests;
  assert.equal(house.requests.length, 1);
  assert.equal(request!.token, "ab42");
  assert.equal(request!.environment, "sandbox");
  assert.equal(request!.priority, 10);
  const { body } = request!;
  assert.doesNotMatch(body, /Fern|Living|Owner's update|speaker_id|room_name|house.example.com/);
  const { aps, messageId, kind, e } = JSON.parse(body);
  assert.equal(messageId, id);
  assert.equal(kind, "speech");
  assert.deepEqual(aps, { "mutable-content": 1, sound: "default", badge: 1, alert: { title: "Penelope", body: "新しい発言があります" } });
  const preview = decryptPreview(e, messageId);
  assert.deepEqual(preview, { origin: appOrigin, recipient_id: "lee", speaker_id: "fern", speaker: "Fern", text: "Owner's update", expression: "happy", conversation: { kind: "room", room_id: "living", room_name: "Living" } });
});

test("room speech addressed to the speaker does not notify their own device", async (t) => {
  const house = await openPush(t);
  const lee = await house.signIn();
  const tab = await lee.stream();
  assert.equal((await tab.enter("living")).status, 200);
  assert.equal((await lee.call("/api/rooms/living/say", "POST", tab.ready.connection, { text: "Note to self", to: ["lee"] })).status, 200);
  assert.equal(house.requests.length, 0);
});

function decryptPreview(e: { epk: string; nonce: string; ct: string }, messageId: string) {
  const ephemeral = Buffer.from(e.epk, "base64");
  const key = Buffer.from(hkdfSync("sha256", phoneKey.computeSecret(ephemeral), Buffer.concat([ephemeral, phoneKey.getPublicKey()]), "natsumi-push-v1", 32));
  const decipher = createDecipheriv("aes-256-gcm", key, Buffer.from(e.nonce, "base64"));
  const encrypted = Buffer.from(e.ct, "base64");
  decipher.setAAD(Buffer.from(messageId));
  decipher.setAuthTag(encrypted.subarray(-16));
  return JSON.parse(Buffer.concat([decipher.update(encrypted.subarray(0, -16)), decipher.final()]).toString("utf8"));
}

test("an image-only notification carries an image count without text or image data", async (t) => {
  const house = await openPush(t);
  const png = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGP438AAAAQBAYDFKhhdAAAAAElFTkSuQmCC";
  assert.equal((await house.agent("/reply", "POST", { text: "  \n", images: [{ name: "example.png", data: png }] })).status, 200);
  const { e, messageId } = JSON.parse(house.requests[0]!.body);
  assert.deepEqual(decryptPreview(e, messageId), {
    origin: appOrigin, recipient_id: "lee", speaker_id: "fern", speaker: "Fern", text: "", images: 1, conversation: { kind: "dm", agent_id: "fern" },
  });
});

test("an unaddressed outing reply notifies the owner and counts toward the badge", async (t) => {
  const house = await openPush(t);
  await outingSync(house);
  assert.equal((await house.phone.call(`${companionsPath}/fern`, "PUT")).status, 204);
  assert.equal((await house.agent("/reply", "POST", { text: "Nice view" })).status, 200);
  const { aps, e, messageId } = JSON.parse(house.requests[0]!.body);
  assert.equal(aps.badge, 1);
  assert.deepEqual(decryptPreview(e, messageId).conversation, { kind: "outing" });
});

test("a frontmost outing sends a badge without a speech alert", async (t) => {
  const house = await openPush(t);
  const lee = await house.signIn();
  await outingSync(house);
  assert.equal((await house.phone.call(`${companionsPath}/fern`, "PUT")).status, 204);
  const tab = await lee.stream();
  assert.equal((await lee.foreground(tab.ready.connection, { kind: "outing" })).status, 204);
  assert.equal((await house.agent("/reply", "POST", { text: "Nice view" })).status, 200);
  assert.deepEqual(JSON.parse(house.requests[0]!.body), { aps: { badge: 1 } });
});

test("an outing's read position survives closing, restarting, and reopening", async (t) => {
  const database = databaseFile(t);
  const house = await open(t, database, undefined, { owner_login: "lee" }, appOrigin);
  const phone = await house.signInApp();
  await outingSync(house);
  const companion = `${companionsPath}/fern`;
  assert.equal((await phone.call(companion, "PUT")).status, 204);
  const reply = await house.agent("/reply", "POST", { text: "Already read" });
  assert.equal(reply.status, 200);
  const { id } = await reply.json() as HouseReplyResult;
  assert.equal((await phone.readThrough("/api/outing", id)).status, 204);
  assert.equal((await house.agent("/reply", "POST", { text: "Still unread" })).status, 200);
  assert.equal((await phone.call(companion, "DELETE")).status, 204);
  await house.close();

  const restarted = await open(t, database, undefined, { owner_login: "lee" }, appOrigin);
  const lee = await restarted.signIn();
  assert.equal((await restarted.request(companion, { cookie: lee.cookie, origin: appOrigin }, "PUT")).status, 204);
  assert.equal((await lee.view()).unread.outing, 1);
});

test("a notification previews the first nonblank line of a reply", async (t) => {
  const house = await openPush(t);
  assert.equal((await house.agent("/reply", "POST", { text: " \r\n\r\n  Hello from the house\r\nNot in the preview" })).status, 200);
  const { e, messageId } = JSON.parse(house.requests[0]!.body);
  assert.equal(decryptPreview(e, messageId).text, "Hello from the house");
});

test("frontmost direct speech is badge-only until the report expires", async (t) => {
  const house = await openPush(t);
  const lee = await house.signIn();
  const tab = await lee.stream();
  assert.equal((await lee.foreground(tab.ready.connection, { kind: "dm", agent_id: "fern" })).status, 204);
  assert.equal((await house.agent("/reply", "POST", { text: "While open" })).status, 200);
  assert.equal(house.requests[0]?.priority, 5);
  assert.deepEqual(JSON.parse(house.requests[0]!.body), { aps: { badge: 1 } });
  house.advance(30_000);
  assert.equal((await house.agent("/reply", "POST", { text: "After timeout" })).status, 200);
  assert.equal(house.requests[1]?.priority, 10);
  assert.equal(JSON.parse(house.requests[1]!.body).aps.badge, 2);
});

test("foreground reports require the stream credential and access to the conversation", async (t) => {
  const house = await openPush(t);
  const lee = await house.signIn();
  const sam = await house.signIn("sam");
  const samTab = await sam.stream();
  const leeTab = await lee.stream();
  const phoneStream = await house.phone.stream();
  const room = { kind: "room", room_id: "living" };
  const direct = { kind: "dm", agent_id: "fern" };
  assert.equal((await sam.foreground(samTab.ready.connection, direct)).status, 404);
  assert.equal((await sam.foreground(leeTab.ready.connection, room)).status, 409);
  assert.equal((await house.phone.foreground(leeTab.ready.connection, room)).status, 409);
  assert.equal((await lee.foreground(leeTab.ready.connection, room, "https://elsewhere.example.com")).status, 403);
  assert.equal((await lee.foreground(leeTab.ready.connection, { kind: "room", room_id: "missing" })).status, 404);
  assert.equal((await lee.foreground(leeTab.ready.connection, { kind: "room", agent_id: "fern" })).status, 400);
  assert.equal((await house.phone.foreground(phoneStream.ready.connection, room, "https://elsewhere.example.com")).status, 204);
});

test("advancing the shared read position sends the absolute badge, including zero", async (t) => {
  const house = await openPush(t);
  const lee = await house.signIn();
  const reply = await house.agent("/reply", "POST", { text: "Read me" });
  const { id } = await reply.json() as HouseReplyResult;
  assert.equal((await lee.readThrough("/api/dms/fern", id)).status, 204);
  assert.equal((await lee.readThrough("/api/dms/fern", id)).status, 204);
  assert.deepEqual(house.requests.slice(1).map(({ priority, body }) => [priority, JSON.parse(body)]), [[5, { aps: { badge: 0 } }]]);
});

test("a stale APNs rejection cannot remove a replacement registration", async (t) => {
  let rejectFirst!: (response: ApnsResponse) => void;
  const first = new Promise<ApnsResponse>((resolve) => { rejectFirst = resolve; });
  let sends = 0;
  const house = await openPush(t, () => sends++ === 0 ? first : Promise.resolve({ status: 410 }));
  assert.equal((await house.agent("/reply", "POST", { text: "Before replacement" })).status, 200);
  assert.equal((await house.phone.call("/api/app/push", "PUT", undefined, registration)).status, 204);
  rejectFirst({ status: 410 });
  assert.equal((await house.agent("/reply", "POST", { text: "After replacement" })).status, 200);
  assert.equal((await house.agent("/reply", "POST", { text: "After rejection of replacement" })).status, 200);
  assert.equal(house.requests.length, 2);
});

test("a device token transferred to a new credential is not removed when the old one is revoked", async (t) => {
  const house = await openPush(t);
  const replacement = await house.signInApp("Replacement");
  assert.equal((await replacement.call("/api/app/push", "PUT", undefined, { ...registration, device_token: "ab42" })).status, 204);
  assert.equal((await house.agent("/reply", "POST", { text: "One device token" })).status, 200);
  assert.equal(house.requests.length, 1);
  assert.equal((await house.phone.call("/api/app/devices/current", "DELETE")).status, 204);
  assert.equal((await house.agent("/reply", "POST", { text: "New credential is still active" })).status, 200);
  assert.equal(house.requests.length, 2);
  assert.equal((await replacement.call("/api/app/devices/current", "DELETE")).status, 204);
  assert.equal((await house.agent("/reply", "POST", { text: "No active device" })).status, 200);
  assert.equal(house.requests.length, 2);
});

test("startup revocation removes the former owner's notification registration from the database", async (t) => {
  const database = databaseFile(t);
  const house = await openPush(t, undefined, database);
  await house.close();
  const restarted = await open(t, database, undefined, {}, appOrigin, house.push);
  assert.equal((await restarted.request("/api/house", house.phone.headers)).status, 401);
  const backupSource = new DatabaseSync(database, { readOnly: true });
  try {
    assert.equal(backupSource.prepare("SELECT count(*) AS remaining FROM app_push").get()?.remaining, 0);
  } finally {
    backupSource.close();
  }
});

test("app login requires HTTPS", async (t) => {
  const house = await open(t);
  const result = await house.request(`/auth/app/start?code_challenge=${challenge}&code_challenge_method=S256`);
  assert.equal(result.status, 503);
  assert.deepEqual(await result.json(), { error: "app-login-requires-https" });
});

test("an app callback cannot complete in a different browser", async (t) => {
  const house = await open(t, undefined, undefined, { owner_login: "lee" }, appOrigin);
  const result = await house.login("lee", { app: true, withCookie: false });
  assert.equal(result.status, 400);
  assert.equal(result.headers.get("location"), null);
  assert.deepEqual(await result.json(), { error: "invalid-state" });
});

test("an authenticated non-owner gets an app callback error instead of a grant", async (t) => {
  const house = await open(t, undefined, undefined, { owner_login: "lee" }, appOrigin);
  const result = await house.login("sam", { app: true });
  assert.equal(result.status, 302);
  assert.equal(result.headers.get("location"), "penelope://auth?error=account-not-allowed");
  assert.equal(result.headers.get("set-cookie"), null);
});

test("GitHub denial returns to the app without forwarding GitHub's error", async (t) => {
  const house = await open(t, undefined, undefined, { owner_login: "lee" }, appOrigin);
  const result = await house.login("lee", { app: true, denied: true });
  assert.equal(result.headers.get("location"), "penelope://auth?error=github-denied");
});

test("only a matching verifier consumes the app grant, and it can do so only once", async (t) => {
  const house = await open(t, undefined, undefined, { owner_login: "lee" }, appOrigin);
  const code = await house.appCode();
  const wrong = await house.exchange(code, "b".repeat(43));
  assert.equal(wrong.status, 400);
  assert.deepEqual(await wrong.json(), { error: "invalid-grant" });
  const results = await Promise.all([house.exchange(code), house.exchange(code)]);
  assert.deepEqual(results.map(({ status }) => status).sort(), [200, 400]);
  assert.deepEqual(await results.find(({ status }) => status === 400)!.json(), { error: "invalid-grant" });
});

test("a device name cannot contain Unicode formatting characters", async (t) => {
  const house = await open(t, undefined, undefined, { owner_login: "lee" }, appOrigin);
  const code = await house.appCode();
  assert.equal((await house.exchange(code, verifier, "iPhone\u202E")).status, 400);
});

test("a grant cannot be redeemed five minutes after it was issued", async (t) => {
  const house = await open(t, undefined, undefined, { owner_login: "lee" }, appOrigin);
  const code = await house.appCode();
  house.advance(5 * 60_000);
  const result = await house.exchange(code);
  assert.equal(result.status, 400);
  assert.deepEqual(await result.json(), { error: "invalid-grant" });
});

test("Bearer takes precedence over a cookie, but Basic does not", async (t) => {
  const house = await open(t, undefined, undefined, { owner_login: "lee" }, appOrigin);
  const { cookie } = await house.signIn();
  for (const authorization of ["Bearer", "bEaReR unknown"]) {
    assert.equal((await house.request("/api/house", { cookie, authorization })).status, 401);
  }
  assert.equal((await house.request("/api/house", { cookie, authorization: "Basic example" })).status, 200);
});

test("an app can open SSE with a cross-site Origin", { timeout: 5_000 }, async (t) => {
  const house = await open(t, undefined, undefined, { owner_login: "lee" }, appOrigin);
  const app = await house.signInApp();
  const stream = await app.stream({ origin: "https://other.example.com", "sec-fetch-site": "cross-site" });
  await stream.close();
});

test("a Web session cannot act on the same person's app connection", { timeout: 5_000 }, async (t) => {
  const house = await open(t, undefined, undefined, { owner_login: "lee" }, appOrigin);
  const web = await house.signIn();
  const app = await house.signInApp();
  const stream = await app.stream();
  t.after(stream.close);
  assert.equal((await web.call("/api/rooms/living/enter", "POST", stream.ready.connection)).status, 409);
  assert.equal((await stream.enter("living")).status, 200);
});

test("a device can mark a room and a direct conversation read without using the Web origin", async (t) => {
  const house = await open(t, undefined, undefined, { owner_login: "lee" }, appOrigin);
  const app = await house.signInApp();
  const dm = await (await house.agent("/reply", "POST", { text: "Direct" })).json() as HouseReplyResult;
  await house.agent("/rooms/living/enter", "POST");
  const room = await (await house.agent("/reply", "POST", { text: "In the room" })).json() as HouseReplyResult;

  assert.equal((await app.call("/api/rooms/living/read", "POST", undefined, { through: room.id })).status, 204);
  assert.equal((await house.request("/api/dms/fern/read", { ...app.headers, origin: "https://other.example.com" }, "POST", { through: dm.id })).status, 204);
  assert.deepEqual((await app.view()).unread, { rooms: { living: 0, bath: 0 }, dms: { fern: 0 }, badge: 0 });
});

test("device use is recorded only for successful requests and at most once every five minutes", async (t) => {
  const house = await open(t, undefined, undefined, { owner_login: "lee" }, appOrigin);
  const web = await house.signIn();
  const app = await house.signInApp(" My iPhone ");
  const devices = async () => (await (await web.call("/api/app/devices")).json() as HouseAppDevicesResponse).devices;
  assert.equal((await app.call("/api/rooms/unknown/history")).status, 404);
  const [device] = await devices();
  assert.ok(device);
  assert.deepEqual(device, {
    id: device.id, name: "My iPhone", created_at: "2026-11-27T10:00:00.000Z", last_used_at: null, location_sender: false,
  });
  house.advance(60_000);
  await app.view();
  house.advance(299_999);
  await app.view();
  assert.equal((await devices())[0]?.last_used_at, "2026-11-27T10:01:00.000Z");
  house.advance(1);
  await app.view();
  assert.equal((await devices())[0]?.last_used_at, "2026-11-27T10:06:00.000Z");
});

test("a resident cannot revoke someone else's device by ID", async (t) => {
  const house = await open(t, undefined, undefined, { owner_login: "lee" }, appOrigin);
  const web = await house.signIn();
  const other = await house.signIn("sam");
  const app = await house.signInApp();
  const { devices } = await (await web.call("/api/app/devices")).json() as HouseAppDevicesResponse;
  const path = `/api/app/devices/${devices[0]!.id}`;

  assert.equal((await house.request(path, { cookie: other.cookie, origin: appOrigin }, "DELETE")).status, 204);
  assert.equal((await app.call("/api/house")).status, 200);
});

test("Web device revocation requires the house Origin", async (t) => {
  const house = await open(t, undefined, undefined, { owner_login: "lee" }, appOrigin);
  const web = await house.signIn();
  const app = await house.signInApp();
  const { devices } = await (await web.call("/api/app/devices")).json() as HouseAppDevicesResponse;
  const path = `/api/app/devices/${devices[0]!.id}`;

  const refused = await house.request(path, { cookie: web.cookie }, "DELETE");
  assert.equal(refused.status, 403);
  assert.deepEqual(await refused.json(), { error: "wrong-origin" });
  assert.equal((await app.call("/api/house")).status, 200);
});

test("Web revocation closes only the selected device's session", { timeout: 5_000 }, async (t) => {
  const house = await open(t, undefined, undefined, { owner_login: "lee" }, appOrigin);
  const web = await house.signIn();
  const app = await house.signInApp();
  const second = await house.signInApp("Second iPhone");
  const stream = await app.stream();
  const { devices } = await (await web.call("/api/app/devices")).json() as HouseAppDevicesResponse;
  const id = devices.find(({ name }) => name === "Lee’s iPhone")!.id;

  assert.equal((await house.request(`/api/app/devices/${id}`, { cookie: web.cookie, origin: appOrigin }, "DELETE")).status, 204);
  while (!(await stream.read().catch(() => ({ done: true }))).done) {
    // A presence update already buffered by the client can arrive before the disconnect.
  }
  assert.equal((await app.call("/api/house")).status, 401);
  assert.equal((await second.call("/api/house")).status, 200);
  assert.equal((await web.call("/api/house")).status, 200);
});

test("the device and Web session management routes reject the other credential kind", async (t) => {
  const house = await open(t, undefined, undefined, { owner_login: "lee" }, appOrigin);
  const web = await house.signIn();
  const app = await house.signInApp();
  for (const result of [
    await app.call("/api/app/devices"),
    await app.call("/auth/logout", "POST"),
    await house.request("/api/app/devices/current", { cookie: web.cookie, origin: appOrigin }, "DELETE"),
  ]) {
    assert.equal(result.status, 403);
    assert.deepEqual(await result.json(), { error: "wrong-credential" });
  }
  assert.equal((await app.call("/api/app/devices/current", "DELETE")).status, 204);
  assert.equal((await app.call("/api/house")).status, 401);
});

test("a device survives restart but is permanently revoked when its person stops being an owner", async (t) => {
  const db = databaseFile(t);
  const first = await open(t, db, undefined, { owner_login: "lee" }, appOrigin);
  const { headers } = await first.signInApp();
  await first.close();
  const second = await open(t, db, undefined, { owner_login: "lee" }, appOrigin);
  assert.equal((await second.request("/api/house", headers)).status, 200);
  await second.close();
  const third = await open(t, db, undefined, { owner_login: "sam" }, appOrigin);
  assert.equal((await third.request("/api/house", headers)).status, 401);
  await third.close();
  const fourth = await open(t, db, undefined, { owner_login: "lee" }, appOrigin);
  assert.equal((await fourth.request("/api/house", headers)).status, 401);
});

const senderPath = "/api/app/location/sender";
const locationPath = "/api/app/location";
const readsPath = "/api/location/reads";
const measured = "2026-11-27T10:00:00.000Z";
const fix: HouseLocationUpload = { place: "Harbor", latitude: 35, longitude: 139, accuracy_m: 25, measured_at: measured };
const day = 24 * 60 * 60_000;

test("location writes require a device credential", async (t) => {
  const house = await open(t, undefined, undefined, { owner_login: "lee" }, appOrigin);
  const web = await house.signIn();
  for (const { path, method, body } of [
    { path: senderPath, method: "PUT" }, { path: senderPath, method: "DELETE" }, { path: locationPath, method: "PUT", body: fix },
  ]) {
    const result = await web.call(path, method, undefined, body);
    assert.equal(result.status, 403);
    assert.deepEqual(await result.json(), { error: "wrong-credential" });
  }
});

test("a location upload with no selected sender returns a conflict with no sender", async (t) => {
  const house = await open(t, undefined, undefined, { owner_login: "lee" }, appOrigin);
  const phone = await house.signInApp();
  const result = await phone.call(locationPath, "PUT", undefined, fix);
  assert.equal(result.status, 409);
  assert.deepEqual(await result.json(), { error: "not-location-sender", sender: null });
});

test("a different phone's location upload reports the selected sender without replacing the fix", async (t) => {
  const house = await open(t, undefined, undefined, { owner_login: "lee" }, appOrigin);
  const phone = await house.signInApp("Travel iPhone");
  const other = await house.signInApp("Spare iPhone");
  const selected = await phone.call(senderPath, "PUT");
  assert.equal(selected.status, 200);
  const { id } = await selected.json() as HouseLocationSender;
  assert.deepEqual(await (await phone.call(locationPath, "PUT", undefined, fix)).json(), { kind: "stored" });

  house.advance(1_000);
  const result = await other.call(locationPath, "PUT", undefined, { ...fix, place: "Other pier", measured_at: "2026-11-27T10:00:01Z" });
  assert.equal(result.status, 409);
  assert.deepEqual(await result.json(), { error: "not-location-sender", sender: { id, name: "Travel iPhone" } });
  assert.deepEqual((await phone.view()).location_sharing?.outing?.location, { place: "Harbor", measured_at: measured });
});

test("switching the sender keeps the last fix", async (t) => {
  const house = await open(t, undefined, undefined, { owner_login: "lee" }, appOrigin);
  const first = await house.signInApp();
  const second = await house.signInApp("Second iPhone");
  assert.equal((await first.call(senderPath, "PUT")).status, 200);
  assert.deepEqual(await (await first.call(locationPath, "PUT", undefined, fix)).json(), { kind: "stored" });

  assert.equal((await second.call(senderPath, "PUT")).status, 200);
  assert.deepEqual((await second.view()).location_sharing?.outing?.location, { place: "Harbor", measured_at: measured });
});

test("a request to deselect from another phone leaves sharing unchanged", async (t) => {
  const house = await open(t, undefined, undefined, { owner_login: "lee" }, appOrigin);
  const phone = await house.signInApp("Travel iPhone");
  const other = await house.signInApp("Spare iPhone");
  const selected = await phone.call(senderPath, "PUT");
  assert.equal(selected.status, 200);
  const { id } = await selected.json() as HouseLocationSender;
  assert.deepEqual(await (await phone.call(locationPath, "PUT", undefined, fix)).json(), { kind: "stored" });

  assert.equal((await other.call(senderPath, "DELETE")).status, 204);
  assert.deepEqual((await phone.view()).location_sharing, {
    sender: { id, name: "Travel iPhone" }, is_sender: true,
    outing: { location: { place: "Harbor", measured_at: measured }, companions: [] },
  });
});

test("deselecting the sender stops sharing immediately", async (t) => {
  const house = await open(t, undefined, undefined, { owner_login: "lee" }, appOrigin);
  const phone = await house.signInApp();
  assert.equal((await phone.call(senderPath, "PUT")).status, 200);
  assert.deepEqual(await (await phone.call(locationPath, "PUT", undefined, fix)).json(), { kind: "stored" });

  assert.equal((await phone.call(senderPath, "DELETE")).status, 204);
  assert.deepEqual((await phone.view()).location_sharing, { sender: null, is_sender: false, outing: { location: null, companions: [] } });
});

test("the device list marks only the current sender", async (t) => {
  const house = await open(t, undefined, undefined, { owner_login: "lee" }, appOrigin);
  const web = await house.signIn();
  const first = await house.signInApp("First iPhone");
  const second = await house.signInApp("Second iPhone");
  assert.equal((await first.call(senderPath, "PUT")).status, 200);
  assert.equal((await second.call(senderPath, "PUT")).status, 200);

  const { devices } = await (await web.call("/api/app/devices")).json() as HouseAppDevicesResponse;
  assert.deepEqual(devices.map(({ name, location_sender }) => [name, location_sender]), [["Second iPhone", true], ["First iPhone", false]]);
});

test("each SSE connection sees sender status for its own credential", { timeout: 5_000 }, async (t) => {
  const house = await open(t, undefined, undefined, { owner_login: "lee" }, appOrigin);
  const first = await house.signInApp();
  const second = await house.signInApp("Second iPhone");
  const web = await house.signIn();
  assert.equal((await first.call(senderPath, "PUT")).status, 200);
  const firstStream = await first.stream();
  const secondStream = await second.stream();
  const webStream = await web.stream();
  assert.equal(firstStream.ready.house.location_sharing?.is_sender, true);
  assert.equal(secondStream.ready.house.location_sharing?.is_sender, false);
  assert.equal(Object.hasOwn(webStream.ready.house.location_sharing!, "is_sender"), false);

  assert.equal((await second.call(senderPath, "PUT")).status, 200);
  assert.equal((await firstStream.next<HousePersonView>("house")).location_sharing?.is_sender, false);
  assert.equal((await secondStream.next<HousePersonView>("house")).location_sharing?.is_sender, true);
  const updated = await webStream.next<HousePersonView>("house");
  assert.equal(updated.location_sharing?.sender?.name, "Second iPhone");
  assert.equal(Object.hasOwn(updated.location_sharing!, "is_sender"), false);
});

test("an owner's house view discloses only their own place and measurement time", async (t) => {
  const house = await open(t, undefined, undefined, { owner_login: "lee", otherOwner: "sam" }, appOrigin);
  const phone = await house.signInApp("Travel phone");
  assert.equal((await phone.call(senderPath, "PUT")).status, 200);
  assert.equal((await phone.call(locationPath, "PUT", undefined, fix)).status, 200);
  const web = await house.signIn();
  const other = await house.signIn("sam");
  assert.deepEqual((await web.view()).location_sharing?.outing, { location: { place: "Harbor", measured_at: measured }, companions: [] });
  const otherView = await other.view();
  assert.deepEqual(otherView.location_sharing, { sender: null, outing: { location: null, companions: [] } });
  assert.doesNotMatch(JSON.stringify(otherView), /Harbor|Travel phone/);
});

test("a non-owner does not get location_sharing in the house view", async (t) => {
  const house = await open(t, undefined, undefined, { owner_login: "lee" }, appOrigin);
  const resident = await house.signIn("sam");
  const result = await resident.call("/api/house");
  assert.equal(result.status, 200);
  assert.equal(Object.hasOwn(await result.json(), "location_sharing"), false);
});

test("entering a room clears the last fix instead of hiding it until departure", async (t) => {
  const house = await open(t, undefined, undefined, { owner_login: "lee" }, appOrigin);
  const phone = await house.signInApp();
  await phone.call(senderPath, "PUT");
  assert.deepEqual(await (await phone.call(locationPath, "PUT", undefined, fix)).json(), { kind: "stored" });
  const stream = await phone.stream();
  assert.equal((await stream.enter("living")).status, 200);
  assert.equal((await phone.view()).location_sharing?.outing, null);
  assert.equal((await phone.call("/api/room", "DELETE", stream.ready.connection)).status, 204);
  assert.deepEqual((await phone.view()).location_sharing?.outing, { location: null, companions: [] });
});

test("an upload while the owner is in a room does not leave a fix", async (t) => {
  const house = await open(t, undefined, undefined, { owner_login: "lee" }, appOrigin);
  const phone = await house.signInApp();
  await phone.call(senderPath, "PUT");
  const stream = await phone.stream();
  assert.equal((await stream.enter("living")).status, 200);
  const result = await phone.call(locationPath, "PUT", undefined, fix);
  assert.equal(result.status, 200);
  assert.deepEqual(await result.json(), { kind: "in-room" });
  assert.equal((await phone.call("/api/room", "DELETE", stream.ready.connection)).status, 204);
  assert.deepEqual((await phone.view()).location_sharing?.outing, { location: null, companions: [] });
});

test("the two-minute grace period for a fix before departure survives a restart", async (t) => {
  const db = databaseFile(t);
  const first = await open(t, db, undefined, { owner_login: "lee" }, appOrigin);
  const phone = await first.signInApp();
  await phone.call(senderPath, "PUT");
  const stream = await phone.stream();
  assert.equal((await stream.enter("living")).status, 200);
  first.advance(1_000);
  assert.equal((await phone.call("/api/room", "DELETE", stream.ready.connection)).status, 204);
  await first.close();

  const house = await open(t, db, undefined, { owner_login: "lee" }, appOrigin);
  house.advance(2_000);
  const earlier = await house.request(locationPath, phone.headers, "PUT", { ...fix, measured_at: "2026-11-27T09:58:00.999Z" });
  assert.equal(earlier.status, 200);
  assert.deepEqual(await earlier.json(), { kind: "stale" });
  const atBoundary = await house.request(locationPath, phone.headers, "PUT", { ...fix, measured_at: "2026-11-27T09:58:01Z" });
  assert.deepEqual(await atBoundary.json(), { kind: "stored" });
});

test("a measurement exactly 24 hours old is stale on arrival", async (t) => {
  const house = await open(t, undefined, undefined, { owner_login: "lee" }, appOrigin);
  const phone = await house.signInApp();
  await phone.call(senderPath, "PUT");
  const expired = await phone.call(locationPath, "PUT", undefined, { ...fix, measured_at: "2026-11-26T10:00:00Z" });
  assert.equal(expired.status, 200);
  assert.deepEqual(await expired.json(), { kind: "stale" });
});

test("a measurement cannot replace a fix with an equal or newer timestamp", async (t) => {
  const house = await open(t, undefined, undefined, { owner_login: "lee" }, appOrigin);
  const phone = await house.signInApp();
  await phone.call(senderPath, "PUT");
  assert.deepEqual(await (await phone.call(locationPath, "PUT", undefined, fix)).json(), { kind: "stored" });
  for (const measured_at of [measured, "2026-11-27T09:59:59Z"]) {
    const delayed = await phone.call(locationPath, "PUT", undefined, { ...fix, place: "Other pier", measured_at });
    assert.deepEqual(await delayed.json(), { kind: "stale" });
  }
  assert.deepEqual((await phone.view()).location_sharing?.outing?.location, { place: "Harbor", measured_at: measured });
});

test("an upload with invalid location fields is rejected", async (t) => {
  const house = await open(t, undefined, undefined, { owner_login: "lee" }, appOrigin);
  const phone = await house.signInApp();
  await phone.call(senderPath, "PUT");
  for (const invalid of [
    { place: " " }, { place: "a\u2028b" }, { place: "\tHarbor" }, { place: "Harbor\u202e" },
    { place: "😀".repeat(65) }, { latitude: 91 }, { longitude: -181 }, { accuracy_m: -1 },
    { measured_at: "2026-11-27" }, { measured_at: "2026-02-30T10:00:00Z" },
  ]) {
    const result = await phone.call(locationPath, "PUT", undefined, { ...fix, ...invalid });
    assert.equal(result.status, 400);
    assert.deepEqual(await result.json(), { error: "invalid-location" });
  }
});

test("an upload more than five minutes ahead is rejected", async (t) => {
  const house = await open(t, undefined, undefined, { owner_login: "lee" }, appOrigin);
  const phone = await house.signInApp();
  await phone.call(senderPath, "PUT");
  const result = await phone.call(locationPath, "PUT", undefined, { ...fix, measured_at: "2026-11-27T10:05:00.001Z" });
  assert.equal(result.status, 400);
  assert.deepEqual(await result.json(), { error: "invalid-location" });
});

test("an upload exactly five minutes ahead uses the receive time", async (t) => {
  const house = await open(t, undefined, undefined, { owner_login: "lee" }, appOrigin);
  const phone = await house.signInApp();
  await phone.call(senderPath, "PUT");
  const accepted = await phone.call(locationPath, "PUT", undefined, { ...fix, measured_at: "2026-11-27T19:05:00+09:00" });
  assert.deepEqual(await accepted.json(), { kind: "stored" });
  assert.equal((await phone.view()).location_sharing?.outing?.location?.measured_at, measured);
});

test("the house strips surrounding whitespace from the uploaded place", async (t) => {
  const house = await open(t, undefined, undefined, { owner_login: "lee" }, appOrigin);
  const phone = await house.signInApp();
  await phone.call(senderPath, "PUT");
  const accepted = await phone.call(locationPath, "PUT", undefined, { ...fix, place: " Harbor " });
  assert.deepEqual(await accepted.json(), { kind: "stored" });
  assert.equal((await phone.view()).location_sharing?.outing?.location?.place, "Harbor");
});

test("revoking the offline sender clears the location on the owner's open stream", { timeout: 5_000 }, async (t) => {
  const house = await open(t, undefined, undefined, { owner_login: "lee" }, appOrigin);
  const phone = await house.signInApp();
  const web = await house.signIn();
  const sender = await (await phone.call(senderPath, "PUT")).json() as HouseLocationSender;
  assert.equal((await phone.call(locationPath, "PUT", undefined, fix)).status, 200);
  const stream = await web.stream();
  assert.equal(stream.ready.house.location_sharing?.outing?.location?.place, "Harbor");
  assert.equal((await house.request(`/api/app/devices/${sender.id}`, { cookie: web.cookie, origin: appOrigin }, "DELETE")).status, 204);
  assert.deepEqual((await stream.next<HousePersonView>("house")).location_sharing, { sender: null, outing: { location: null, companions: [] } });
});

test("an idle house clears the expired fix from the owner's stream", { timeout: 5_000 }, async (t) => {
  t.mock.timers.enable({ apis: ["setInterval"] });
  const house = await open(t, undefined, undefined, { owner_login: "lee" }, appOrigin);
  const phone = await house.signInApp();
  await phone.call(senderPath, "PUT");
  const stream = await phone.stream();
  assert.equal((await phone.call(locationPath, "PUT", undefined, fix)).status, 200);
  assert.equal((await stream.next<HousePersonView>("house")).location_sharing?.outing?.location?.place, "Harbor");
  house.advance(day);
  t.mock.timers.tick(1_000);
  assert.deepEqual((await stream.next<HousePersonView>("house")).location_sharing?.outing, { location: null, companions: [] });
  house.advance(-1);
  assert.equal((await phone.view()).location_sharing?.outing?.location, null);
});

test("startup clears a fix that expired while the house was down", async (t) => {
  const db = databaseFile(t);
  const first = await open(t, db, undefined, { owner_login: "lee" }, appOrigin);
  first.advance(-day);
  const phone = await first.signInApp();
  await phone.call(senderPath, "PUT");
  const sent = await phone.call(locationPath, "PUT", undefined, { ...fix, measured_at: "2026-11-26T10:00:00Z" });
  assert.deepEqual(await sent.json(), { kind: "stored" });
  await first.close();

  const house = await open(t, db, undefined, { owner_login: "lee" }, appOrigin);
  house.advance(-1);
  const view = await house.request("/api/house", phone.headers);
  assert.equal(view.status, 200);
  const { location_sharing } = await view.json() as HousePersonView;
  assert.equal(location_sharing?.is_sender, true);
  assert.deepEqual(location_sharing?.outing, { location: null, companions: [] });
});

test("locate returns the fix to the owner's agent and records the request for the owner", async (t) => {
  const house = await open(t, undefined, undefined, { owner_login: "lee" }, appOrigin);
  const phone = await house.signInApp();
  await phone.call(senderPath, "PUT");
  await phone.call(locationPath, "PUT", undefined, fix);
  const located = await house.agent("/locate", "POST");
  assert.equal(located.status, 200);
  assert.equal(located.headers.get("cache-control"), "no-store");
  assert.deepEqual(await located.json(), { latitude: 35, longitude: 139, accuracy_m: 25, measured_at: measured });
  assert.deepEqual(await (await phone.call("/api/location/reads")).json(), {
    reads: [{ agent: { id: "fern", name: "Fern", kind: "agent" }, requested_at: measured }],
  });
});

test("locate does not disclose someone else's location or create a read record", async (t) => {
  const house = await open(t, undefined, undefined, { owner_login: "lee", otherOwner: "sam" }, appOrigin);
  const phone = await house.signInApp();
  await phone.call(senderPath, "PUT");
  await phone.call(locationPath, "PUT", undefined, fix);
  const located = await house.request("/v1/agent/locate", { "x-test-agent": "ivy" }, "POST", { owner: "lee" });
  assert.equal(located.status, 404);
  assert.deepEqual(await located.json(), { error: "location-unavailable" });
  assert.deepEqual(await (await phone.call("/api/location/reads")).json(), { reads: [] });
});

test("locate withholds coordinates when the audit write fails", async (t) => {
  const db = databaseFile(t);
  const house = await open(t, db, undefined, { owner_login: "lee" }, appOrigin);
  const phone = await house.signInApp();
  await phone.call(senderPath, "PUT");
  await phone.call(locationPath, "PUT", undefined, fix);
  using sqlite = new DatabaseSync(db);
  sqlite.exec("CREATE TRIGGER fail_read BEFORE INSERT ON location_reads BEGIN SELECT RAISE(ABORT, 'audit unavailable'); END");
  const located = await house.agent("/locate", "POST");
  assert.equal(located.status, 500);
  assert.deepEqual(await located.json(), { error: "house request failed" });
});

test("locate does not return an expired fix, even before the next cleanup", async (t) => {
  const house = await open(t, undefined, undefined, { owner_login: "lee" }, appOrigin);
  const phone = await house.signInApp();
  await phone.call(senderPath, "PUT");
  await phone.call(locationPath, "PUT", undefined, fix);
  house.advance(24 * 60 * 60_000);
  const located = await house.agent("/locate", "POST");
  assert.equal(located.status, 404);
  assert.deepEqual(await located.json(), { error: "location-unavailable" });
});

test("an agent's house view omits owner_outing when there is no sender", async (t) => {
  const house = await open(t, undefined, undefined, { owner_login: "lee" }, appOrigin);
  const view = await (await house.agent("/house")).json() as HouseView;
  assert.equal(view.owner, "lee");
  assert.equal(view.owner_outing, undefined);
});

test("an agent's house view shows an unknown location when the sender has no fix", async (t) => {
  const house = await open(t, undefined, undefined, { owner_login: "lee" }, appOrigin);
  const phone = await house.signInApp();
  assert.equal((await phone.call(senderPath, "PUT")).status, 200);
  const view = await (await house.agent("/house")).json() as HouseView;
  assert.deepEqual(view.owner_outing, { location: null, companions: [] });
});

test("agent house views show the owner's place and time without coordinates", async (t) => {
  const house = await open(t, undefined, undefined, { owner_login: "lee" }, appOrigin);
  const phone = await house.signInApp();
  await phone.call(senderPath, "PUT");
  assert.deepEqual(await (await phone.call(locationPath, "PUT", undefined, fix)).json(), { kind: "stored" });
  const view = await (await house.agent("/house")).json() as HouseView;
  const synced = (await conversationSync(house)).house;
  for (const floor of [view, synced]) {
    assert.deepEqual(floor.owner_outing, { location: { place: "Harbor", measured_at: measured }, companions: [] });
    assert.doesNotMatch(JSON.stringify(floor), /latitude|longitude|accuracy_m/);
  }
});

test("an agent's house view does not reveal another owner's location", async (t) => {
  const house = await open(t, undefined, undefined, { owner_login: "lee", otherOwner: "sam" }, appOrigin);
  const phone = await house.signInApp();
  await phone.call(senderPath, "PUT");
  assert.deepEqual(await (await phone.call(locationPath, "PUT", undefined, fix)).json(), { kind: "stored" });
  const otherPhone = await house.signInApp("Sam’s iPhone", "sam");
  assert.equal((await otherPhone.call(senderPath, "PUT")).status, 200);
  const response = await house.request("/v1/agent/house", { "x-test-agent": "ivy" });
  assert.equal(response.status, 200);
  const view = await response.json() as HouseView;
  assert.deepEqual(view.owner_outing, { location: null, companions: [] });
  assert.doesNotMatch(JSON.stringify(view), /Harbor|latitude|longitude|accuracy_m/);
});

test("location sync never returns another owner's deliveries", async (t) => {
  const house = await open(t, undefined, undefined, { owner_login: "lee", otherOwner: "sam" }, appOrigin);
  const phone = await house.signInApp();
  await phone.call(senderPath, "PUT");
  await phone.call(locationPath, "PUT", undefined, fix);
  assert.equal((await conversationSync(house)).location_pending?.length, 1);
  const ivy = await (await house.request("/v1/agent/sync", { "x-test-agent": "ivy" }, "POST", { protocol: 2, status: awake })).json();
  assert.equal(ivy.location_pending, undefined);
});

const wakePath = "/api/agents/fern/wake";
const wake_at = "2026-11-27T12:00:00.000Z";
const sleeping: HouseAgentStatus = { mood: null, sleepiness: 80, sleep: { state: "asleep", wake_at } };
async function wakeSync(house: Awaited<ReturnType<typeof open>>, id = "fern", status = sleeping, ack?: string[]) {
  const response = await house.request("/v1/agent/sync", { "x-test-agent": id, "x-house-owner-wake": "1" }, "POST", { protocol: 3, status, ack });
  assert.equal(response.status, 200);
  return await response.json() as HouseConversationSyncResult;
}

test("the owner's wake request does not reach another resident's receiver", async (t) => {
  const house = await open(t, undefined, undefined, { owner_login: "lee", otherOwner: "lee" });
  const { cookie } = await house.signIn();
  await wakeSync(house);
  const accepted = await house.request(wakePath, { cookie, origin }, "POST", { wake_at });
  assert.equal(accepted.status, 202);
  assert.equal((await wakeSync(house, "ivy")).wake_pending, undefined);
});

test("a wake request stays pending until the receiver acknowledges it", async (t) => {
  const house = await open(t, undefined, undefined, { owner_login: "lee" });
  const { cookie } = await house.signIn();
  await wakeSync(house);
  assert.equal((await house.request(wakePath, { cookie, origin }, "POST", { wake_at })).status, 202);
  const request = (await wakeSync(house)).wake_pending;
  assert.ok(request);
  assert.equal(request.wake_at, wake_at);
  assert.deepEqual((await wakeSync(house)).wake_pending, request);
  assert.equal((await wakeSync(house, "fern", sleeping, [request.id])).wake_pending, undefined);
});

test("someone else's Web session cannot request an agent's wake", async (t) => {
  const house = await open(t, undefined, undefined, { owner_login: "lee" });
  const { cookie } = await house.signIn("sam");
  await wakeSync(house);
  assert.equal((await house.request(wakePath, { cookie, origin }, "POST", { wake_at })).status, 404);
  assert.equal((await wakeSync(house)).wake_pending, undefined);
});

test("a queued wake expires while the receiver is disconnected", async (t) => {
  const house = await open(t, undefined, undefined, { owner_login: "lee" });
  const { cookie } = await house.signIn();
  await wakeSync(house);
  const accepted = await house.request(wakePath, { cookie, origin }, "POST", { wake_at });
  assert.equal(accepted.status, 202);
  house.advance(31_000);
  assert.equal((await wakeSync(house)).wake_pending, undefined);
});

test("an observed wake clears the request even if the next sleep uses the same wake_at", async (t) => {
  const house = await open(t, undefined, undefined, { owner_login: "lee" });
  const { cookie } = await house.signIn();
  await wakeSync(house);
  assert.equal((await house.request(wakePath, { cookie, origin }, "POST", { wake_at })).status, 202);
  await wakeSync(house, "fern", awake);
  assert.equal((await wakeSync(house)).wake_pending, undefined);
});

test("the house does not queue wakes while the resident is organizing memories", async (t) => {
  const house = await open(t, undefined, undefined, { owner_login: "lee" });
  const { cookie } = await house.signIn();
  await wakeSync(house, "fern", { ...sleeping, sleep: { state: "falling_asleep", wake_at } });
  assert.equal((await house.request(wakePath, { cookie, origin }, "POST", { wake_at })).status, 409);
  assert.equal((await wakeSync(house)).wake_pending, undefined);
});

const companionsPath = "/api/outing/companions";

async function outingSync(house: Awaited<ReturnType<typeof open>>, id = "fern", status = awake, ack?: string[]) {
  const response = await house.request("/v1/agent/sync", { "x-test-agent": id }, "POST", { protocol: 3, status, ack });
  assert.equal(response.status, 200);
  const result = await response.json() as HouseConversationSyncResult;
  assert.equal(result.protocol, 3);
  return result;
}

test("companionship requires the last sync to support outing conversations", async (t) => {
  const house = await open(t, undefined, undefined, { owner_login: "lee" });
  const lee = await house.signIn();
  const put = () => house.request(`${companionsPath}/fern`, { cookie: lee.cookie, origin }, "PUT");
  for (const sync of [null, () => conversationSync(house)]) {
    await sync?.();
    const refused = await put();
    assert.equal(refused.status, 409);
    assert.deepEqual(await refused.json(), { error: "deployment-unsupported" });
  }
  await outingSync(house);
  assert.equal((await put()).status, 204);
});

test("syncing with an older protocol ends companionship", async (t) => {
  const house = await open(t, undefined, undefined, { owner_login: "lee" }, appOrigin);
  const phone = await house.signInApp();
  await outingSync(house);
  assert.equal((await phone.call(`${companionsPath}/fern`, "PUT")).status, 204);

  const downgraded = await conversationSync(house);
  assert.equal(downgraded.house.owner_outing, undefined);
  const history = await (await phone.call("/api/outing/history")).json() as HouseOutingHistory;
  assert.equal(history.events[0]?.kind, "leave");
});

test("the owner's outing speech starts a turn for each awake companion regardless of to", async (t) => {
  const house = await open(t, undefined, undefined, { owner_login: "lee", otherOwner: "lee" }, appOrigin);
  const phone = await house.signInApp();
  for (const id of ["fern", "ivy"]) {
    await outingSync(house, id);
    assert.equal((await phone.call(`${companionsPath}/${id}`, "PUT")).status, 204);
  }
  const tab = await phone.stream();
  const response = await phone.call("/api/outing/say", "POST", tab.ready.connection, { text: "Look!", to: ["ivy"] });
  assert.equal(response.status, 200);
  const { id } = await response.json() as HouseSpeechResult;
  for (const recipient of ["fern", "ivy"]) {
    const { outing_pending } = await outingSync(house, recipient);
    assert.deepEqual(outing_pending?.map((item) => [item.event.id, item.stream, item.delivery, item.owner, item.answer_via?.tool]),
      [[id, "outing.lee", "now", true, recipient === "ivy" ? "reply" : undefined]]);
  }
});

test("a companion's reply reaches the outing rather than DM or the sender's queue", { timeout: 5_000 }, async (t) => {
  const house = await open(t, undefined, undefined, { owner_login: "lee", otherOwner: "lee" }, appOrigin);
  const phone = await house.signInApp();
  for (const id of ["fern", "ivy"]) {
    await outingSync(house, id);
    assert.equal((await phone.call(`${companionsPath}/${id}`, "PUT")).status, 204);
  }
  const tab = await phone.stream();
  const response = await house.agent("/reply", "POST", { text: "There!" });
  assert.equal(response.status, 200);
  const reply = await response.json() as HouseReplyResult;
  assert.deepEqual(reply.destination, { kind: "outing", outing: { owner_id: "lee" } });
  assert.equal((await tab.next<HousePersonOutingEvent>("outing", "dm")).id, reply.id);
  assert.deepEqual((await outingSync(house, "ivy")).outing_pending?.map(({ event }) => event.id), [reply.id]);
  assert.equal((await outingSync(house)).outing_pending?.length ?? 0, 0);
});

test("the oldest DM and outing deliveries share a single sync window", async (t) => {
  const house = await open(t, undefined, undefined, { owner_login: "lee" }, appOrigin);
  const phone = await house.signInApp();
  const tab = await phone.stream();
  await outingSync(house);
  for (let i = 0; i < 49; i++) {
    assert.equal((await phone.call(`${directPath}/say`, "POST", tab.ready.connection, { text: `Message ${i}` })).status, 200);
  }
  assert.equal((await phone.call(`${companionsPath}/fern`, "PUT")).status, 204);
  const first = await phone.call("/api/outing/say", "POST", tab.ready.connection, { text: "First in the outing" });
  assert.equal(first.status, 200);
  const { id: firstId } = await first.json() as HouseSpeechResult;
  const second = await phone.call("/api/outing/say", "POST", tab.ready.connection, { text: "Next in the outing" });
  assert.equal(second.status, 200);
  const { id: secondId } = await second.json() as HouseSpeechResult;
  const window = await outingSync(house);
  assert.equal(window.pending.length, 49);
  assert.deepEqual(window.outing_pending?.map(({ event }) => event.id), [firstId]);
  const next = await outingSync(house, "fern", awake, [firstId]);
  assert.deepEqual(next.outing_pending?.map(({ event }) => event.id), [secondId]);
});

test("an outing does not queue speech for a companion who was asleep", async (t) => {
  const house = await open(t, undefined, undefined, { owner_login: "lee" }, appOrigin);
  const phone = await house.signInApp();
  await outingSync(house, "fern", asleep);
  assert.equal((await phone.call(`${companionsPath}/fern`, "PUT")).status, 204);
  const tab = await phone.stream();
  const response = await phone.call("/api/outing/say", "POST", tab.ready.connection, { text: "Quietly" });
  assert.equal(response.status, 200);
  assert.deepEqual((await response.json() as HouseSpeechResult).not_delivered.map(({ id }) => id), ["fern"]);
  assert.equal((await outingSync(house)).outing_pending?.length ?? 0, 0);
});

test("joining an outing does not give an agent the earlier speech", async (t) => {
  const house = await open(t, undefined, undefined, { owner_login: "lee", otherOwner: "lee" }, appOrigin);
  const phone = await house.signInApp();
  await outingSync(house);
  assert.equal((await phone.call(`${companionsPath}/fern`, "PUT")).status, 204);
  const tab = await phone.stream();
  const sent = await phone.call("/api/outing/say", "POST", tab.ready.connection, { text: "Before Ivy joined" });
  assert.equal(sent.status, 200);
  await outingSync(house, "ivy");
  assert.equal((await phone.call(`${companionsPath}/ivy`, "PUT")).status, 204);
  assert.equal((await outingSync(house, "ivy")).outing_pending?.length ?? 0, 0);
});

test("returning closes the outing with a return event", async (t) => {
  const house = await open(t, undefined, undefined, { owner_login: "lee" }, appOrigin);
  const phone = await house.signInApp();
  await outingSync(house);
  assert.equal((await phone.call(`${companionsPath}/fern`, "PUT")).status, 204);
  const tab = await phone.stream();
  assert.equal((await tab.enter("living")).status, 200);
  const refused = await phone.call("/api/outing/say", "POST", tab.ready.connection, { text: "Still outside?" });
  assert.deepEqual([refused.status, await refused.json()], [409, { error: "outing-closed" }]);
  const history = await (await phone.call("/api/outing/history")).json() as HouseOutingHistory;
  assert.deepEqual(history.events.map(({ kind, actor }) => [kind, actor.id]), [["return", "lee"], ["join", "fern"]]);
});

test("returning keeps unacknowledged outing speech", async (t) => {
  const house = await open(t, undefined, undefined, { owner_login: "lee" }, appOrigin);
  const phone = await house.signInApp();
  await outingSync(house);
  assert.equal((await phone.call(`${companionsPath}/fern`, "PUT")).status, 204);
  const tab = await phone.stream();
  const sent = await phone.call("/api/outing/say", "POST", tab.ready.connection, { text: "Time to go in" });
  assert.equal(sent.status, 200);
  const { id } = await sent.json() as HouseSpeechResult;
  assert.equal((await tab.enter("living")).status, 200);
  assert.deepEqual((await outingSync(house)).outing_pending?.map(({ event }) => event.id), [id]);
});

test("moving to another room after returning keeps unacknowledged outing speech", async (t) => {
  const house = await open(t, undefined, undefined, { owner_login: "lee" }, appOrigin);
  const phone = await house.signInApp();
  await outingSync(house);
  assert.equal((await phone.call(`${companionsPath}/fern`, "PUT")).status, 204);
  const tab = await phone.stream();
  const sent = await phone.call("/api/outing/say", "POST", tab.ready.connection, { text: "Time to go in" });
  assert.equal(sent.status, 200);
  const { id } = await sent.json() as HouseSpeechResult;
  assert.equal((await tab.enter("living")).status, 200);
  assert.equal((await house.agent("/rooms/bath/enter", "POST")).status, 200);
  assert.deepEqual((await outingSync(house)).outing_pending?.map(({ event }) => event.id), [id]);
});

test("entering a room while still a companion discards unacknowledged outing speech", async (t) => {
  const house = await open(t, undefined, undefined, { owner_login: "lee" }, appOrigin);
  const phone = await house.signInApp();
  await outingSync(house);
  assert.equal((await phone.call(`${companionsPath}/fern`, "PUT")).status, 204);
  const tab = await phone.stream();
  const sent = await phone.call("/api/outing/say", "POST", tab.ready.connection, { text: "Still outside" });
  assert.equal(sent.status, 200);
  const { id } = await sent.json() as HouseSpeechResult;
  assert.deepEqual((await outingSync(house)).outing_pending?.map(({ event }) => event.id), [id]);
  assert.equal((await house.agent("/rooms/living/enter", "POST")).status, 200);
  assert.equal((await outingSync(house)).outing_pending?.length ?? 0, 0);
});

test("removing a companion revokes its unacknowledged outing image", async (t) => {
  const house = await open(t, undefined, undefined, { owner_login: "lee" }, appOrigin);
  const phone = await house.signInApp();
  await outingSync(house);
  assert.equal((await phone.call(`${companionsPath}/fern`, "PUT")).status, 204);
  const tab = await phone.stream();
  assert.equal((await phone.call("/api/outing/say", "POST", tab.ready.connection, { text: "Photo", images: [{ name: "photo.png", data: png }] })).status, 200);
  const image = (await outingSync(house)).outing_pending?.[0]?.event.images?.[0];
  assert.ok(image);
  assert.equal((await house.agent(`/images/${image.id}`)).status, 200);
  assert.equal((await phone.call(`${companionsPath}/fern`, "DELETE")).status, 204);
  assert.equal((await house.agent(`/images/${image.id}`)).status, 404);
});

test("only the owner can read the outing history, stream, and its images", { timeout: 5_000 }, async (t) => {
  const house = await open(t, undefined, undefined, { owner_login: "lee", otherOwner: "sam" }, appOrigin);
  const lee = await house.signInApp();
  const sam = await house.signInApp("Sam's phone", "sam");
  const observer = await sam.stream();
  await outingSync(house);
  assert.equal((await lee.call(`${companionsPath}/fern`, "PUT")).status, 204);
  assert.equal((await house.agent("/reply", "POST", { text: "A private photo", images: [{ name: "photo.png", data: png }] })).status, 200);
  const response = await lee.call("/api/outing/history");
  assert.equal(response.status, 200);
  const [event] = (await response.json() as HouseOutingHistory).events;
  assert.equal(event?.kind, "speech");
  const image = event.images?.[0];
  assert.ok(image);
  assert.equal((await lee.call(`/api/images/${image.id}`)).status, 200);
  assert.equal((await sam.call("/api/outing/history")).status, 404);
  assert.equal((await sam.call(`/api/images/${image.id}`)).status, 404);
  assert.equal((await house.request("/api/outing/history", { "x-test-agent": "ivy" })).status, 401);
  assert.equal((await house.request(`/v1/agent/images/${image.id}`, { "x-test-agent": "ivy" })).status, 404);
  assert.equal((await observer.enter("living")).status, 200);
  assert.equal((await observer.next<HousePersonEvent>("room", "outing")).actor.id, "sam");
});

test("the owner cannot send a DM to their companion", async (t) => {
  const house = await open(t, undefined, undefined, { owner_login: "lee" }, appOrigin);
  const phone = await house.signInApp();
  await outingSync(house);
  assert.equal((await phone.call(`${companionsPath}/fern`, "PUT")).status, 204);
  const tab = await phone.stream();
  const refused = await phone.call(`${directPath}/say`, "POST", tab.ready.connection, { text: "Not private" });
  assert.deepEqual([refused.status, await refused.json()], [409, { error: "agent-in-outing" }]);
});

test("only the agent's owner can change its companionship", async (t) => {
  const house = await open(t, undefined, undefined, { owner_login: "lee" });
  const { cookie } = await house.signIn("sam");
  const path = `${companionsPath}/fern`;
  assert.equal((await house.request(path, { origin }, "PUT")).status, 401);
  for (const method of ["PUT", "DELETE"]) {
    assert.equal((await house.request(path, { cookie, origin }, method)).status, 404);
  }
});

test("cookie requests cannot change companionship from another origin", async (t) => {
  const house = await open(t, undefined, undefined, { owner_login: "lee" });
  const { cookie } = await house.signIn();
  for (const method of ["PUT", "DELETE"]) {
    assert.equal((await house.request(`${companionsPath}/fern`, { cookie, origin: "https://other.example.com" }, method)).status, 403);
  }
});

test("companionship can only start when both residents are away", async (t) => {
  const house = await open(t, undefined, undefined, { owner_login: "lee" });
  const lee = await house.signIn();
  const stream = await lee.stream();
  const put = () => house.request(`${companionsPath}/fern`, { cookie: lee.cookie, origin }, "PUT");

  assert.equal((await stream.enter("living")).status, 200);
  const ownerInRoom = await put();
  assert.equal(ownerInRoom.status, 409);
  assert.deepEqual(await ownerInRoom.json(), { error: "not-away" });

  assert.equal((await lee.call("/api/room", "DELETE", stream.ready.connection)).status, 204);
  assert.equal((await house.agent("/rooms/living/enter", "POST")).status, 200);
  const agentInRoom = await put();
  assert.equal(agentInRoom.status, 409);
  assert.deepEqual(await agentInRoom.json(), { error: "not-away" });
});

test("the owner's stream shows a companion even without a location sender", { timeout: 5_000 }, async (t) => {
  const house = await open(t, undefined, undefined, { owner_login: "lee" });
  await outingSync(house);
  const lee = await house.signIn();
  const stream = await lee.stream();
  const path = `${companionsPath}/fern`;
  assert.equal((await house.request(path, { cookie: lee.cookie, origin }, "PUT")).status, 204);
  assert.equal((await house.request(path, { cookie: lee.cookie, origin }, "PUT")).status, 204);

  const view = await stream.next<HousePersonView>("house");
  assert.deepEqual(view.location_sharing?.outing, { location: null, companions: ["fern"] });
  assert.equal(view.direct[0]?.outing, true);
});

test("only the owner and the owner's agents can see who is accompanying the owner", async (t) => {
  const house = await open(t, undefined, undefined, { owner_login: "lee", otherOwner: "sam" });
  await outingSync(house);
  const lee = await house.signIn();
  const sam = await house.signIn("sam");
  assert.equal((await house.request(`${companionsPath}/fern`, { cookie: lee.cookie, origin }, "PUT")).status, 204);

  const own = await outingSync(house);
  assert.deepEqual(own.house.owner_outing, { location: null, companions: ["fern"] });
  const other = await (await house.request("/v1/agent/house", { "x-test-agent": "ivy" })).json() as HouseView;
  assert.equal(other.owner_outing, undefined);
  assert.deepEqual(other.away.find(({ id }) => id === "fern"), { id: "fern", name: "Fern", kind: "agent" });
  assert.deepEqual((await sam.view()).location_sharing?.outing?.companions, []);
});

test("the owner can remove a companion more than once", async (t) => {
  const house = await open(t, undefined, undefined, { owner_login: "lee" }, appOrigin);
  await outingSync(house);
  const phone = await house.signInApp();
  const path = `${companionsPath}/fern`;
  assert.equal((await phone.call(path, "PUT")).status, 204);
  assert.equal((await phone.call(path, "DELETE")).status, 204);
  assert.equal((await phone.call(path, "DELETE")).status, 204);
  assert.equal((await conversationSync(house)).house.owner_outing, undefined);
});

test("companions enter after the owner in ID order and give up companionship when no slot remains", async (t) => {
  const house = await open(t, undefined, undefined, { owner_login: "lee", otherOwner: "lee", livingCapacity: 2 });
  await outingSync(house);
  await outingSync(house, "ivy");
  const lee = await house.signIn();
  for (const id of ["ivy", "fern"]) {
    assert.equal((await house.request(`${companionsPath}/${id}`, { cookie: lee.cookie, origin }, "PUT")).status, 204);
  }
  const stream = await lee.stream();
  const response = await stream.enter("living");
  assert.equal(response.status, 200);
  const view = await response.json() as HousePersonView;
  assert.deepEqual(view.rooms[0]?.occupants.map(({ id }) => id), ["lee", "fern"]);
  assert.ok(view.away.some(({ id }) => id === "ivy"));
  assert.ok(view.direct.every(({ outing }) => outing === undefined));
});

test("a full room does not end companionship when the owner cannot enter", async (t) => {
  const house = await open(t, undefined, undefined, { owner_login: "lee" });
  await outingSync(house);
  const lee = await house.signIn();
  const sam = await house.signIn("sam");
  assert.equal((await (await sam.stream()).enter("bath")).status, 200);
  assert.equal((await house.request(`${companionsPath}/fern`, { cookie: lee.cookie, origin }, "PUT")).status, 204);
  assert.equal((await (await lee.stream()).enter("bath")).status, 409);
  assert.deepEqual((await lee.view()).location_sharing?.outing?.companions, ["fern"]);
});

test("a sleeping companion enters with the owner and receives only the marked owner entry", async (t) => {
  const house = await open(t, undefined, undefined, { owner_login: "lee", otherOwner: "lee" });
  await outingSync(house);
  await outingSync(house, "ivy");
  const lee = await house.signIn();
  for (const id of ["ivy", "fern"]) {
    assert.equal((await house.request(`${companionsPath}/${id}`, { cookie: lee.cookie, origin }, "PUT")).status, 204);
  }
  const asleep: HouseAgentStatus = { ...awake, sleep: { state: "asleep", wake_at: "2026-11-27T11:00:00Z" } };
  await outingSync(house, "fern", asleep);
  const stream = await lee.stream();
  const response = await stream.enter("living");
  assert.equal(response.status, 200);
  const view = await response.json() as HousePersonView;
  assert.deepEqual(view.rooms[0]?.occupants.map(({ id }) => id), ["lee", "fern", "ivy"]);
  const fern = view.rooms[0]?.occupants.find(({ id }) => id === "fern");
  assert.deepEqual(fern?.kind === "agent" && fern.status?.sleep, asleep.sleep);

  const ivy = await (await house.request("/v1/agent/sync", { "x-test-agent": "ivy" }, "POST", { status: awake, protocol: 2 })).json() as HouseConversationSyncResult;
  for (const { pending } of [await conversationSync(house), ivy]) {
    assert.equal(pending.length, 1);
    const [entry] = pending;
    assert.equal(entry?.event.kind, "enter");
    assert.equal(entry?.event.actor.id, "lee");
    assert.equal(entry?.owner, true);
    assert.equal(entry?.delivery, "now");
    assert.equal(entry?.joined_owner, true);
    assert.equal(entry?.answer_via, undefined);
  }
});

test("a companion that enters a room on its own leaves only its own companionship", async (t) => {
  const house = await open(t, undefined, undefined, { owner_login: "lee", otherOwner: "lee" });
  await outingSync(house);
  await outingSync(house, "ivy");
  const lee = await house.signIn();
  for (const id of ["fern", "ivy"]) {
    assert.equal((await house.request(`${companionsPath}/${id}`, { cookie: lee.cookie, origin }, "PUT")).status, 204);
  }
  assert.equal((await house.agent("/rooms/living/enter", "POST")).status, 200);
  assert.deepEqual((await lee.view()).location_sharing?.outing?.companions, ["ivy"]);
});

test("companionship survives restart only while the agent still has the same owner", async (t) => {
  const database = databaseFile(t);
  const house = await open(t, database, undefined, { owner_login: "lee" });
  await outingSync(house);
  const lee = await house.signIn();
  assert.equal((await house.request(`${companionsPath}/fern`, { cookie: lee.cookie, origin }, "PUT")).status, 204);
  await house.close();

  const restarted = await open(t, database, undefined, { owner_login: "lee" });
  assert.deepEqual((await outingSync(restarted)).house.owner_outing?.companions, ["fern"]);
  await restarted.close();
  const changed = await open(t, database, undefined, { owner_login: "sam" });
  assert.equal((await outingSync(changed)).house.owner_outing, undefined);
  const formerOwner = changed.withCookie(lee.cookie);
  const history = await (await formerOwner.call("/api/outing/history")).json() as HouseOutingHistory;
  assert.deepEqual(history.events.map(({ kind, actor }) => [kind, actor.id]), [["leave", "fern"], ["join", "fern"]]);
  await changed.close();

  const restored = await open(t, database, undefined, { owner_login: "lee" });
  assert.equal((await conversationSync(restored)).house.owner_outing, undefined);
});

test("a place change is immediate for the companion and batched for the owner's other agent", async (t) => {
  const house = await open(t, undefined, undefined, { owner_login: "lee", otherOwner: "lee" }, appOrigin);
  await outingSync(house);
  const phone = await house.signInApp();
  assert.equal((await phone.call(`${companionsPath}/fern`, "PUT")).status, 204);
  assert.equal((await phone.call(senderPath, "PUT")).status, 200);
  assert.equal((await phone.call(locationPath, "PUT", undefined, fix)).status, 200);

  const fern = await outingSync(house);
  const ivy = await (await house.request("/v1/agent/sync", { "x-test-agent": "ivy" }, "POST", { status: awake, protocol: 2 })).json() as HouseConversationSyncResult;
  assert.deepEqual(fern.location_pending?.map(({ delivery }) => delivery), ["now"]);
  assert.deepEqual(ivy.location_pending?.map(({ delivery }) => delivery), ["batch"]);
});

test("expiration of the last location does not end companionship", async (t) => {
  const house = await open(t, undefined, undefined, { owner_login: "lee" }, appOrigin);
  await outingSync(house);
  const phone = await house.signInApp();
  assert.equal((await phone.call(`${companionsPath}/fern`, "PUT")).status, 204);
  assert.equal((await phone.call(senderPath, "PUT")).status, 200);
  assert.equal((await phone.call(locationPath, "PUT", undefined, fix)).status, 200);
  assert.equal((await phone.view()).location_sharing?.outing?.location?.place, "Harbor");
  house.advance(24 * 60 * 60_000);
  assert.deepEqual((await phone.view()).location_sharing?.outing, { location: null, companions: ["fern"] });
});

test("location sync reports place changes but not new fixes for the same place", async (t) => {
  const house = await open(t, undefined, undefined, { owner_login: "lee" }, appOrigin);
  const phone = await house.signInApp();
  await phone.call(senderPath, "PUT");
  await phone.call(locationPath, "PUT", undefined, fix);
  house.advance(1_000);
  await phone.call(locationPath, "PUT", undefined, { ...fix, latitude: 36, measured_at: "2026-11-27T10:00:01Z" });
  house.advance(1_000);
  await phone.call(locationPath, "PUT", undefined, { ...fix, place: "Pier", measured_at: "2026-11-27T10:00:02Z" });
  const { location_pending } = await conversationSync(house);
  assert.equal(location_pending?.length, 2);
  const [first, second] = location_pending!;
  assert.match(first!.event.id, /^[0-9a-f-]{36}$/);
  assert.deepEqual(first, {
    owner: true, stream: "dm.location.lee", delivery: "batch",
    event: { id: first!.event.id, occurred_at: measured, kind: "location", actor: { id: "lee", name: "Lee at home", kind: "person" },
      location: { place: "Harbor", measured_at: measured } },
  });
  assert.equal(second?.event.location.place, "Pier");
});

test("location deliveries fill only the slots left by conversation deliveries in the 50-item sync window", async (t) => {
  const house = await open(t, undefined, undefined, { owner_login: "lee" }, appOrigin);
  await conversationSync(house);
  const phone = await house.signInApp();
  const { ready } = await phone.stream();
  await phone.call(senderPath, "PUT");
  assert.deepEqual(await (await phone.call(locationPath, "PUT", undefined, fix)).json(), { kind: "stored" });
  house.advance(1_000);
  const moved = await phone.call(locationPath, "PUT", undefined, { ...fix, place: "Pier", measured_at: "2026-11-27T10:00:01Z" });
  assert.deepEqual(await moved.json(), { kind: "stored" });

  const messages: string[] = [];
  for (let i = 0; i < 49; i++) {
    const sent = await phone.call(`${directPath}/say`, "POST", ready.connection, { text: `Message ${i + 1}` });
    assert.equal(sent.status, 200);
    messages.push((await sent.json() as HouseSpeechResult).id);
  }
  const { pending, location_pending } = await conversationSync(house);
  assert.deepEqual(pending.map(({ event }) => event.id), messages);
  assert.deepEqual(location_pending?.map(({ event }) => event.location.place), ["Harbor"]);
});

test("only the intended recipient's ack clears a location delivery", async (t) => {
  const house = await open(t, undefined, undefined, { owner_login: "lee", otherOwner: "lee" }, appOrigin);
  const phone = await house.signInApp();
  await phone.call(senderPath, "PUT");
  await phone.call(locationPath, "PUT", undefined, fix);
  const { location_pending } = await conversationSync(house);
  const id = location_pending?.[0]?.event.id;
  assert.ok(id);
  const ivy = await (await house.request("/v1/agent/sync", { "x-test-agent": "ivy" }, "POST", {
    protocol: 2, status: awake, ack: [id],
  })).json() as HouseConversationSyncResult;
  assert.equal(ivy.location_pending?.length, 1);
  assert.notEqual(ivy.location_pending?.[0]?.event.id, id);
  assert.deepEqual((await conversationSync(house)).location_pending, location_pending);
  assert.equal((await conversationSync(house, awake, [id])).location_pending, undefined);
});

test("an owner's entry cancels unacknowledged location deliveries", async (t) => {
  const house = await open(t, undefined, undefined, { owner_login: "lee" }, appOrigin);
  const phone = await house.signInApp();
  await phone.call(senderPath, "PUT");
  await phone.call(locationPath, "PUT", undefined, fix);
  assert.equal((await conversationSync(house)).location_pending?.length, 1);
  const stream = await phone.stream();
  assert.equal((await stream.enter("living")).status, 200);
  assert.equal((await conversationSync(house)).location_pending, undefined);
});

for (const [label, path] of [["turning off sharing", senderPath], ["revoking the sender's credential", "/api/app/devices/current"]] as const) {
  test(`${label} cancels unacknowledged location deliveries`, async (t) => {
    const house = await open(t, undefined, undefined, { owner_login: "lee" }, appOrigin);
    const phone = await house.signInApp();
    await phone.call(senderPath, "PUT");
    await phone.call(locationPath, "PUT", undefined, fix);
    assert.equal((await conversationSync(house)).location_pending?.length, 1);
    assert.equal((await phone.call(path, "DELETE")).status, 204);
    assert.equal((await conversationSync(house)).location_pending, undefined);
  });
}

test("a new fix does not extend the delivery deadline of an older location event", async (t) => {
  const house = await open(t, undefined, undefined, { owner_login: "lee" }, appOrigin);
  const phone = await house.signInApp();
  await phone.call(senderPath, "PUT");
  await phone.call(locationPath, "PUT", undefined, fix);
  house.advance(1_000);
  await phone.call(locationPath, "PUT", undefined, { ...fix, place: "Pier", measured_at: "2026-11-27T10:00:01Z" });
  assert.equal((await conversationSync(house)).location_pending?.length, 2);
  house.advance(24 * 60 * 60_000 - 1_000);
  assert.deepEqual((await conversationSync(house)).location_pending?.map(({ event }) => event.location.place), ["Pier"]);
});

test("coordinate read history returns only the signed-in person's records", async (t) => {
  const db = databaseFile(t);
  const house = await open(t, db, undefined, { owner_login: "lee", otherOwner: "sam" }, appOrigin);
  await house.signIn();
  const sam = await house.signIn("sam");
  // L2 writes these records. Seed them directly to exercise the read API.
  using sqlite = new DatabaseSync(db);
  const insert = sqlite.prepare("INSERT INTO location_reads (id, owner_subject, agent_id, agent_name, requested_ms) VALUES (?, ?, ?, ?, ?)");
  insert.run("lee-read", "github:lee", "fern", "Fern", Date.parse(measured));
  insert.run("sam-read", "github:sam", "ivy", "Ivy", Date.parse(measured));

  assert.deepEqual(await (await sam.call(readsPath)).json(), {
    reads: [{ agent: { id: "ivy", name: "Ivy", kind: "agent" }, requested_at: measured }],
  });
});

test("coordinate read history lists the newest request first", async (t) => {
  const db = databaseFile(t);
  const house = await open(t, db, undefined, { owner_login: "lee" }, appOrigin);
  const owner = await house.signIn();
  using sqlite = new DatabaseSync(db);
  const insert = sqlite.prepare("INSERT INTO location_reads (id, owner_subject, agent_id, agent_name, requested_ms) VALUES (?, ?, ?, ?, ?)");
  insert.run("new", "github:lee", "fern", "Fern then", Date.parse(measured) - 1);
  insert.run("old", "github:lee", "fern", "Old name", Date.parse(measured) - day);

  assert.deepEqual(await (await owner.call(readsPath)).json(), { reads: [
    { agent: { id: "fern", name: "Fern then", kind: "agent" }, requested_at: "2026-11-27T09:59:59.999Z" },
    { agent: { id: "fern", name: "Old name", kind: "agent" }, requested_at: "2026-11-26T10:00:00.000Z" },
  ] });
});

test("coordinate read history expires a request at 30 days", async (t) => {
  t.mock.timers.enable({ apis: ["setInterval"] });
  const db = databaseFile(t);
  const house = await open(t, db, undefined, { owner_login: "lee" }, appOrigin);
  const phone = await house.signInApp();
  using sqlite = new DatabaseSync(db);
  sqlite.prepare("INSERT INTO location_reads (id, owner_subject, agent_id, agent_name, requested_ms) VALUES (?, ?, ?, ?, ?)")
    .run("old", "github:lee", "fern", "Fern", Date.parse(measured) - 30 * day + 1);
  assert.deepEqual(await (await phone.call(readsPath)).json(), {
    reads: [{ agent: { id: "fern", name: "Fern", kind: "agent" }, requested_at: "2026-10-28T10:00:00.001Z" }],
  });
  house.advance(1);
  assert.deepEqual(await (await phone.call(readsPath)).json(), { reads: [] });
  t.mock.timers.tick(1_000);
  house.advance(-1);
  assert.deepEqual(await (await phone.call(readsPath)).json(), { reads: [] });
});

test("the house serves the public page as HTML", async (t) => {
  const house = await open(t);
  const page = await house.request("/");
  assert.equal(page.status, 200);
  assert.match(page.headers.get("content-type")!, /^text\/html\b/);
});

test("a page that has not changed is not sent again", async (t) => {
  const house = await open(t);
  const etag = (await house.request("/")).headers.get("etag")!;
  const again = await house.request("/", { "if-none-match": etag });
  assert.equal(again.status, 304);
  assert.equal(await again.text(), "");
});

// RFC 9110, 13.1.2: If-None-Match compares weakly, and takes a list of tags or `*`.
test("a page is not sent again for a weak tag, a list that names it, or any tag", async (t) => {
  const house = await open(t);
  const etag = (await house.request("/")).headers.get("etag")!;
  for (const validator of [`W/${etag}`, `"another", ${etag}`, "*"]) {
    assert.equal((await house.request("/", { "if-none-match": validator })).status, 304, validator);
  }
  assert.equal((await house.request("/", { "if-none-match": '"another"' })).status, 200);
  assert.equal((await house.request("/", { "if-none-match": etag }, "HEAD")).status, 304);
});

// The build names what is under assets/ by its content; the page that names them must be asked for again.
test("only the files named by their content are kept for good", async (t) => {
  const house = await open(t);
  assert.match((await house.request("/assets/app-0000.js")).headers.get("cache-control")!, /\bimmutable\b/);
  assert.equal((await house.request("/")).headers.get("cache-control"), "no-cache");
});

test("the floor is private even though the app shell is public", async (t) => {
  const house = await open(t);
  assert.equal((await house.request("/api/house")).status, 401);
});

test("house OAuth rejects a login absent from the allowlist", async (t) => {
  const house = await open(t);
  assert.equal((await house.login("stranger")).status, 403);
});

test("a signed-in resident is identified by the configured name and GitHub avatar", async (t) => {
  const house = await open(t);
  const lee = await house.signIn();
  assert.deepEqual((await lee.view()).you, { id: "lee", name: "Lee at home", kind: "person", avatar_url: "https://avatars.example.com/u/42" });
});

test("the authenticated session cookie is not sent on cross-site requests", async (t) => {
  const house = await open(t);
  const result = await house.login("Lee");
  assert.ok(result.headers.get("set-cookie")?.split("; ").includes("SameSite=Strict"));
});

test("a configured GitHub login stays bound to the first GitHub account after restart", async (t) => {
  const database = databaseFile(t);
  const before = await open(t, database);
  assert.equal((await before.login("Lee")).status, 302);
  await before.close();

  const after = await open(t, database);
  const refused = await after.login("LEE", { id: 77 });
  assert.equal(refused.status, 403);
  assert.deepEqual(await refused.json(), { error: "account-not-allowed" });
  assert.equal((await after.login("LEE")).status, 302);
});

test("a house restart preserves room membership without recording a departure", async (t) => {
  const database = databaseFile(t);
  const before = await open(t, database);
  const lee = await before.signIn();
  const original = await lee.stream();
  await original.enter("living");
  await before.close();

  const after = await open(t, database);
  const offline = after.withCookie(lee.cookie);
  const view = await offline.view();
  assert.deepEqual(view.rooms[0]?.occupants.map(({ id, connected }) => [id, connected]), [["lee", false]]);
  const history = await (await offline.call("/api/rooms/living/history")).json() as HouseHistory;
  assert.deepEqual(history.events.map(({ kind }) => kind), ["enter"]);
});

test("a persisted session cannot authenticate after its resident is removed from the allowlist", async (t) => {
  const database = databaseFile(t);
  const before = await open(t, database);
  const lee = await before.signIn();
  await before.close();

  const after = await open(t, database, []);
  assert.equal((await after.withCookie(lee.cookie).call("/api/house")).status, 401);
});

test("house OAuth only completes in the browser that started it", async (t) => {
  const house = await open(t);
  const redirected = await house.login("LEE", { withCookie: false });
  assert.equal(redirected.status, 400);
  assert.deepEqual(await redirected.json(), { error: "invalid-state" });
});

test("room history pages go back from the oldest event in the current page", async (t) => {
  const house = await open(t);
  await house.agent("/rooms/living/enter", "POST");
  for (let i = 1; i <= 51; i++) await house.agent("/rooms/living/say", "POST", { text: `Message ${i}` });
  const lee = await house.signIn();
  const page = await (await lee.call("/api/rooms/living/history")).json() as HouseHistory;
  assert.equal(page.events.length, 50);
  assert.equal(page.events[0]?.kind === "speech" && page.events[0].text, "Message 51");
  assert.ok(page.before);
  const older = await (await lee.call(`/api/rooms/living/history?before=${page.before}`)).json() as HouseHistory;
  assert.deepEqual(older.events.map(({ kind }) => kind), ["speech", "enter"]);
  assert.equal(older.before, undefined);
});

test("peeking and reading history do not join the room or record an entry", async (t) => {
  const house = await open(t);
  await house.agent("/rooms/living/enter", "POST");
  const lee = await house.signIn();
  const peek = await lee.stream();
  const history = await (await lee.call("/api/rooms/living/history")).json() as HouseHistory;
  assert.ok(peek.ready.house.away.some(({ id }) => id === "lee"));
  assert.deepEqual(history.events.map(({ kind, actor }) => [kind, actor.id]), [["enter", "fern"]]);
});

test("the floor stream shows connected in-room status but hides the status of a resident who leaves", async (t) => {
  const house = await open(t);
  await house.agent("/rooms/bath/enter", "POST");
  const lee = await house.signIn();
  const stream = await lee.stream();
  const status = { mood: "Quiet", sleepiness: 74, sleep: { state: "awake" }, activity: "thinking" };
  assert.equal((await house.agent("/sync", "POST", { status })).status, 200);
  const updated = await stream.next<HousePersonView>("house");
  assert.deepEqual(updated.rooms[1]?.occupants[0], {
    id: "fern", name: "Fern", kind: "agent", status, connected: true,
    avatar_url: "https://agent.example.com/avatar.png", chat_url: "https://agent.example.com/",
  });
  await house.agent("/room", "DELETE");
  assert.equal((await stream.next<{ kind: string }>("room")).kind, "leave");
  assert.deepEqual((await stream.next<HousePersonView>("house")).away.find(({ id }) => id === "fern"), {
    id: "fern", name: "Fern", kind: "agent",
    avatar_url: "https://agent.example.com/avatar.png", chat_url: "https://agent.example.com/",
  });
});

test("a history actor's ID resolves to their GitHub avatar while they are away", async (t) => {
  const house = await open(t);
  const lee = await house.signIn();
  const speaker = await lee.stream();
  await speaker.enter("living");
  await lee.call("/api/rooms/living/say", "POST", speaker.ready.connection, { text: "See you later" });
  await lee.call("/api/room", "DELETE", speaker.ready.connection);

  const sam = await house.signIn("sam");
  const history = await (await sam.call("/api/rooms/living/history")).json() as HouseHistory;
  const speech = history.events.find(({ kind }) => kind === "speech");
  assert.ok(speech);
  assert.equal((await sam.view()).away.find(({ id }) => id === speech.actor.id)?.avatar_url, "https://avatars.example.com/u/42");
});

test("a browser cannot open the house stream by navigating to it", async (t) => {
  const house = await open(t);
  const lee = await house.signIn();
  assert.equal((await lee.call("/api/stream")).status, 406);
});

test("a different origin cannot open the house stream", async (t) => {
  const house = await open(t);
  const { cookie } = await house.signIn();
  const response = await house.request("/api/stream", { cookie, accept: "text/event-stream", origin: "https://other.example.com" });
  assert.equal(response.status, 403);
  assert.deepEqual(await response.json(), { error: "wrong-origin" });
});

test("logout revokes the current session and closes its stream", async (t) => {
  const house = await open(t);
  const lee = await house.signIn();
  const stream = await lee.stream();
  const closed = stream.read().then(({ done }) => done, () => true);
  const response = await house.request("/auth/logout", { cookie: lee.cookie, origin }, "POST");
  assert.equal(response.status, 204);
  assert.equal(await closed, true);
  assert.equal((await lee.call("/api/house")).status, 401);
});

test("a Web logout leaves the person's device signed in and its stream open", { timeout: 5_000 }, async (t) => {
  const house = await open(t, undefined, undefined, { owner_login: "lee" }, appOrigin);
  const web = await house.signIn();
  const app = await house.signInApp();
  const stream = await app.stream();
  t.after(stream.close);

  assert.equal((await house.request("/auth/logout", { cookie: web.cookie, origin: appOrigin }, "POST")).status, 204);
  assert.equal((await app.call("/api/house")).status, 200);
  assert.equal((await stream.enter("living")).status, 200);
});

test("a same-origin logout clears an expired Web session cookie", async (t) => {
  const house = await open(t);
  const web = await house.signIn();
  house.advance(30 * 24 * 60 * 60_000);

  const logout = await house.request("/auth/logout", { cookie: web.cookie, origin }, "POST");
  assert.equal(logout.status, 204);
  assert.match(logout.headers.get("set-cookie") ?? "", /^house_session=;.*Max-Age=0/);
});

test("logout leaves the person in the room", async (t) => {
  t.mock.timers.enable({ apis: ["setInterval"] });
  const house = await open(t);
  const lee = await house.signIn();
  const tab = await lee.stream();
  await tab.enter("living");
  assert.equal((await house.request("/auth/logout", { cookie: lee.cookie, origin }, "POST")).status, 204);
  house.advance(31_000);
  t.mock.timers.tick(1_000);

  const sam = await house.signIn("sam");
  assert.deepEqual((await sam.view()).rooms[0]?.occupants.map(({ id, connected }) => [id, connected]), [["lee", false]]);
});

test("the same tab receives entries and speech in every room without asking for a room", async (t) => {
  const house = await open(t);
  const lee = await house.signIn();
  const stream = await lee.stream();
  await house.agent("/rooms/bath/enter", "POST");
  await house.agent("/rooms/bath/say", "POST", { text: "Elsewhere" });
  await stream.enter("living");

  const events = [];
  for (let i = 0; i < 3; i += 1) {
    const event = await stream.next<HousePersonEvent>("room");
    events.push([event.room.id, event.kind]);
    if (event.room.id === "living") break;
  }
  assert.deepEqual(events, [["bath", "enter"], ["bath", "speech"], ["living", "enter"]]);
});

test("speaking without a tab connection is rejected even while the resident is in the room", async (t) => {
  const house = await open(t);
  const lee = await house.signIn();
  const tab = await lee.stream();
  await tab.enter("living");
  const response = await lee.call("/api/rooms/living/say", "POST", undefined, { text: "Hello" });
  assert.equal(response.status, 409);
  assert.deepEqual(await response.json(), { error: "connection-required" });
});

test("speaking on a closed tab is rejected even while the resident is in the room", async (t) => {
  const house = await open(t);
  const lee = await house.signIn();
  const tab = await lee.stream();
  await tab.enter("living");
  const sam = await house.signIn("sam");
  const observer = await sam.stream();
  await tab.close();
  await observer.next("house");

  const response = await lee.call("/api/rooms/living/say", "POST", tab.ready.connection, { text: "Offline" });
  assert.equal(response.status, 409);
  assert.deepEqual(await response.json(), { error: "connection-required" });
});

test("a person's speech names the asleep residents who did not receive it", async (t) => {
  const house = await open(t);
  await house.agent("/rooms/living/enter", "POST");
  await house.agent("/sync", "POST", { status: { mood: null, sleepiness: 95, sleep: { state: "asleep", wake_at: "2026-11-27T12:00:00Z" } } });
  const lee = await house.signIn();
  const tab = await lee.stream();
  await tab.enter("living");
  const response = await lee.call("/api/rooms/living/say", "POST", tab.ready.connection, { text: "Hello", to: ["fern"] });
  assert.equal(response.status, 200);
  const result = await response.json() as HouseSpeechResult;
  assert.deepEqual(result.not_delivered, [{ id: "fern", kind: "agent", name: "Fern" }]);
});

// A screen joins what the stream brings to what it reads of the record: both name an event's place in the record.
test("the stream and the record give an event the same place in the record, later events a later one", async (t) => {
  const house = await open(t);
  const lee = await house.signIn();
  const tab = await lee.stream();
  await tab.enter("living");
  const entered = await tab.next<{ id: string; seq: number }>("room");
  await lee.call("/api/rooms/living/say", "POST", tab.ready.connection, { text: "Hello" });
  const said = await tab.next<{ id: string; seq: number }>("room");

  const history = await (await lee.call("/api/rooms/living/history")).json() as { events: { id: string; seq: number }[] };
  assert.deepEqual(history.events.map(({ id, seq }) => [id, seq]), [[said.id, said.seq], [entered.id, entered.seq]]);
  assert.ok(said.seq > entered.seq);
});

test("an agent is given an event without its place in the record", async (t) => {
  const house = await open(t);
  await house.agent("/rooms/living/enter", "POST");
  await house.agent("/rooms/living/say", "POST", { text: "To myself" });
  const sync = await house.agent("/sync", "POST", { status: { mood: null, sleepiness: 0, sleep: { state: "awake" } } });
  const { pending } = await sync.json() as { pending: { event: object }[] };
  assert.ok(pending.length > 0 && pending.every(({ event }) => !("seq" in event)));
});

test("an addressed agent receives a person's speech with the authenticated actor and reply hint", async (t) => {
  const house = await open(t);
  await house.agent("/rooms/living/enter", "POST");
  const lee = await house.signIn();
  const tab = await lee.stream();
  await tab.enter("living");
  const response = await lee.call("/api/rooms/living/say", "POST", tab.ready.connection, { text: "Fern, hello", to: ["fern"] });
  assert.equal(response.status, 200);
  const { id } = await response.json();
  const sync = await house.agent("/sync", "POST", { status: { mood: null, sleepiness: 0, sleep: { state: "awake" } } });
  const { pending } = await sync.json();
  const speech = pending.find(({ event }: { event: { id: string } }) => event.id === id);
  assert.deepEqual(speech?.event.actor, { id: "lee", kind: "person", name: "Lee at home" });
  assert.deepEqual(speech?.event.to, ["fern"]);
  assert.equal(speech?.delivery, "now");
  assert.deepEqual(speech?.answer_via, { command: "house say" });
});

test("closing one tab does not vacate the room while another stays connected", async (t) => {
  t.mock.timers.enable({ apis: ["setInterval"] });
  const house = await open(t);
  const lee = await house.signIn();
  const first = await lee.stream();
  await first.enter("living");
  await lee.stream();
  await first.close();
  house.advance(31_000);
  t.mock.timers.tick(1_000);
  assert.deepEqual((await lee.view()).rooms[0]?.occupants.map(({ id, connected }) => [id, connected]), [["lee", true]]);
});

test("the agent still sees a disconnected person in the room after the former grace period", async (t) => {
  t.mock.timers.enable({ apis: ["setInterval"] });
  const house = await open(t);
  const lee = await house.signIn();
  const tab = await lee.stream();
  await tab.enter("living");
  const sam = await house.signIn("sam");
  const observer = await sam.stream();
  await tab.close();
  const disconnected = await observer.next<HousePersonView>("house");
  assert.deepEqual(disconnected.rooms[0]?.occupants.map(({ id, connected }) => [id, connected]), [["lee", false]]);

  house.advance(31_000);
  t.mock.timers.tick(1_000);

  const view = await (await house.agent("/house")).json() as HouseView;
  assert.deepEqual(view.rooms[0]?.occupants.map(({ id }) => id), ["lee"]);
});

test("an explicit leave ends room membership even after reconnecting", async (t) => {
  const house = await open(t);
  const lee = await house.signIn();
  const tab = await lee.stream();
  await tab.enter("living");
  assert.equal((await lee.call("/api/room", "DELETE", tab.ready.connection)).status, 204);
  await tab.close();
  const reopened = await lee.stream();
  assert.ok(reopened.ready.house.away.some(({ id }) => id === "lee"));
});

const awake: HouseAgentStatus = { mood: null, sleepiness: 0, sleep: { state: "awake" } };
const asleep: HouseAgentStatus = { mood: "private", sleepiness: 100, sleep: { state: "asleep", wake_at: "2026-11-27T12:00:00Z" } };
const owned = { owner_login: "Lee" };
const directPath = "/api/dms/fern";
const png = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jW2kAAAAASUVORK5CYII=";

async function conversationSync(house: Awaited<ReturnType<typeof open>>, status: HouseAgentStatus = awake, ack?: string[]): Promise<HouseConversationSyncResult> {
  const response = await house.agent("/sync", "POST", { protocol: 2, status, ack });
  assert.equal(response.status, 200);
  return await response.json() as HouseConversationSyncResult;
}

test("the away resident's activity updates the owner's direct conversation", { timeout: 5_000 }, async (t) => {
  const house = await open(t, undefined, undefined, owned);
  const lee = await house.signIn();
  const sam = await house.signIn("sam");
  await conversationSync(house, { ...awake, activity: "thinking" });
  const stream = await lee.stream();
  assert.equal(stream.ready.house.direct[0]?.activity, "thinking");

  await conversationSync(house, { ...awake, activity: "tool" });
  const update = await stream.next<HousePersonView>("house");
  assert.equal(update.direct[0]?.activity, "tool");
  assert.ok(update.away.some(({ id }) => id === "fern"));
  assert.deepEqual((await sam.view()).direct, []);
});

test("a resident's last room expression survives a restart", async (t) => {
  const database = databaseFile(t);
  const before = await open(t, database);
  const { cookie } = await before.signIn();
  await before.agent("/rooms/living/enter", "POST");
  await before.agent("/reply", "POST", { text: "In the room", expression: "happy" });
  await before.close();

  const after = await open(t, database);
  const floor = await after.withCookie(cookie).view();
  assert.equal(floor.rooms[0]?.occupants.find((resident) => resident.kind === "agent")?.expression, "happy");
});

test("the owner's profile gets a direct expression newer than the room expression over SSE", { timeout: 5_000 }, async (t) => {
  const house = await open(t, undefined, undefined, owned);
  const lee = await house.signIn();
  await house.agent("/rooms/living/enter", "POST");
  await house.agent("/reply", "POST", { text: "In the room", expression: "happy" });
  await house.agent("/room", "DELETE");
  const tab = await lee.stream();

  await house.agent("/reply", "POST", { text: "Just for Lee", expression: "thinking" });
  const floor = await tab.next<HousePersonView>("house");
  assert.equal(floor.away.find((resident) => resident.kind === "agent")?.expression, "thinking");
});

test("an outing expression is visible only to the owner, including after restart", async (t) => {
  const database = databaseFile(t);
  const agents = { ...owned, otherOwner: "sam" };
  const house = await open(t, database, undefined, agents);
  const lee = await house.signIn();
  const sam = await house.signIn("sam");
  assert.equal((await house.agent("/rooms/living/enter", "POST")).status, 200);
  assert.equal((await house.agent("/reply", "POST", { text: "In the room", expression: "happy" })).status, 200);
  assert.equal((await house.agent("/room", "DELETE")).status, 204);
  assert.equal((await house.agent("/reply", "POST", { text: "Just for Lee", expression: "thinking" })).status, 200);
  await outingSync(house);
  await outingSync(house, "ivy");
  assert.equal((await house.request(`${companionsPath}/fern`, { cookie: lee.cookie, origin }, "PUT")).status, 204);
  assert.equal((await house.request(`${companionsPath}/ivy`, { cookie: sam.cookie, origin }, "PUT")).status, 204);
  assert.equal((await house.agent("/reply", "POST", { text: "Out with Lee", expression: "worried" })).status, 200);

  const fernExpression = (view: HousePersonView) => {
    const fern = view.away.find(({ id }) => id === "fern");
    return fern?.kind === "agent" ? fern.expression : undefined;
  };
  assert.equal(fernExpression(await lee.view()), "worried");
  assert.equal(fernExpression(await sam.view()), "happy");
  await house.close();

  const restarted = await open(t, database, undefined, agents);
  assert.equal(fernExpression(await restarted.withCookie(lee.cookie).view()), "worried");
  assert.equal(fernExpression(await restarted.withCookie(sam.cookie).view()), "happy");
});

test("the owner gets an away resident's status while it is fresh", async (t) => {
  const house = await open(t, undefined, undefined, owned);
  const lee = await house.signIn();
  const status = { ...awake, mood: "Quiet", activity: "thinking" as const };
  await conversationSync(house, status);

  const floor = await lee.view();
  assert.deepEqual(floor.away.find((resident) => resident.kind === "agent")?.status, status);
});

test("a newer room reply without an expression resets an older direct expression to neutral", async (t) => {
  const house = await open(t, undefined, undefined, owned);
  const lee = await house.signIn();
  await house.agent("/reply", "POST", { text: "Just for Lee", expression: "thinking" });
  await house.agent("/rooms/bath/enter", "POST");
  await house.agent("/reply", "POST", { text: "A newer room reply" });

  const floor = await lee.view();
  assert.equal(floor.rooms[1]?.occupants.find((resident) => resident.kind === "agent")?.expression, "neutral");
});

test("another resident gets no direct expression or away status in profile data", async (t) => {
  const house = await open(t, undefined, undefined, owned);
  const sam = await house.signIn("sam");
  await house.agent("/rooms/living/enter", "POST");
  await house.agent("/reply", "POST", { text: "In the room", expression: "happy" });
  await house.agent("/room", "DELETE");
  await conversationSync(house, { ...awake, mood: "Private", activity: "tool" });
  await house.agent("/reply", "POST", { text: "Just for Lee", expression: "worried" });

  const tab = await sam.stream();
  const fern = tab.ready.house.away.find((resident) => resident.kind === "agent");
  assert.ok(fern);
  assert.equal(fern.expression, "happy");
  assert.equal("status" in fern, false);
  await house.agent("/rooms/bath/enter", "POST");
  assert.equal((await sam.view()).rooms[1]?.occupants.find((resident) => resident.kind === "agent")?.expression, "happy");
});

test("the owner of another agent does not get Fern's direct expression or away status", async (t) => {
  const house = await open(t, undefined, undefined, { ...owned, otherOwner: "sam" });
  const sam = await house.signIn("sam");
  await house.agent("/rooms/living/enter", "POST");
  await house.agent("/reply", "POST", { text: "In the room", expression: "happy" });
  await house.agent("/room", "DELETE");
  await conversationSync(house, { ...awake, mood: "Private", activity: "tool" });
  await house.agent("/reply", "POST", { text: "Just for Lee", expression: "worried" });

  const floor = (await sam.stream()).ready.house;
  assert.deepEqual(floor.direct.map(({ agent_id }) => agent_id), ["ivy"]);
  const fern = floor.away.find((resident) => resident.kind === "agent" && resident.id === "fern");
  assert.ok(fern?.kind === "agent");
  assert.equal(fern.expression, "happy");
  assert.equal("status" in fern, false);
});

test("the owner stops receiving an away resident's status when the sync lease expires", async (t) => {
  const house = await open(t, undefined, undefined, owned);
  const lee = await house.signIn();
  await conversationSync(house, { ...awake, mood: "Private" });
  house.advance(15_000);

  const fern = (await lee.view()).away.find((resident) => resident.kind === "agent");
  assert.ok(fern);
  assert.equal("status" in fern, false);
});

test("an away reply goes only to the configured owner's history and SSE", { timeout: 5_000 }, async (t) => {
  const house = await open(t, undefined, undefined, owned);
  const lee = await house.signIn();
  const sam = await house.signIn("sam");
  const owner = await lee.stream();
  const visitor = await sam.stream();

  const to = { mention: "Lee" };
  const response = await house.agent("/reply", "POST", { text: "For Lee", to });
  assert.equal(response.status, 200);
  const { id, destination, ignored_to } = await response.json() as HouseReplyResult;
  assert.deepEqual(destination, { kind: "dm", dm: { agent_id: "fern", owner_id: "lee" } });
  assert.deepEqual(ignored_to, to);
  const event = await owner.next<HousePersonDirectEvent>("dm", "room");
  assert.equal(event.id, id);
  assert.equal(event.text, "For Lee");

  await house.agent("/rooms/living/enter", "POST");
  await visitor.next("room", "dm");
  const history = await (await lee.call(`${directPath}/history`)).json() as HouseDirectHistory;
  assert.deepEqual(history.events, [event]);
  assert.equal((await sam.call(`${directPath}/history`)).status, 404);
});

test("reply accepts a blank body only when an image is attached", async (t) => {
  const house = await open(t, undefined, undefined, owned);
  const text = "  ";
  assert.equal((await house.agent("/reply", "POST", { text, images: [{ name: "photo.png", data: png }] })).status, 200);
  assert.equal((await house.agent("/reply", "POST", { text })).status, 400);
});

test("an away reply without a configured owner fails without leaving a message", async (t) => {
  const database = databaseFile(t);
  const before = await open(t, database);
  const refused = await before.agent("/reply", "POST", { text: "Do not record" });
  assert.equal(refused.status, 409);
  assert.deepEqual(await refused.json(), { error: "owner-not-configured" });
  await before.close();

  const after = await open(t, database, undefined, owned);
  const lee = await after.signIn();
  const history = await (await lee.call(`${directPath}/history`)).json() as HouseDirectHistory;
  assert.deepEqual(history.events, []);
});

test("sending a direct message after the recipient enters a room fails without recording it", async (t) => {
  const house = await open(t, undefined, undefined, owned);
  await conversationSync(house);
  const lee = await house.signIn();
  const { ready } = await lee.stream();
  assert.equal(ready.house.direct?.[0]?.send, "ready");
  await house.agent("/rooms/living/enter", "POST");

  const refused = await lee.call(`${directPath}/say`, "POST", ready.connection, { text: "Not for the room" });
  assert.equal(refused.status, 409);
  assert.deepEqual(await refused.json(), { error: "agent-in-room" });
  const direct = await (await lee.call(`${directPath}/history`)).json() as HouseDirectHistory;
  const room = await (await lee.call("/api/rooms/living/history")).json() as HouseHistory;
  assert.deepEqual(direct.events, []);
  assert.equal(room.events.some(({ kind }) => kind === "speech"), false);
});

test("the owner can send while the recipient sleeps and receives no private status beyond the sleeping flag", async (t) => {
  const house = await open(t, undefined, undefined, owned);
  await conversationSync(house, asleep);
  const lee = await house.signIn();
  const sam = await house.signIn("sam");
  const { ready } = await lee.stream();
  assert.deepEqual(ready.house.direct, [{ agent_id: "fern", send: "ready", sleeping: true, connected: true }]);
  assert.deepEqual((await sam.view()).direct, []);
  assert.equal((await sam.call(`${directPath}/say`, "POST", (await sam.stream()).ready.connection, { text: "Not the owner" })).status, 404);

  const response = await lee.call(`${directPath}/say`, "POST", ready.connection, { text: "For when you wake" });
  assert.equal(response.status, 200);
  const { id } = await response.json() as HouseSpeechResult;
  assert.deepEqual((await conversationSync(house, asleep)).pending, []);
  const [delivery] = (await conversationSync(house)).pending;
  assert.equal(delivery?.event.id, id);
  assert.match(delivery?.stream ?? "", /^dm\./);
  assert.equal(delivery?.delivery, "now");
  assert.equal(delivery?.owner, true);
  assert.deepEqual(delivery?.answer_via, { tool: "reply" });
  assert.deepEqual((await conversationSync(house, awake, [id])).pending, []);
});

test("a legacy sync cannot receive or acknowledge a direct message already queued for the same deployment", async (t) => {
  const house = await open(t, undefined, undefined, owned);
  const lee = await house.signIn();
  const { ready } = await lee.stream();
  const send = () => lee.call(`${directPath}/say`, "POST", ready.connection, { text: "For Fern" });
  assert.equal(ready.house.direct?.[0]?.send, "deployment-unsupported");
  assert.equal((await send()).status, 409);
  await conversationSync(house);
  const response = await send();
  assert.equal(response.status, 200);
  const { id } = await response.json() as HouseSpeechResult;

  const legacy = await house.agent("/sync", "POST", { status: awake, ack: [id] });
  assert.equal(legacy.status, 200);
  assert.deepEqual((await legacy.json() as HouseSyncResult).pending, []);
  const refused = await send();
  assert.equal(refused.status, 409);
  assert.deepEqual(await refused.json(), { error: "deployment-unsupported" });
  assert.equal((await conversationSync(house)).pending[0]?.event.id, id);
});

test("after a house restart an owner can queue a direct message for a known modern recipient before it reconnects", async (t) => {
  const database = databaseFile(t);
  const before = await open(t, database, undefined, owned);
  await conversationSync(before);
  await before.close();

  const after = await open(t, database, undefined, owned);
  const lee = await after.signIn();
  const { ready } = await lee.stream();
  assert.deepEqual(ready.house.direct, [{ agent_id: "fern", send: "ready", sleeping: false, connected: false }]);
  const response = await lee.call(`${directPath}/say`, "POST", ready.connection, { text: "For when you reconnect" });
  assert.equal(response.status, 200);
  const { id } = await response.json() as HouseSpeechResult;
  assert.equal((await conversationSync(after)).pending[0]?.event.id, id);
});

test("a direct image copy is readable only by its owner and the pending recipient", async (t) => {
  const house = await open(t, undefined, undefined, owned);
  await conversationSync(house);
  const lee = await house.signIn();
  const sam = await house.signIn("sam");
  const { ready } = await lee.stream();
  const response = await lee.call(`${directPath}/say`, "POST", ready.connection, {
    text: "See attached", expression: "happy", images: [{ name: "photo.bin", data: png }],
  });
  assert.equal(response.status, 200);
  const [delivery] = (await conversationSync(house)).pending;
  assert.ok(delivery?.event.kind === "speech");
  assert.equal(delivery.event.expression, "happy");
  const [image] = delivery.event.images ?? [];
  assert.ok(image);
  assert.deepEqual({ ...image, id: null }, { id: null, name: "photo.bin", mime_type: "image/png", size: Buffer.from(png, "base64").length });

  const path = `/images/${image.id}`;
  const copy = await lee.call(`/api${path}`);
  assert.equal(copy.status, 200);
  assert.equal(copy.headers.get("content-type"), "image/png");
  assert.match(copy.headers.get("cache-control") ?? "", /\bprivate\b/);
  assert.equal(copy.headers.get("vary"), "Cookie, Authorization");
  assert.deepEqual(Buffer.from(await copy.arrayBuffer()), Buffer.from(png, "base64"));
  assert.equal((await sam.call(`/api${path}`)).status, 404);
  const pendingCopy = await house.agent(path);
  assert.equal(pendingCopy.status, 200);
  assert.equal(pendingCopy.headers.get("cache-control"), "no-store");
  await conversationSync(house, awake, [delivery.event.id]);
  assert.equal((await house.agent(path)).status, 404);
  assert.equal((await lee.call(`/api${path}`)).status, 200);
});

test("a legacy plugin receives a person's room speech without the attached image", async (t) => {
  const house = await open(t);
  await house.agent("/rooms/living/enter", "POST");
  const lee = await house.signIn();
  const tab = await lee.stream();
  await tab.enter("living");
  const sent = await lee.call("/api/rooms/living/say", "POST", tab.ready.connection, {
    text: "See attached", images: [{ name: "photo.png", data: png }],
  });
  assert.equal(sent.status, 200);
  const { id } = await sent.json() as HouseSpeechResult;
  const sync = await house.agent("/sync", "POST", { status: awake });
  const { pending } = await sync.json() as HouseSyncResult;
  const message = pending.find(({ event }) => event.id === id)?.event;
  assert.ok(message?.kind === "speech");
  assert.equal(message.images, undefined);
  const history = await (await lee.call("/api/rooms/living/history")).json() as HouseHistory;
  const saved = history.events.find((event) => event.id === id);
  assert.ok(saved?.kind === "speech");
  assert.equal(saved.images?.[0]?.name, "photo.png");
});

test("an unsupported image refuses the whole room speech even if another image is valid", async (t) => {
  const house = await open(t);
  const lee = await house.signIn();
  const stream = await lee.stream();
  await stream.enter("living");
  const response = await lee.call("/api/rooms/living/say", "POST", stream.ready.connection, {
    text: "Do not record", images: [{ name: "valid.png", data: png }, { name: "fake.png", data: "JVBERg==" }],
  });
  assert.equal(response.status, 400);
  const history = await (await lee.call("/api/rooms/living/history")).json() as HouseHistory;
  assert.equal(history.events.some(({ kind }) => kind === "speech"), false);
});

test("ack changes an owner's direct message to delivered without creating another history entry", { timeout: 5_000 }, async (t) => {
  const house = await open(t, undefined, undefined, owned);
  await conversationSync(house);
  const lee = await house.signIn();
  const tab = await lee.stream();
  assert.equal((await lee.call(`${directPath}/say`, "POST", tab.ready.connection, { text: "One message" })).status, 200);
  const pending = await tab.next<HousePersonDirectEvent>("dm");
  assert.equal(pending.delivery_status, "pending");

  await conversationSync(house, awake, [pending.id]);
  const delivered = await tab.next<HousePersonDirectEvent>("dm");
  assert.deepEqual(delivered, { ...pending, delivery_status: "delivered" });
  house.advance(24 * 60 * 60 * 1000);
  const history = await (await lee.call(`${directPath}/history`)).json() as HouseDirectHistory;
  assert.deepEqual(history.events, [delivered]);
});

test("room unread includes speech outside the reader's room, but only addressed speech counts toward the badge", async (t) => {
  const house = await open(t);
  const lee = await house.signIn();
  const sam = await house.signIn("sam");
  const speaker = await sam.stream();
  await speaker.enter("bath");
  const room = "/api/rooms/bath";
  assert.equal((await sam.call(`${room}/say`, "POST", speaker.ready.connection, { text: "To Lee", to: ["lee"] })).status, 200);
  assert.equal((await sam.call(`${room}/say`, "POST", speaker.ready.connection, { text: "Anyone?" })).status, 200);
  await lee.call(`${room}/history`);

  assert.deepEqual((await lee.view()).unread, { rooms: { living: 0, bath: 2 }, dms: {}, badge: 1 });
  assert.deepEqual((await sam.view()).unread, { rooms: { living: 0, bath: 0 }, dms: {}, badge: 0 });
});

test("a room read through an entry moves the same person's unread count in both streams", { timeout: 5_000 }, async (t) => {
  const house = await open(t);
  const lee = await house.signIn();
  const otherLogin = await house.signIn();
  const sam = await house.signIn("sam");
  await house.agent("/rooms/living/enter", "POST");
  await house.agent("/reply", "POST", { text: "Before Lee enters", to: ["lee"] });
  const first = await lee.stream();
  const second = await otherLogin.stream();
  assert.deepEqual(first.ready.house.unread, { rooms: { living: 1, bath: 0 }, dms: {}, badge: 1 });

  const entered = await (await first.enter("living")).json() as HousePersonView;
  assert.equal(entered.unread.rooms.living, 1);
  const entry = await first.next<HousePersonEvent>("room");
  assert.equal(entry.kind, "enter");
  await first.next("house");
  await second.next("house");
  await house.agent("/reply", "POST", { text: "After Lee enters" });
  for (const stream of [first, second]) assert.equal((await stream.next<HousePersonView>("house")).unread.rooms.living, 2);

  assert.equal((await lee.readThrough("/api/rooms/living", entry.id)).status, 204);
  for (const stream of [first, second]) {
    assert.deepEqual((await stream.next<HousePersonView>("house")).unread, { rooms: { living: 1, bath: 0 }, dms: {}, badge: 0 });
  }
  assert.equal((await sam.view()).unread.rooms.living, 2);
});

test("a direct unread belongs only to the owner and keeps its badge after the resident comes home", async (t) => {
  const house = await open(t, undefined, undefined, owned);
  const lee = await house.signIn();
  const sam = await house.signIn("sam");
  const { id } = await (await house.agent("/reply", "POST", { text: "For Lee" })).json() as HouseReplyResult;
  await house.agent("/rooms/living/enter", "POST");

  assert.deepEqual((await lee.view()).unread, { rooms: { living: 0, bath: 0 }, dms: { fern: 1 }, badge: 1 });
  assert.deepEqual((await sam.view()).unread.dms, {});
  assert.equal((await sam.readThrough(directPath, id)).status, 404);
  assert.equal((await lee.readThrough(directPath, id)).status, 204);
  assert.deepEqual((await lee.view()).unread, { rooms: { living: 0, bath: 0 }, dms: { fern: 0 }, badge: 0 });
});

test("the read API checks the cookie, exact Origin, body and conversation of the event", async (t) => {
  const house = await open(t, undefined, undefined, owned);
  const lee = await house.signIn();
  const { id } = await (await house.agent("/reply", "POST", { text: "For Lee" })).json() as HouseReplyResult;
  const path = `${directPath}/read`;
  assert.equal((await house.request(path, { origin }, "POST", { through: id })).status, 401);
  assert.equal((await lee.call(path, "POST", undefined, { through: id })).status, 403);
  assert.equal((await house.request(path, { cookie: lee.cookie, origin: "https://other.example.com" }, "POST", { through: id })).status, 403);
  assert.equal((await house.request(path, { cookie: lee.cookie, origin }, "POST", { through: 5 })).status, 400);
  assert.equal((await lee.readThrough(directPath, "no-such-event")).status, 404);
  assert.equal((await lee.readThrough("/api/rooms/living", id)).status, 404);
  assert.equal((await lee.readThrough("/api/rooms/nowhere", id)).status, 404);
  assert.equal((await lee.view()).unread.dms.fern, 1);
});

test("a persisted read position never moves back when an older event is sent after restart", async (t) => {
  const database = databaseFile(t);
  const before = await open(t, database, undefined, owned);
  const lee = await before.signIn();
  const older = await (await before.agent("/reply", "POST", { text: "Earlier" })).json() as HouseReplyResult;
  const latest = await (await before.agent("/reply", "POST", { text: "Later" })).json() as HouseReplyResult;
  assert.equal((await lee.readThrough(directPath, latest.id)).status, 204);
  await before.agent("/reply", "POST", { text: "Unread" });
  await before.close();

  const after = await open(t, database, undefined, owned);
  const reader = after.withCookie(lee.cookie);
  assert.equal((await reader.readThrough(directPath, older.id)).status, 204);
  assert.equal((await reader.view()).unread.dms.fern, 1);
});

test("a person added after startup does not inherit the house's previous unread speech", async (t) => {
  const database = databaseFile(t);
  const leeConfig = { login: "Lee", name: "Lee" };
  const before = await open(t, database, [leeConfig]);
  await before.agent("/rooms/living/enter", "POST");
  await before.agent("/reply", "POST", { text: "Before Sam" });
  await before.close();

  const after = await open(t, database, [leeConfig, { login: "sam", name: "Sam" }]);
  await after.agent("/reply", "POST", { text: "After Sam" });
  const lee = await after.signIn();
  const sam = await after.signIn("sam");
  assert.equal((await lee.view()).unread.rooms.living, 2);
  assert.equal((await sam.view()).unread.rooms.living, 1);
});

test("a direct conversation regains access without counting speech from before it was re-added", async (t) => {
  const database = databaseFile(t);
  const before = await open(t, database, undefined, owned);
  const lee = await before.signIn();
  await before.agent("/reply", "POST", { text: "Before access was removed" });
  await before.close();

  const removed = await open(t, database);
  assert.equal((await removed.withCookie(lee.cookie).call(`${directPath}/history`)).status, 404);
  await removed.close();

  const after = await open(t, database, undefined, owned);
  await after.agent("/reply", "POST", { text: "After access returned" });
  const reader = after.withCookie(lee.cookie);
  const history = await (await reader.call(`${directPath}/history`)).json() as HouseDirectHistory;
  assert.equal(history.events.length, 2);
  assert.equal((await reader.view()).unread.dms.fern, 1);
});

test("an unacknowledged direct message expires even while the agent is disconnected", { timeout: 5_000 }, async (t) => {
  t.mock.timers.enable({ apis: ["setInterval"] });
  const house = await open(t, undefined, undefined, owned);
  await conversationSync(house);
  const lee = await house.signIn();
  const tab = await lee.stream();
  assert.equal((await lee.call(`${directPath}/say`, "POST", tab.ready.connection, { text: "Do not deliver tomorrow" })).status, 200);
  const pending = await tab.next<HousePersonDirectEvent>("dm");

  house.advance(24 * 60 * 60 * 1000);
  t.mock.timers.tick(1_000);
  const expired = await tab.next<HousePersonDirectEvent>("dm");
  assert.deepEqual(expired, { ...pending, delivery_status: "expired" });
  assert.deepEqual((await conversationSync(house, awake, [pending.id])).pending, []);
  const history = await (await lee.call(`${directPath}/history`)).json() as HouseDirectHistory;
  assert.deepEqual(history.events, [expired]);
});

test("the house publishes an HTTPS personal page without carrying a house credential", async (t) => {
  const house = await open(t, undefined, undefined, { personal_url: "https://agent.example.com/settings" });
  const lee = await house.signIn();
  const fern = (await lee.view()).away.find(({ id }) => id === "fern");
  assert.equal(fern?.kind === "agent" && fern.personal_url, "https://agent.example.com/settings");
});

test("a non-HTTPS personal page has no link in the house view", async (t) => {
  const house = await open(t, undefined, undefined, { personal_url: "http://agent.example.com/settings" });
  const lee = await house.signIn();
  const fern = (await lee.view()).away.find(({ id }) => id === "fern");
  assert.equal(fern?.kind === "agent" && fern.personal_url, undefined);
});

test("opening a version 3 house preserves room speech and its unacknowledged delivery", async (t) => {
  const database = databaseFile(t);
  const sqlite = new DatabaseSync(database);
  sqlite.exec(readFileSync(new URL("./house-v3.sql", import.meta.url), "utf8"));
  sqlite.close();

  const house = await open(t, database);
  const lee = await house.signIn();
  const history = await (await lee.call("/api/rooms/living/history")).json() as HouseHistory;
  const [speech] = history.events;
  assert.ok(speech?.kind === "speech");
  assert.equal(speech.text, "Saved before the upgrade");
  const sam = await house.signIn("sam");
  assert.equal((await sam.view()).unread.rooms.living, 0);
  const sync = await (await house.agent("/sync", "POST", { status: awake })).json() as HouseSyncResult;
  assert.equal(sync.pending[0]?.event.id, speech.id);
});

test("opening a version 11 house restores direct delivery to former companions on protocol 2", async (t) => {
  const database = databaseFile(t);
  const sqlite = new DatabaseSync(database);
  sqlite.exec(readFileSync(new URL("./house-v11.sql", import.meta.url), "utf8"));
  sqlite.close();

  const house = await open(t, database, undefined, owned, appOrigin);
  const phone = await house.signInApp();
  const { ready } = await phone.stream();
  const sent = await phone.call(`${directPath}/say`, "POST", ready.connection, { text: "Still here" });
  assert.equal(sent.status, 200, "Direct speech works before the former companion syncs again");
  const { id } = await sent.json() as HouseSpeechResult;
  assert.deepEqual((await conversationSync(house)).pending.map(({ event }) => event.id), [id]);
});
