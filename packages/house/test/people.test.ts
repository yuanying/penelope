import assert from "node:assert/strict";
import { createDecipheriv, createECDH, createHash, generateKeyPairSync, hkdfSync } from "node:crypto";
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test, type TestContext } from "node:test";

import type {
  HouseAgentStatus, HouseAppDevicesResponse, HouseCamera, HouseConversationSyncResult, HouseDelivery, HouseStock, HouseStockUpload, HouseDirectMessageResult, HouseDirectHistory, HouseHistory,
  HouseLocationSender, HouseLocationUpload, HouseOutfitChange, HouseOutfitEvent, HouseOutingHistory,
  HouseOwnerStock, HousePersonDirectEvent, HousePersonEvent, HousePersonOutingEvent, HousePersonStatus, HousePersonView, HouseReplyResult,
  HouseReactionUpdate, HouseSpeechResult, HouseStockOrder, HouseStockOrderDraft, HouseStockProgress, HouseStreamReady, HouseView, HousePersonWidget, WardrobeView,
} from "@penelope/contract";
import type { SenderCheck } from "@penelope/service-account-auth";

import { parseConfig } from "../src/config.ts";
import type { ApnsRequest, ApnsResponse } from "../src/apns.ts";
import { People } from "../src/people.ts";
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

async function open(t: TestContext, database = ":memory:", people = [{ login: "Lee", name: "Lee at home" }, { login: "sam", name: "Sam" }], { otherOwner, livingCapacity, allowedResidents, stockLimit, relay, ...agentSettings }: { relay?: typeof fetch; owner_login?: string; initial_resident?: boolean; personal_url?: string; otherOwner?: string; livingCapacity?: number; allowedResidents?: string[]; stockLimit?: number } = {}, publicUrl = origin,
  push?: { config: unknown; send: (request: ApnsRequest) => Promise<ApnsResponse> }) {
  let now = Date.parse("2026-11-27T10:00:00Z");
  const config = parseConfig({
    name: "Example house", database, listen: { host: "127.0.0.1", port: 0 },
    rooms: [
      { id: "living", name: "Living", description: "A place to talk", capacity: livingCapacity ?? null, allowed_residents: allowedResidents, mcp_servers: relay ? ["calendar"] : undefined },
      { id: "bath", name: "Bath", description: "One at a time", capacity: 1 },
    ],
    agents: [{
      id: "fern", name: "Fern", service_account: "example/fern", avatar_url: "https://agent.example.com/avatar.png",
      ...agentSettings,
    }, ...(otherOwner === undefined ? [] : [{ id: "ivy", name: "Ivy", service_account: "example/ivy", owner_login: otherOwner }])],
    people,
    ...(push ? { apns: push.config } : {}),
    mcp: relay && {
      relay: { url: "https://relay.example.com", token_file: new URL("./oauth-secret.txt", import.meta.url).pathname },
      servers: [{ id: "calendar", tools: [{ name: "create" }] }],
    },
    stock: { dir: `${database === ":memory:" ? databaseFile(t) : database}.stock`, max_bytes_per_agent: stockLimit },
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
  const server = await startHouse(config, { checks: [check], now: () => now, github, relay, log: () => {}, ...(push ? { apnsSend: push.send } : {}) });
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

const approval = {
  id: "5d62ec7e-79cf-4623-b45a-d723448c04ab", source: { kind: "house-tool", name: "Calendar", asker: "Example" },
  requested_at: "2026-11-27T09:59:00Z", expires_at: "2026-12-04T09:59:00Z", title: "Book club", summary: "Friday",
  question: "Send invitations?", fields: [{ label: "Guest", value: "lee@example.com" }], effect: "Sends an invitation.",
  choices: ["once", "deny"], always: { unavailable: "Ask every time." },
};
const approvalPath = `/api/approvals/${approval.id}`;
const relayPath = `https://relay.example.com/v1/servers/calendar/approvals/${approval.id}`;
const ask = () => Response.json(approval, { status: 202 });

async function callCalendar(house: Awaited<ReturnType<typeof open>>) {
  assert.equal((await house.agent("/rooms/living/enter", "POST")).status, 200);
  const response = await house.agent("/mcp", "POST", {
    jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "calendar__create", arguments: { day: "Friday" } },
  });
  return (await response.json()).result;
}

const accessRequest = {
  origin: "access", answer: "elsewhere", agent: "fern-deployment", id: "request-1",
  title: "ssh: node-a", requested_at: approval.requested_at, expires_at: approval.expires_at,
  status: "pending", fields: [{ label: "Reason", value: "repair", claimed: true }],
};
const accessPath = "/api/approvals/access.fern.request-1";
const emptyAccess = { pending: [], history: [], unavailable: [] };

test("only the sender's owner can see an access request, even when the deployment name differs", async t => {
  const house = await open(t, undefined, undefined, { owner_login: "lee", otherOwner: "sam" });
  const lee = await house.signIn();
  const sam = await house.signIn("sam");
  const kube = { ...accessRequest, id: "request-2", title: "kube: example-repair（60 分）" };
  assert.equal((await house.agent("/access-approvals", "PUT", { items: [accessRequest, kube] })).status, 204);
  const { fields, ...item } = accessRequest;
  const row = { ...item, id: "access.fern.request-1", request_id: item.id, agent_id: "fern" };
  assert.deepEqual((await (await lee.call("/api/approvals")).json()).access, {
    ...emptyAccess, pending: [row, { ...row, id: "access.fern.request-2", request_id: kube.id, title: kube.title }],
  });
  assert.deepEqual(await (await lee.call(accessPath)).json(), { ...row, fields });
  assert.deepEqual((await (await sam.call("/api/approvals")).json()).access, emptyAccess);
  assert.equal((await sam.call(accessPath)).status, 404);
});

test("the desk refuses even the owner's answer to an access request", async t => {
  const house = await open(t, undefined, undefined, { owner_login: "lee" });
  const lee = await house.signIn();
  assert.equal((await house.agent("/access-approvals", "PUT", { items: [accessRequest] })).status, 204);
  assert.equal((await house.request(accessPath + "/answer", { cookie: lee.cookie, origin }, "POST", { choice: "deny" })).status, 404);
});

test("an option-like destination cannot replace or refresh the last copy", async t => {
  const house = await open(t, undefined, undefined, { owner_login: "lee" });
  const lee = await house.signIn();
  await house.agent("/access-approvals", "PUT", { items: [accessRequest] });
  house.advance(29_999);
  assert.equal((await house.agent("/access-approvals", "PUT", { items: [{ ...accessRequest, agent: "-option" }] })).status, 400);
  assert.equal((await (await lee.call(accessPath)).json()).agent, "fern-deployment");
  house.advance(1);
  assert.equal((await lee.call(accessPath)).status, 404);
  assert.deepEqual((await (await lee.call("/api/approvals")).json()).access, { ...emptyAccess, unavailable: ["fern"] });
});

test("the owner receives SSE at the request deadline and again when the copy goes stale", { timeout: 3000 }, async t => {
  t.mock.timers.enable({ apis: ["setInterval"] });
  const house = await open(t, undefined, undefined, { owner_login: "lee" });
  const lee = await house.signIn();
  const owner = await lee.stream();
  const copy = { items: [{ ...accessRequest, expires_at: "2026-11-27T10:00:01Z" }] };
  await house.agent("/access-approvals", "PUT", copy);
  assert.deepEqual(await owner.next("approvals"), {});
  await house.agent("/access-approvals", "PUT", copy);
  await house.agent("/rooms/living/enter", "POST");
  await owner.next("room", "approvals");
  house.advance(1000);
  t.mock.timers.tick(1000);
  await owner.next("approvals");
  assert.deepEqual((await (await lee.call("/api/approvals")).json()).access, emptyAccess);
  house.advance(29_000);
  t.mock.timers.tick(1000);
  await owner.next("approvals");
  await house.agent("/access-approvals", "PUT", { items: [] });
  await owner.next("approvals");
  assert.deepEqual((await (await lee.call("/api/approvals")).json()).access, emptyAccess);
  await owner.close();
});

test("a relay's 202 returns a waiting ID and only the owner can see the request", async (t) => {
  const house = await open(t, undefined, undefined, { owner_login: "lee", relay: async () => ask() });
  const lee = await house.signIn();
  const sam = await house.signIn("sam");
  const result = await callCalendar(house);
  assert.equal(result.isError, false);
  assert.match(result.content[0].text, new RegExp(approval.id));
  const row = { agent_id: "fern", room_id: "living", tool: "calendar__create", state: { status: "pending" } };
  const { id, source, requested_at, expires_at, title, summary } = approval;
  assert.deepEqual(await (await lee.call("/api/approvals")).json(), {
    enabled: true, pending: [{ id, source, requested_at, expires_at, title, summary, ...row }], history: [], access: emptyAccess,
  });
  assert.deepEqual(await (await lee.call(approvalPath)).json(), { ...approval, ...row });
  assert.deepEqual(await (await sam.call("/api/approvals")).json(), { enabled: false, pending: [], history: [], access: emptyAccess });
  assert.equal((await sam.call(approvalPath)).status, 404);
  assert.equal((await house.request("/api/approvals", { "x-test-agent": "fern" })).status, 401);
});

test("the owner alone receives an empty approvals SSE when a tool needs approval", { timeout: 3000 }, async (t) => {
  const house = await open(t, undefined, undefined, { owner_login: "lee", relay: async () => ask() });
  const owner = await (await house.signIn()).stream();
  const other = await (await house.signIn("sam")).stream();
  await callCalendar(house);
  assert.deepEqual(await owner.next("approvals"), {});
  await other.next("room", "approvals");
  await house.agent("/room", "DELETE");
  await other.next("room", "approvals");
  await owner.close();
  await other.close();
});

test("a tool result resembling an approval stays a result, and an invalid 202 fails closed", async (t) => {
  const result = { content: [], structuredContent: approval };
  const responses = [Response.json(result), Response.json({ ...approval, choices: ["once", "always", "deny"] }, { status: 202 })];
  const house = await open(t, undefined, undefined, { owner_login: "lee", relay: async () => responses.shift()! });
  assert.deepEqual(await callCalendar(house), result);
  assert.equal((await callCalendar(house)).isError, true);
  const lee = await house.signIn();
  assert.deepEqual(await (await lee.call("/api/approvals")).json(), { enabled: true, pending: [], history: [], access: emptyAccess });
});

test("a duplicate approval ID cannot replace the first question", async (t) => {
  let title = approval.title;
  const house = await open(t, undefined, undefined, { owner_login: "lee", relay: async () => Response.json({ ...approval, title }, { status: 202 }) });
  await callCalendar(house);
  title = "Other meeting";
  assert.equal((await callCalendar(house)).isError, true);
  const lee = await house.signIn();
  assert.equal((await (await lee.call(approvalPath)).json()).title, approval.title);
});

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>(done => { resolve = done; });
  return { promise, resolve };
}

const answerPath = `${approvalPath}/answer`;
const accepted = { choice: "once", answered_at: "2026-11-27T10:00:00Z" };
const finished_at = "2026-11-27T10:00:05Z";
const calendarResult = { content: [{ type: "text", text: "Saved" }], structuredContent: { event: "book-club" } };
const succeeded = { id: approval.id, status: "succeeded", ...accepted, finished_at, result: calendarResult };

test("only the owner can send one offered choice, even from two devices", async (t) => {
  const answers: unknown[] = [];
  const house = await open(t, undefined, undefined, { owner_login: "lee", relay: async (url, init) => {
    if (String(url).endsWith("/tools/call")) return ask();
    if (String(url) === relayPath) return Response.json({ id: approval.id, status: "running", ...accepted });
    answers.push([String(url), init?.method, JSON.parse(String(init?.body))]);
    return Response.json(accepted, { status: 202 });
  } }, appOrigin);
  await callCalendar(house);
  const lee = await house.signIn();
  const sam = await house.signIn("sam");
  const phone = await house.signInApp();
  const answer = (cookie: string, body: unknown) => house.request(answerPath, { cookie, origin: appOrigin }, "POST", body);
  assert.equal((await answer(sam.cookie, { choice: "once" })).status, 404);
  assert.equal((await lee.call(answerPath, "POST", undefined, { choice: "once" })).status, 403);
  assert.equal((await answer(lee.cookie, { choice: "once", server: "other" })).status, 400);
  assert.equal((await answer(lee.cookie, { choice: "always" })).status, 400);
  const response = await phone.call(answerPath, "POST", undefined, { choice: "once" });
  assert.equal(response.status, 202);
  assert.deepEqual(await response.json(), accepted);
  const again = await answer(lee.cookie, { choice: "deny" });
  assert.equal(again.status, 409);
  assert.deepEqual(await again.json(), { error: "approval-closed" });
  assert.deepEqual(answers, [[`${relayPath}/answer`, "POST", { choice: "once" }]]);
  assert.deepEqual((await (await lee.call("/api/approvals")).json()).history[0].state, { status: "running", ...accepted });
});

test("a confirmed refusal closes the approval even while the result cannot be read", async (t) => {
  const answers: unknown[] = [];
  const house = await open(t, undefined, undefined, { owner_login: "lee", relay: async (url, init) => {
    if (String(url).endsWith("/tools/call")) return ask();
    if (String(url) === relayPath) return new Response(null, { status: 502 });
    answers.push(init?.body);
    return Response.json({ choice: "deny", answered_at: accepted.answered_at }, { status: 202 });
  } });
  await callCalendar(house);
  const { cookie } = await house.signIn();
  const send = (choice: string) => house.request(answerPath, { cookie, origin }, "POST", { choice });
  assert.equal((await send("deny")).status, 202);
  assert.equal((await send("once")).status, 409);
  assert.deepEqual(answers, [JSON.stringify({ choice: "deny" })]);
});

test("a relay conflict retrieves the actual approval result without resending the answer", { timeout: 3000 }, async (t) => {
  const requests: string[] = [];
  const ack = deferred<void>();
  const house = await open(t, undefined, undefined, { owner_login: "lee", relay: async (url) => {
    if (String(url).endsWith("/tools/call")) return ask();
    requests.push(String(url));
    if (String(url) === `${relayPath}/answer`) return new Response(null, { status: 409 });
    if (String(url) === relayPath) return Response.json({ id: approval.id, status: "denied", choice: "deny", answered_at: accepted.answered_at, finished_at });
    ack.resolve();
    return new Response(null, { status: 204 });
  } });
  await callCalendar(house);
  const { cookie } = await house.signIn();
  assert.equal((await house.request(answerPath, { cookie, origin }, "POST", { choice: "once" })).status, 409);
  await ack.promise;
  assert.deepEqual(requests, [`${relayPath}/answer`, relayPath, `${relayPath}/ack`]);
  const [row] = rowsOf(await outingSync(house), "approval");
  assert.equal(row?.event.status, "denied");
  assert.ok(!("choice" in row.event));
});

test("an answer with no relay configured leaves the pending approval readable", async (t) => {
  const database = databaseFile(t);
  const first = await open(t, database, undefined, { owner_login: "lee", relay: async () => ask() });
  await callCalendar(first);
  await first.close();

  const house = await open(t, database, undefined, { owner_login: "lee" });
  const lee = await house.signIn();
  const response = await house.request(answerPath, { cookie: lee.cookie, origin }, "POST", { choice: "once" });
  assert.equal(response.status, 503);
  const detail = await lee.call(approvalPath);
  assert.equal(detail.status, 200);
  assert.deepEqual((await detail.json()).state, { status: "pending" });
});

test("a lost approval answer blocks another choice until the relay confirms pending", async (t) => {
  let confirmed = false;
  const answers: unknown[] = [];
  const house = await open(t, undefined, undefined, { owner_login: "lee", relay: async (url, init) => {
    if (String(url).endsWith("/tools/call")) return ask();
    if (String(url) === relayPath) return Response.json({ id: confirmed ? approval.id : "wrong-id", status: "pending" });
    answers.push(init?.body);
    throw new Error("lost");
  } });
  await callCalendar(house);
  const lee = await house.signIn();
  const send = () => house.request(answerPath, { cookie: lee.cookie, origin }, "POST", { choice: "deny" });
  assert.equal((await send()).status, 503);
  assert.equal((await lee.call(approvalPath)).status, 503);
  assert.equal((await send()).status, 503);
  confirmed = true;
  assert.deepEqual((await (await lee.call(approvalPath)).json()).state, { status: "pending" });
  assert.deepEqual(answers, [JSON.stringify({ choice: "deny" })]);
});

test("a completed approval is acknowledged at the relay and delivered once only to the original awake agent", { timeout: 3000 }, async (t) => {
  const ack = deferred<unknown>();
  const house = await open(t, undefined, undefined, { owner_login: "lee", otherOwner: "lee", relay: async (url, init) => {
    if (String(url).endsWith("/tools/call")) return ask();
    if (String(url) === `${relayPath}/answer`) return Response.json(accepted, { status: 202 });
    if (String(url) === relayPath && init?.method === "GET") return Response.json(succeeded);
    ack.resolve([String(url), init?.method, init?.body]);
    return new Response(null, { status: 204 });
  } });
  await callCalendar(house);
  await house.agent("/room", "DELETE");
  const lee = await house.signIn();
  const tab = await lee.stream();
  const response = await house.request(answerPath, { cookie: lee.cookie, origin }, "POST", { choice: "once" });
  assert.equal(response.status, 202);
  assert.deepEqual(await ack.promise, [`${relayPath}/ack`, "POST", "{}"]);
  await tab.next("approvals");
  await tab.next("approvals");
  const detail = async () => (await (await lee.call(approvalPath)).json()).state;
  assert.deepEqual(await detail(), { status: "succeeded", ...accepted, finished_at, delivery: { status: "pending" } });
  assert.deepEqual(rowsOf(await outingSync(house, "fern", asleep), "approval"), []);
  assert.deepEqual(rowsOf(await outingSync(house, "ivy"), "approval"), []);
  const rows = rowsOf(await outingSync(house), "approval");
  const id = rows[0]!.event.id;
  assert.deepEqual(rows, [{ kind: "approval", stream: "dm.approvals", delivery: "now", owner: false, event: {
    id, kind: "approval", approval_id: approval.id, agent_id: "fern", tool: "calendar__create",
    occurred_at: finished_at, status: "succeeded", result: calendarResult,
  } }]);
  await outingSync(house, "ivy", awake, [id]);
  assert.deepEqual(rowsOf(await outingSync(house), "approval"), rows);
  assert.deepEqual(rowsOf(await outingSync(house, "fern", awake, [id]), "approval"), []);
  assert.deepEqual(await tab.next("approvals"), {});
  assert.deepEqual((await detail()).delivery, { status: "delivered", at: "2026-11-27T10:00:00.000Z" });
  await tab.close();
});

test("a restart fetches an unanswered approval's expiry without a screen and retries only a lost relay ack", { timeout: 3000 }, async (t) => {
  const database = databaseFile(t);
  const first = await open(t, database, undefined, { owner_login: "lee", relay: async () => ask() });
  await callCalendar(first);
  await first.close();
  const requests: string[] = [];
  const lost = deferred<void>();
  const second = await open(t, database, undefined, { owner_login: "lee", relay: async (url) => {
    requests.push(String(url));
    if (String(url) === relayPath) return Response.json({ id: approval.id, status: "expired", finished_at: approval.expires_at });
    lost.resolve();
    throw new Error("ack lost");
  } });
  await lost.promise;
  const rows = rowsOf(await outingSync(second), "approval");
  assert.equal(rows[0]?.event.status, "expired");
  await second.close();
  const retried = deferred<void>();
  const third = await open(t, database, undefined, { owner_login: "lee", relay: async (url) => {
    requests.push(String(url));
    retried.resolve();
    return new Response(null, { status: 204 });
  } });
  await retried.promise;
  assert.deepEqual(requests, [relayPath, `${relayPath}/ack`, `${relayPath}/ack`]);
  assert.deepEqual(rowsOf(await outingSync(third), "approval"), rows);
  third.advance(24 * 60 * 60_000);
  assert.deepEqual(rowsOf(await outingSync(third), "approval"), []);
  const lee = await third.signIn();
  const state = (await (await lee.call(approvalPath)).json()).state;
  assert.deepEqual(state.delivery, { status: "expired", at: "2026-11-28T10:00:00.000Z" });
});

test("changing owners hides the original approval from both people and prevents delivery", { timeout: 3000 }, async (t) => {
  const database = databaseFile(t);
  const first = await open(t, database, undefined, { owner_login: "lee", relay: async () => ask() });
  await callCalendar(first);
  await first.close();
  const ack = deferred<void>();
  const house = await open(t, database, undefined, { owner_login: "sam", relay: async (url) => {
    if (String(url) === relayPath) return Response.json(succeeded);
    ack.resolve();
    return new Response(null, { status: 204 });
  } });
  await ack.promise;
  for (const login of ["lee", "sam"]) {
    const person = await house.signIn(login);
    assert.equal((await person.call(approvalPath)).status, 404);
    assert.deepEqual((await (await person.call("/api/approvals")).json()).history, []);
  }
  assert.deepEqual(rowsOf(await outingSync(house), "approval"), []);
});

const phoneKey = createECDH("prime256v1");
phoneKey.setPrivateKey(Buffer.from("01".padStart(64, "0"), "hex"));
const registration = { environment: "sandbox", device_token: "AB42", public_key: phoneKey.getPublicKey().toString("base64") };

function pushConfig(t: TestContext, curve = "prime256v1") {
  const key_file = `${databaseFile(t)}.p8`;
  writeFileSync(key_file, generateKeyPairSync("ec", { namedCurve: curve }).privateKey.export({ type: "pkcs8", format: "pem" }));
  return { team_id: "EXAMPLE123", key_id: "ABCDEF0123", key_file, topic: "com.example.phone" };
}

async function openPush(t: TestContext, { send, database, relay, otherOwner }: {
  send?: (request: ApnsRequest) => Promise<ApnsResponse>; database?: string; relay?: typeof fetch; otherOwner?: string;
} = {}) {
  const requests: ApnsRequest[] = [];
  const push = {
    config: pushConfig(t),
    send: async (request: ApnsRequest) => {
      requests.push(request);
      return send ? send(request) : { status: 200 };
    },
  };
  const house = await open(t, database, undefined, { owner_login: "lee", relay, otherOwner }, appOrigin, push);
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
  assert.equal((await house.agent("/dm", "POST", { text: "No destination" })).status, 200);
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
    assert.equal((await house.agent("/dm", "POST", { text: "Still recorded" })).status, 200);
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

test("the owner's access alert counts tool requests but never includes the target or explanation", async t => {
  const house = await openPush(t, { relay: async () => ask(), otherOwner: "sam" });
  const sam = await house.signInApp("Phone", "sam");
  await sam.call("/api/app/push", "PUT", undefined, { ...registration, device_token: "ab43" });
  await callCalendar(house);
  await house.agent("/access-approvals", "PUT", { items: [accessRequest] });
  assert.deepEqual(house.requests.map(r => r.token), ["ab42", "ab42"]);
  const { messageId, e } = JSON.parse(house.requests[1]!.body);
  assert.deepEqual(decryptPreview(e, messageId), {
    origin: appOrigin, recipient_id: "lee", count: 2, agent: "Fern", source: "期限付きの許可", expires_at: accessRequest.expires_at,
  });
});

test("an access request still in the copy does not alert again after retries or a stale connection", async t => {
  const house = await openPush(t);
  const copy = { items: [accessRequest] };
  await house.agent("/access-approvals", "PUT", copy);
  await house.agent("/access-approvals", "PUT", copy);
  house.advance(30_000);
  await house.agent("/access-approvals", "PUT", copy);
  assert.equal(house.requests.length, 1);
});

test("approval alerts go out on a new request, not a duplicate or an answer", async (t) => {
  const house = await openPush(t, { relay: async (url) => String(url).endsWith("/answer") ? Response.json(accepted, { status: 202 }) : ask() });
  await callCalendar(house);
  assert.deepEqual(house.requests.map(({ body }) => JSON.parse(body).kind), ["approval"]);
  assert.equal((await callCalendar(house)).isError, true);
  assert.equal((await house.phone.call(answerPath, "POST", undefined, { choice: "once" })).status, 202);
  assert.equal(house.requests.length, 1);
});

test("a synchronous notification failure still returns the saved approval ID to the resident", async (t) => {
  const house = await open(t, undefined, undefined, { owner_login: "lee", relay: async () => ask() });
  t.mock.method(People.prototype, "publishApprovals", () => { throw new Error("stream closed"); });
  const result = await callCalendar(house);
  assert.equal(result.isError, false);
  assert.match(result.content[0].text, new RegExp(approval.id));
});

test("approval alerts exclude requests already answered but still running from the pending count", async (t) => {
  const second = { ...approval, id: "0b62945a-dd2c-47cc-b31d-6861a02c4c96" };
  const replies = [ask(), Response.json(second, { status: 202 })];
  const house = await openPush(t, { relay: async (url) => {
    if (String(url) === `${relayPath}/answer`) return Response.json(accepted, { status: 202 });
    if (String(url) === relayPath) return Response.json({ id: approval.id, status: "running", ...accepted });
    return replies.shift()!;
  } });
  await callCalendar(house);
  assert.equal((await house.phone.call(answerPath, "POST", undefined, { choice: "once" })).status, 202);
  await callCalendar(house);
  const { e, messageId } = JSON.parse(house.requests[1]!.body);
  assert.equal(decryptPreview(e, messageId).count, 1);
});

test("approval alerts reach both devices of the resident's owner but not another owner", async (t) => {
  const house = await openPush(t, { relay: async () => ask(), otherOwner: "sam" });
  const tablet = await house.signInApp("Tablet");
  const sam = await house.signInApp("Phone", "sam");
  for (const [device, device_token] of [[tablet, "ab43"], [sam, "ab44"]] as const) {
    assert.equal((await device.call("/api/app/push", "PUT", undefined, { ...registration, device_token })).status, 204);
  }
  await callCalendar(house);
  assert.deepEqual(house.requests.map(({ token }) => token).sort(), ["ab42", "ab43"]);
});

test("approval alerts encrypt the pending count and new request labels without including the request contents", async (t) => {
  const second = { ...approval, id: "0b62945a-dd2c-47cc-b31d-6861a02c4c96", source: { ...approval.source, name: "Mail" } };
  const replies = [ask(), Response.json(second, { status: 202 })];
  const house = await openPush(t, { relay: async () => replies.shift()! });
  await callCalendar(house);
  await callCalendar(house);
  const { body, priority } = house.requests[1]!;
  assert.equal(priority, 10);
  const { messageId, e, ...visible } = JSON.parse(body);
  assert.notEqual(messageId, second.id);
  assert.deepEqual(visible, {
    kind: "approval", aps: { "mutable-content": 1, sound: "default", alert: { title: "Penelope", body: "承認待ちがあります" } },
  });
  assert.deepEqual(decryptPreview(e, messageId), {
    origin: appOrigin, recipient_id: "lee", count: 2, agent: "Fern", source: "Mail", expires_at: second.expires_at,
  });
});

test("approval alerts leave an existing conversation unread count and badge alone", async (t) => {
  const house = await openPush(t, { relay: async () => ask() });
  await house.agent("/dm", "POST", { text: "Unread" });
  const { unread } = await house.phone.view();
  assert.equal(unread.badge, 1);
  await callCalendar(house);
  assert.deepEqual((await house.phone.view()).unread, unread);
  assert.equal(JSON.parse(house.requests[1]!.body).aps.badge, undefined);
});

test("a failed approval alert leaves the request waiting for the owner", async (t) => {
  const house = await openPush(t, { relay: async () => ask(), send: async () => { throw new Error("offline"); } });
  assert.equal((await callCalendar(house)).isError, false);
  assert.equal(house.requests.length, 1);
  assert.deepEqual((await (await house.phone.call(approvalPath)).json()).state, { status: "pending" });
});

test("an image-only notification carries an image count without text or image data", async (t) => {
  const house = await openPush(t);
  const png = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGP438AAAAQBAYDFKhhdAAAAAElFTkSuQmCC";
  assert.equal((await house.agent("/dm", "POST", { text: "  \n", images: [{ name: "example.png", data: png }] })).status, 200);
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
  assert.equal((await house.agent("/dm", "POST", { text: " \r\n\r\n  Hello from the house\r\nNot in the preview" })).status, 200);
  const { e, messageId } = JSON.parse(house.requests[0]!.body);
  assert.equal(decryptPreview(e, messageId).text, "Hello from the house");
});

test("frontmost direct speech is badge-only until the report expires", async (t) => {
  const house = await openPush(t);
  const lee = await house.signIn();
  const tab = await lee.stream();
  assert.equal((await lee.foreground(tab.ready.connection, { kind: "dm", agent_id: "fern" })).status, 204);
  assert.equal((await house.agent("/dm", "POST", { text: "While open" })).status, 200);
  assert.equal(house.requests[0]?.priority, 5);
  assert.deepEqual(JSON.parse(house.requests[0]!.body), { aps: { badge: 1 } });
  house.advance(30_000);
  assert.equal((await house.agent("/dm", "POST", { text: "After timeout" })).status, 200);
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
  const reply = await house.agent("/dm", "POST", { text: "Read me" });
  const { id } = await reply.json() as HouseReplyResult;
  assert.equal((await lee.readThrough("/api/dms/fern", id)).status, 204);
  assert.equal((await lee.readThrough("/api/dms/fern", id)).status, 204);
  assert.deepEqual(house.requests.slice(1).map(({ priority, body }) => [priority, JSON.parse(body)]), [[5, { aps: { badge: 0 } }]]);
});

test("a stale APNs rejection cannot remove a replacement registration", async (t) => {
  let rejectFirst!: (response: ApnsResponse) => void;
  const first = new Promise<ApnsResponse>((resolve) => { rejectFirst = resolve; });
  let sends = 0;
  const house = await openPush(t, { send: () => sends++ === 0 ? first : Promise.resolve({ status: 410 }) });
  assert.equal((await house.agent("/dm", "POST", { text: "Before replacement" })).status, 200);
  assert.equal((await house.phone.call("/api/app/push", "PUT", undefined, registration)).status, 204);
  rejectFirst({ status: 410 });
  assert.equal((await house.agent("/dm", "POST", { text: "After replacement" })).status, 200);
  assert.equal((await house.agent("/dm", "POST", { text: "After rejection of replacement" })).status, 200);
  assert.equal(house.requests.length, 2);
});

test("a device token transferred to a new credential is not removed when the old one is revoked", async (t) => {
  const house = await openPush(t);
  const replacement = await house.signInApp("Replacement");
  assert.equal((await replacement.call("/api/app/push", "PUT", undefined, { ...registration, device_token: "ab42" })).status, 204);
  assert.equal((await house.agent("/dm", "POST", { text: "One device token" })).status, 200);
  assert.equal(house.requests.length, 1);
  assert.equal((await house.phone.call("/api/app/devices/current", "DELETE")).status, 204);
  assert.equal((await house.agent("/dm", "POST", { text: "New credential is still active" })).status, 200);
  assert.equal(house.requests.length, 2);
  assert.equal((await replacement.call("/api/app/devices/current", "DELETE")).status, 204);
  assert.equal((await house.agent("/dm", "POST", { text: "No active device" })).status, 200);
  assert.equal(house.requests.length, 2);
});

test("startup revocation removes the former owner's notification registration from the database", async (t) => {
  const database = databaseFile(t);
  const house = await openPush(t, { database });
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
  const dm = await (await house.agent("/dm", "POST", { text: "Direct" })).json() as HouseDirectMessageResult;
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
  assert.equal(rowsOf(await conversationSync(house), "location").length, 1);
  const ivy = await (await house.request("/v1/agent/sync", { "x-test-agent": "ivy" }, "POST", { protocol: 5, status: { paused: false, ...awake } })).json();
  assert.deepEqual(rowsOf(ivy, "location"), []);
});

const wakePath = "/api/agents/fern/wake";
const wake_at = "2026-11-27T12:00:00.000Z";
const sleeping: HouseAgentStatus = { mood: null, sleepiness: 80, sleep: { state: "asleep", wake_at } };
async function wakeSync(house: Awaited<ReturnType<typeof open>>, id = "fern", status = sleeping, ack?: string[]) {
  const response = await house.request("/v1/agent/sync", { "x-test-agent": id }, "POST", { protocol: 5, status: { paused: false, ...status }, ack });
  assert.equal(response.status, 200);
  return await response.json() as HouseConversationSyncResult;
}

const sleepPath = "/api/agents/fern/sleep";

test("only the owner can put an agent to sleep and a Web session needs the house origin", async (t) => {
  const house = await open(t, undefined, undefined, { ...owned, otherOwner: "sam" });
  const { cookie } = await house.signIn();
  const sam = await house.signIn("sam");
  await conversationSync(house);
  assert.equal((await house.request(sleepPath, { cookie: sam.cookie, origin }, "POST", { wake_at })).status, 404);
  assert.equal((await house.request(sleepPath, { cookie }, "POST", { wake_at })).status, 403);
  assert.deepEqual(rowsOf(await conversationSync(house), "sleep"), []);
});

test("a sleep needs a real future instant no more than twelve hours away", async (t) => {
  const house = await open(t, undefined, undefined, owned);
  const { cookie } = await house.signIn();
  await conversationSync(house);
  for (const wake_at of ["2026-11-27T10:00:00Z", "2026-11-27T22:00:00.001Z", "2026-11-27T12:00:00", "2026-11-27T24:00:00+09:00"]) {
    const response = await house.request(sleepPath, { cookie, origin }, "POST", { wake_at });
    assert.equal(response.status, 400);
    assert.deepEqual(await response.json(), { error: "invalid-sleep" });
  }
  assert.equal((await house.request(sleepPath, { cookie, origin }, "POST", { wake_at: "2026-11-28T07:00:00+09:00" })).status, 202);
});

test("only a fresh, awake, unpaused agent can be put to sleep", async (t) => {
  const house = await open(t, undefined, undefined, owned);
  const { cookie } = await house.signIn();
  const request = async () => (await house.request(sleepPath, { cookie, origin }, "POST", { wake_at })).json();
  assert.deepEqual(await request(), { error: "sleep-status-unavailable" });
  await conversationSync(house);
  house.advance(15_000);
  assert.deepEqual(await request(), { error: "sleep-status-unavailable" });
  await conversationSync(house, asleep);
  assert.deepEqual(await request(), { error: "agent-not-awake" });
  await conversationSync(house, { ...awake, paused: true });
  assert.deepEqual(await request(), { error: "agent-paused" });
});

test("an owner can put a nonresident to sleep and sees the actual wake time over DM updates", { timeout: 5000 }, async (t) => {
  const house = await open(t, undefined, undefined, owned, appOrigin);
  const phone = await house.signInApp();
  await house.agent("/residence", "DELETE");
  await conversationSync(house);
  const tab = await phone.stream();
  assert.deepEqual(tab.ready.house.direct[0]?.sleep, { state: "awake" });
  const response = await phone.call(sleepPath, "POST", undefined, { wake_at });
  assert.equal(response.status, 202);
  assert.deepEqual(await response.json(), { expires_at: "2026-11-27T10:00:30.000Z" });
  const [request] = rowsOf(await conversationSync(house), "sleep");
  assert.equal(request?.wake_at, wake_at);
  const sleep = { state: "falling_asleep" as const, wake_at: "2026-11-27T11:00:00Z" };
  await conversationSync(house, { ...awake, sleep });
  assert.deepEqual((await tab.next<HousePersonView>("house")).direct[0]?.sleep, sleep);
  assert.deepEqual(rowsOf(await conversationSync(house), "sleep"), []);
});

test("a repeat sleep keeps its ID and deadline before a move and cannot be rescheduled while pending", async (t) => {
  const house = await open(t, undefined, undefined, owned);
  const { cookie } = await house.signIn();
  await conversationSync(house);
  await house.request(movePath, { cookie, origin }, "POST");
  const request = (wake_at: string) => house.request(sleepPath, { cookie, origin }, "POST", { wake_at });
  const accepted = await (await request(wake_at)).json();
  const first = await conversationSync(house);
  assert.deepEqual(first.deliveries.map(row => row.kind), ["sleep", "move"]);
  const [delivery] = rowsOf(first, "sleep");
  house.advance(5_000);
  assert.deepEqual(await (await request("2026-11-27T21:00:00+09:00")).json(), accepted);
  assert.deepEqual(await (await request("2026-11-27T13:00:00Z")).json(), { error: "sleep-pending" });
  assert.deepEqual(rowsOf(await conversationSync(house), "sleep"), [delivery]);
  assert.deepEqual(rowsOf(await conversationSync(house, awake, [delivery!.id]), "sleep"), []);
});

test("a sleep requested for less than thirty seconds expires at its wake time", async (t) => {
  const house = await open(t, undefined, undefined, owned);
  const { cookie } = await house.signIn();
  await conversationSync(house);
  const wake_at = "2026-11-27T10:00:10.000Z";
  const response = await house.request(sleepPath, { cookie, origin }, "POST", { wake_at });
  assert.deepEqual(await response.json(), { expires_at: wake_at });
  house.advance(10_000);
  assert.deepEqual(rowsOf(await conversationSync(house), "sleep"), []);
});

const movePath = "/api/agents/fern/rooms/living/enter";

test("only Fern's owner can move her, even when the caller owns another agent", async (t) => {
  const house = await open(t, undefined, undefined, { ...owned, otherOwner: "sam" });
  const sam = await house.signIn("sam");
  assert.equal((await house.request(movePath, { cookie: sam.cookie, origin }, "POST")).status, 404);
  const { cookie } = await house.signIn();
  assert.equal((await house.request(movePath, { cookie, origin }, "POST")).status, 204);
});

test("a person denied entry can read the author's name but cannot reset the description", async t => {
  const house = await open(t, undefined, undefined, { allowedResidents: ["fern"] });
  await house.agent("/rooms/living/enter", "POST");
  await house.agent("/rooms/description", "POST", { room_id: "living", description: "Book club" });
  const lee = await house.signIn();
  const room = (await lee.view()).rooms[0]!;
  assert.equal(room.description_edit?.author.name, "Fern");
  assert.ok(!("can_reset_description" in room));
  const denied = await house.request("/api/rooms/living/description", { cookie: lee.cookie, origin }, "DELETE");
  assert.equal(denied.status, 403);
});

test("a visitor sees description changes over the floor stream and can reset a full room without entering", { timeout: 3000 }, async t => {
  const house = await open(t, undefined, undefined, { livingCapacity: 1 });
  await house.agent("/rooms/living/enter", "POST");
  const lee = await house.signIn();
  const stream = await lee.stream();
  try {
    assert.equal((await house.agent("/rooms/description", "POST", { room_id: "living", description: "Book club" })).status, 204);
    const edited = await stream.next<HousePersonView>("house", "room");
    assert.equal(edited.rooms[0]?.description, "Book club");
    assert.equal(edited.rooms[0]?.can_reset_description, true);
    assert.equal((await house.request("/api/rooms/living/description", { cookie: lee.cookie, origin }, "DELETE")).status, 204);
    assert.deepEqual(await stream.next<HousePersonView>("house", "room"), stream.ready.house);
  } finally {
    await stream.close();
  }
});

test("an owner move cannot use the owner's room access or break companionship on refusal", async (t) => {
  const house = await open(t, undefined, undefined, { ...owned, allowedResidents: ["lee"] });
  await conversationSync(house);
  const lee = await house.signIn();
  const headers = { cookie: lee.cookie, origin };
  assert.equal((await house.request(`${companionsPath}/fern`, headers, "PUT")).status, 204);
  const denied = await house.request(movePath, headers, "POST");
  assert.equal(denied.status, 403);
  assert.deepEqual(await denied.json(), { error: "room access denied" });
  assert.deepEqual((await lee.view()).location_sharing?.outing?.companions, ["fern"]);
  assert.deepEqual((await conversationSync(house)).deliveries, []);
});

test("only the moved agent learns who moved her, with the company at entry even if asleep", async (t) => {
  const house = await open(t, undefined, undefined, { ...owned, otherOwner: "sam", allowedResidents: ["fern", "ivy"] });
  const lee = await house.signIn();
  await conversationSync(house, sleeping);
  await house.request("/v1/agent/rooms/living/enter", { "x-test-agent": "ivy" }, "POST");
  const headers = { cookie: lee.cookie, origin };
  assert.equal((await house.request(movePath, headers, "POST")).status, 204);
  const fern = { kind: "agent", id: "fern", name: "Fern" };
  const ivy = { kind: "agent", id: "ivy", name: "Ivy" };
  const { deliveries } = await outingSync(house, "ivy");
  assert.equal(deliveries.length, 1);
  const [entry] = deliveries;
  assert.ok(entry?.kind === "conversation");
  assert.equal(entry.delivery, "now");
  assert.equal(entry.event.kind, "enter");
  assert.deepEqual(entry.event.actor, fern);
  await house.request("/v1/agent/room", { "x-test-agent": "ivy" }, "DELETE");
  const { id, occurred_at } = entry.event;
  const received = await conversationSync(house, sleeping);
  assert.deepEqual(received.deliveries.map(({ kind }) => kind), ["conversation", "move"]);
  assert.deepEqual(rowsOf(received, "move"), [{
    kind: "move", stream: "living", owner: true, delivery: "now",
    event: { kind: "move", id, occurred_at, actor: { kind: "person", id: "lee", name: "Lee at home" },
      agent_id: "fern", room: { id: "living", name: "Living" }, occupants: [ivy, fern] },
  }]);
});

test("a full destination leaves the agent and her pending move in the original room", async (t) => {
  const house = await open(t, undefined, undefined, { ...owned, livingCapacity: 1 });
  const { cookie } = await house.signIn();
  const headers = { cookie, origin };
  assert.equal((await house.request(movePath, headers, "POST")).status, 204);
  const pending = await conversationSync(house);
  assert.equal((await house.request(movePath, headers, "POST")).status, 204);
  const sam = await house.signIn("sam");
  assert.equal((await (await sam.stream()).enter("bath")).status, 200);
  const full = await house.request("/api/agents/fern/rooms/bath/enter", headers, "POST");
  assert.equal(full.status, 409);
  assert.deepEqual(await full.json(), { error: "room is full" });
  const after = await conversationSync(house);
  assert.deepEqual(after.deliveries, pending.deliveries);
  assert.deepEqual(after.house.rooms[0]?.occupants.map(({ id }) => id), ["fern"]);
});

test("a second move leaves a normal departure behind and a late ack cannot clear the new notice", async (t) => {
  const house = await open(t, undefined, undefined, { ...owned, otherOwner: "sam" });
  const { cookie } = await house.signIn();
  const headers = { cookie, origin };
  await house.request("/v1/agent/rooms/living/enter", { "x-test-agent": "ivy" }, "POST");
  await house.request(movePath, headers, "POST");
  const [first] = rowsOf(await conversationSync(house), "move");
  assert.ok(first);
  assert.equal((await house.request("/api/agents/fern/rooms/bath/enter", headers, "POST")).status, 204);
  const { deliveries } = await outingSync(house, "ivy", awake, [first.event.id]);
  assert.equal(deliveries.length, 1);
  const [leave] = deliveries;
  assert.ok(leave?.kind === "conversation");
  assert.equal(leave.delivery, "batch");
  assert.equal(leave.event.kind, "leave");
  assert.equal(leave.event.actor.id, "fern");
  const latest = await conversationSync(house, awake, [first.event.id]);
  assert.deepEqual(rowsOf(latest, "move").map(({ stream }) => stream), ["bath"]);
});

test("leaving withdraws an unacknowledged owner move", async (t) => {
  const house = await open(t, undefined, undefined, owned);
  const { cookie } = await house.signIn();
  assert.equal((await house.request(movePath, { cookie, origin }, "POST")).status, 204);
  assert.equal((await house.agent("/room", "DELETE")).status, 204);
  assert.deepEqual((await conversationSync(house)).deliveries, []);
});

test("a version 20 resident can be moved and receives the same notice across restart until acknowledged", async (t) => {
  const database = databaseFile(t);
  const before = await open(t, database, undefined, owned);
  const { cookie } = await before.signIn();
  await before.agent("/rooms/bath/enter", "POST");
  await before.close();
  {
    using db = new DatabaseSync(database);
    removeWidgetSchema(db);
    db.exec("DROP TABLE move_pending; PRAGMA user_version = 20;");
  }
  const upgraded = await open(t, database, undefined, owned);
  assert.equal((await upgraded.request(movePath, { cookie, origin }, "POST")).status, 204);
  const [move] = rowsOf(await conversationSync(upgraded), "move");
  assert.ok(move);
  await upgraded.close();
  const restarted = await open(t, database, undefined, owned);
  assert.deepEqual((await conversationSync(restarted)).deliveries, [move]);
  assert.deepEqual((await conversationSync(restarted, awake, [move.event.id])).deliveries, []);
});

test("a pending move is not attributed to a new owner after restart", async (t) => {
  const database = databaseFile(t);
  const house = await open(t, database, undefined, owned);
  const { cookie } = await house.signIn();
  assert.equal((await house.request(movePath, { cookie, origin }, "POST")).status, 204);
  await house.close();
  const changed = await open(t, database, undefined, { owner_login: "sam" });
  assert.deepEqual((await conversationSync(changed)).deliveries, []);
});

test("the owner's wake request does not reach another resident's receiver", async (t) => {
  const house = await open(t, undefined, undefined, { owner_login: "lee", otherOwner: "lee" });
  const { cookie } = await house.signIn();
  await wakeSync(house);
  const accepted = await house.request(wakePath, { cookie, origin }, "POST", { wake_at });
  assert.equal(accepted.status, 202);
  assert.equal(rowsOf(await wakeSync(house, "ivy"), "wake")[0], undefined);
});

test("a wake request stays pending until the receiver acknowledges it", async (t) => {
  const house = await open(t, undefined, undefined, { owner_login: "lee" });
  const { cookie } = await house.signIn();
  await wakeSync(house);
  assert.equal((await house.request(wakePath, { cookie, origin }, "POST", { wake_at })).status, 202);
  const request = rowsOf(await wakeSync(house), "wake")[0];
  assert.ok(request);
  assert.equal(request.wake_at, wake_at);
  assert.deepEqual(rowsOf(await wakeSync(house), "wake")[0], request);
  assert.equal(rowsOf(await wakeSync(house, "fern", sleeping, [request.id]), "wake")[0], undefined);
});

test("someone else's Web session cannot request an agent's wake", async (t) => {
  const house = await open(t, undefined, undefined, { owner_login: "lee" });
  const { cookie } = await house.signIn("sam");
  await wakeSync(house);
  assert.equal((await house.request(wakePath, { cookie, origin }, "POST", { wake_at })).status, 404);
  assert.equal(rowsOf(await wakeSync(house), "wake")[0], undefined);
});

test("a queued wake expires while the receiver is disconnected", async (t) => {
  const house = await open(t, undefined, undefined, { owner_login: "lee" });
  const { cookie } = await house.signIn();
  await wakeSync(house);
  const accepted = await house.request(wakePath, { cookie, origin }, "POST", { wake_at });
  assert.equal(accepted.status, 202);
  house.advance(31_000);
  assert.equal(rowsOf(await wakeSync(house), "wake")[0], undefined);
});

test("an observed wake clears the request even if the next sleep uses the same wake_at", async (t) => {
  const house = await open(t, undefined, undefined, { owner_login: "lee" });
  const { cookie } = await house.signIn();
  await wakeSync(house);
  assert.equal((await house.request(wakePath, { cookie, origin }, "POST", { wake_at })).status, 202);
  await wakeSync(house, "fern", awake);
  assert.equal(rowsOf(await wakeSync(house), "wake")[0], undefined);
});

test("the house does not queue wakes while the resident is organizing memories", async (t) => {
  const house = await open(t, undefined, undefined, { owner_login: "lee" });
  const { cookie } = await house.signIn();
  await wakeSync(house, "fern", { ...sleeping, sleep: { state: "falling_asleep", wake_at } });
  assert.equal((await house.request(wakePath, { cookie, origin }, "POST", { wake_at })).status, 409);
  assert.equal(rowsOf(await wakeSync(house), "wake")[0], undefined);
});

test("a queued wake takes one place in the sync window ahead of room deliveries", async (t) => {
  const house = await open(t, undefined, undefined, { owner_login: "lee", otherOwner: "sam" });
  const { cookie } = await house.signIn();
  assert.equal((await house.agent("/rooms/living/enter", "POST")).status, 200);
  await wakeSync(house);
  assert.equal((await house.request(wakePath, { cookie, origin }, "POST", { wake_at })).status, 202);
  for (let i = 0; i < 25; i++) {
    assert.equal((await house.request("/v1/agent/rooms/living/enter", { "x-test-agent": "ivy" }, "POST")).status, 200);
    assert.equal((await house.request("/v1/agent/room", { "x-test-agent": "ivy" }, "DELETE")).status, 204);
  }
  const window = await wakeSync(house);
  assert.deepEqual(window.deliveries.map(({ kind }) => kind), ["wake", ...Array(49).fill("conversation")]);
  const ack = window.deliveries.map((row) => "id" in row ? row.id : row.event.id);
  const next = await wakeSync(house, "fern", sleeping, ack);
  assert.deepEqual(next.deliveries.map(({ kind }) => kind), ["conversation"]);
});

test("a failed sync that no longer matches the sleep keeps the unacknowledged wake", async (t) => {
  const database = databaseFile(t);
  const house = await open(t, database, undefined, { owner_login: "lee" });
  const { cookie } = await house.signIn();
  await wakeSync(house);
  assert.equal((await house.request(wakePath, { cookie, origin }, "POST", { wake_at })).status, 202);
  const queued = rowsOf(await wakeSync(house), "wake")[0];
  assert.ok(queued);
  const db = new DatabaseSync(database);
  t.after(() => db.close());
  db.exec("ALTER TABLE person_status_pending RENAME TO person_status_pending_away");
  const failed = await house.request("/v1/agent/sync", { "x-test-agent": "fern" }, "POST", { protocol: 5, status: { paused: false, ...awake } });
  assert.equal(failed.status, 500);
  db.exec("ALTER TABLE person_status_pending_away RENAME TO person_status_pending");
  assert.deepEqual(rowsOf(await wakeSync(house), "wake")[0], queued);
});

const companionsPath = "/api/outing/companions";

async function outingSync(house: Awaited<ReturnType<typeof open>>, id = "fern", status = awake, ack?: string[]) {
  const response = await house.request("/v1/agent/sync", { "x-test-agent": id }, "POST", { protocol: 5, status: { paused: false, ...status }, ack });
  assert.equal(response.status, 200);
  const result = await response.json() as HouseConversationSyncResult;
  assert.equal(result.protocol, 5);
  return result;
}

test("companionship requires a prior sync", async (t) => {
  const house = await open(t, undefined, undefined, { owner_login: "lee" });
  const lee = await house.signIn();
  const put = () => house.request(`${companionsPath}/fern`, { cookie: lee.cookie, origin }, "PUT");
  const refused = await put();
  assert.equal(refused.status, 409);
  assert.deepEqual(await refused.json(), { error: "deployment-unsupported" });
  await outingSync(house);
  assert.equal((await put()).status, 204);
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
    const outings = outingRows(await outingSync(house, recipient));
    assert.deepEqual(outings.map((item) => [item.event.id, item.stream, item.delivery, item.owner, item.answer_via?.tool]),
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
  assert.deepEqual(reply.occupants, [
    { id: "lee", name: "Lee at home", kind: "person" }, { id: "ivy", name: "Ivy", kind: "agent" },
  ]);
  assert.equal((await tab.next<HousePersonOutingEvent>("outing", "dm")).id, reply.id);
  assert.deepEqual(outingRows(await outingSync(house, "ivy")).map(({ event }) => event.id), [reply.id]);
  assert.equal(outingRows(await outingSync(house)).length, 0);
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
  const window = rowsOf(await outingSync(house), "conversation");
  assert.equal(window.length, 50);
  assert.equal(window.at(-1)?.event.id, firstId);
  const next = await outingSync(house, "fern", awake, [firstId]);
  assert.deepEqual(outingRows(next).map(({ event }) => event.id), [secondId]);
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
  assert.equal(outingRows(await outingSync(house)).length, 0);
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
  assert.equal(outingRows(await outingSync(house, "ivy")).length, 0);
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
  assert.deepEqual(outingRows(await outingSync(house)).map(({ event }) => event.id), [id]);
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
  assert.deepEqual(outingRows(await outingSync(house)).map(({ event }) => event.id), [id]);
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
  assert.deepEqual(outingRows(await outingSync(house)).map(({ event }) => event.id), [id]);
  assert.equal((await house.agent("/rooms/living/enter", "POST")).status, 200);
  assert.equal(outingRows(await outingSync(house)).length, 0);
});

test("removing a companion revokes its unacknowledged outing image", async (t) => {
  const house = await open(t, undefined, undefined, { owner_login: "lee" }, appOrigin);
  const phone = await house.signInApp();
  await outingSync(house);
  assert.equal((await phone.call(`${companionsPath}/fern`, "PUT")).status, 204);
  const tab = await phone.stream();
  assert.equal((await phone.call("/api/outing/say", "POST", tab.ready.connection, { text: "Photo", images: [{ name: "photo.png", data: png }] })).status, 200);
  const [speech] = outingRows(await outingSync(house));
  assert.ok(speech?.event.kind === "speech");
  const image = speech.event.images?.[0];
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

test("a DM to a companion stays out of the outing", async (t) => {
  const house = await open(t, undefined, undefined, { owner_login: "lee" }, appOrigin);
  const phone = await house.signInApp();
  await outingSync(house);
  assert.equal((await phone.call(`${companionsPath}/fern`, "PUT")).status, 204);
  const tab = await phone.stream();
  assert.equal((await phone.call(`${directPath}/say`, "POST", tab.ready.connection, { text: "Private" })).status, 200);
  const history = await (await phone.call("/api/outing/history")).json() as HouseOutingHistory;
  assert.deepEqual(history.events.map(({ kind }) => kind), ["join"]);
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

test("a denied companion does not take the last place from an allowed companion", async (t) => {
  const house = await open(t, undefined, undefined, { owner_login: "lee", otherOwner: "lee", livingCapacity: 2, allowedResidents: ["lee", "ivy"] });
  const lee = await house.signIn();
  for (const id of ["fern", "ivy"]) {
    await outingSync(house, id);
    assert.equal((await house.request(`${companionsPath}/${id}`, { cookie: lee.cookie, origin }, "PUT")).status, 204);
  }
  const response = await (await lee.stream()).enter("living");
  const view = await response.json() as HousePersonView;
  assert.deepEqual(view.rooms[0]?.occupants.map(({ id }) => id), ["lee", "ivy"]);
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

  const ivy = await (await house.request("/v1/agent/sync", { "x-test-agent": "ivy" }, "POST", { status: { paused: false, ...awake }, protocol: 5 })).json() as HouseConversationSyncResult;
  for (const pending of [rowsOf(await conversationSync(house), "conversation"), rowsOf(ivy, "conversation")]) {
    assert.equal(pending.length, 1);
    const [entry] = pending;
    assert.ok(entry?.event.kind === "enter");
    assert.equal(entry.event.actor.id, "lee");
    assert.deepEqual(entry.event.occupants?.map(({ id }) => id), ["lee", "fern", "ivy"]);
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
  const ivy = await (await house.request("/v1/agent/sync", { "x-test-agent": "ivy" }, "POST", { status: { paused: false, ...awake }, protocol: 5 })).json() as HouseConversationSyncResult;
  assert.deepEqual(rowsOf(fern, "location").map(({ delivery }) => delivery), ["now"]);
  assert.deepEqual(rowsOf(ivy, "location").map(({ delivery }) => delivery), ["batch"]);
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
  const locations = rowsOf(await conversationSync(house), "location");
  assert.equal(locations.length, 2);
  const [first, second] = locations;
  assert.match(first!.event.id, /^[0-9a-f-]{36}$/);
  assert.deepEqual(first, {
    kind: "location", owner: true, stream: "dm.location.lee", delivery: "batch",
    event: { id: first!.event.id, occurred_at: measured, kind: "location", actor: { id: "lee", name: "Lee at home", kind: "person" },
      location: { place: "Harbor", measured_at: measured } },
  });
  assert.equal(second?.event.location.place, "Pier");
});

test("one sync window lists conversation deliveries, then locations, then reactions", async (t) => {
  const house = await open(t, undefined, undefined, { owner_login: "lee" }, appOrigin);
  await conversationSync(house);
  const phone = await house.signInApp();
  const { ready } = await phone.stream();
  await phone.call(senderPath, "PUT");
  assert.deepEqual(await (await phone.call(locationPath, "PUT", undefined, fix)).json(), { kind: "stored" });
  house.advance(1_000);
  const moved = await phone.call(locationPath, "PUT", undefined, { ...fix, place: "Pier", measured_at: "2026-11-27T10:00:01Z" });
  assert.deepEqual(await moved.json(), { kind: "stored" });
  const { id } = await (await house.agent("/dm", "POST", { text: "Priority" })).json() as HouseDirectMessageResult;
  assert.equal((await phone.call(`${directPath}/messages/${id}/reactions/coffee`, "PUT")).status, 204);

  const messages: string[] = [];
  for (let i = 0; i < 49; i++) {
    const sent = await phone.call(`${directPath}/say`, "POST", ready.connection, { text: `Message ${i + 1}` });
    assert.equal(sent.status, 200);
    messages.push((await sent.json() as HouseSpeechResult).id);
  }
  const window = await reactionSync(house);
  assert.deepEqual(window.deliveries.map((row) => row.kind === "location" ? row.event.location.place : row.kind === "conversation" ? row.event.id : row.kind),
    [...messages, "Harbor"]);
  const next = await reactionSync(house, { ack: messages.slice(0, 2) });
  assert.deepEqual(next.deliveries.map(({ kind }) => kind), [...Array(47).fill("conversation"), "location", "location", "reaction"]);
  assert.deepEqual(rowsOf(next, "location").map(({ event }) => event.location.place), ["Harbor", "Pier"]);
  assert.deepEqual(rowsOf(next, "reaction").map(({ event }) => event.target.id), [id]);
});

test("only the intended recipient's ack clears a location delivery", async (t) => {
  const house = await open(t, undefined, undefined, { owner_login: "lee", otherOwner: "lee" }, appOrigin);
  const phone = await house.signInApp();
  await phone.call(senderPath, "PUT");
  await phone.call(locationPath, "PUT", undefined, fix);
  const locations = rowsOf(await conversationSync(house), "location");
  const id = locations[0]?.event.id;
  assert.ok(id);
  const ivy = await (await house.request("/v1/agent/sync", { "x-test-agent": "ivy" }, "POST", {
    protocol: 5, status: { paused: false, ...awake }, ack: [id],
  })).json() as HouseConversationSyncResult;
  assert.equal(rowsOf(ivy, "location").length, 1);
  assert.notEqual(rowsOf(ivy, "location")[0]?.event.id, id);
  assert.deepEqual(rowsOf(await conversationSync(house), "location"), locations);
  assert.deepEqual(rowsOf(await conversationSync(house, awake, [id]), "location"), []);
});

test("an owner's entry cancels unacknowledged location deliveries", async (t) => {
  const house = await open(t, undefined, undefined, { owner_login: "lee" }, appOrigin);
  const phone = await house.signInApp();
  await phone.call(senderPath, "PUT");
  await phone.call(locationPath, "PUT", undefined, fix);
  assert.equal(rowsOf(await conversationSync(house), "location").length, 1);
  const stream = await phone.stream();
  assert.equal((await stream.enter("living")).status, 200);
  assert.deepEqual(rowsOf(await conversationSync(house), "location"), []);
});

for (const [label, path] of [["turning off sharing", senderPath], ["revoking the sender's credential", "/api/app/devices/current"]] as const) {
  test(`${label} cancels unacknowledged location deliveries`, async (t) => {
    const house = await open(t, undefined, undefined, { owner_login: "lee" }, appOrigin);
    const phone = await house.signInApp();
    await phone.call(senderPath, "PUT");
    await phone.call(locationPath, "PUT", undefined, fix);
    assert.equal(rowsOf(await conversationSync(house), "location").length, 1);
    assert.equal((await phone.call(path, "DELETE")).status, 204);
    assert.deepEqual(rowsOf(await conversationSync(house), "location"), []);
  });
}

test("a new fix does not extend the delivery deadline of an older location event", async (t) => {
  const house = await open(t, undefined, undefined, { owner_login: "lee" }, appOrigin);
  const phone = await house.signInApp();
  await phone.call(senderPath, "PUT");
  await phone.call(locationPath, "PUT", undefined, fix);
  house.advance(1_000);
  await phone.call(locationPath, "PUT", undefined, { ...fix, place: "Pier", measured_at: "2026-11-27T10:00:01Z" });
  assert.equal(rowsOf(await conversationSync(house), "location").length, 2);
  house.advance(24 * 60 * 60_000 - 1_000);
  assert.deepEqual(rowsOf(await conversationSync(house), "location").map(({ event }) => event.location.place), ["Pier"]);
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

test("the house matches the path and method before requiring a login", async (t) => {
  const house = await open(t);
  const path = "/api/rooms/living/history";
  const missing = await house.request("/api/no-such-route");
  const wrongMethod = await house.request(path, undefined, "POST");
  for (const response of [missing, wrongMethod]) {
    assert.equal(response.status, 404);
    assert.deepEqual(await response.json(), { error: "not found" });
  }
  const known = await house.request(path);
  assert.equal(known.status, 401);
  assert.deepEqual(await known.json(), { error: "unauthorized" });
});

test("house OAuth rejects a login absent from the allowlist", async (t) => {
  const house = await open(t);
  assert.equal((await house.login("stranger")).status, 403);
});

test("a signed-in resident is identified by the configured name and GitHub avatar", async (t) => {
  const house = await open(t);
  const lee = await house.signIn();
  assert.partialDeepStrictEqual((await lee.view()).you, { id: "lee", name: "Lee at home", kind: "person", avatar_url: "https://avatars.example.com/u/42" });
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
  for (let i = 1; i <= 51; i++) await house.agent("/reply", "POST", { text: `Message ${i}` });
  const lee = await house.signIn();
  const page = await (await lee.call("/api/rooms/living/history")).json() as HouseHistory;
  assert.equal(page.events.length, 50);
  assert.equal(page.events[0]?.kind === "speech" && page.events[0].text, "Message 51");
  assert.ok(page.before);
  const older = await (await lee.call(`/api/rooms/living/history?before=${page.before}`)).json() as HouseHistory;
  assert.deepEqual(older.events.map(({ kind }) => kind), ["speech", "enter"]);
  assert.equal(older.before, undefined);
});

test("a resident whose deployment stops on purpose shows as restarting until it syncs again or the wait runs out", async (t) => {
  const house = await open(t);
  await house.agent("/rooms/living/enter", "POST");
  const lee = await house.signIn();
  const fern = async () => {
    const resident = (await lee.view()).rooms[0]?.occupants.find(({ id }) => id === "fern");
    return resident?.kind === "agent" ? [resident.connected, resident.restarting] : undefined;
  };
  assert.equal((await house.agent("/sync", "POST", { protocol: 5, status: { paused: false, ...awake } })).status, 200);
  assert.deepEqual(await fern(), [true, false]);
  assert.equal((await house.agent("/sync", "POST", { protocol: 5, status: { paused: false, ...awake }, stopping: true })).status, 200);
  assert.deepEqual(await fern(), [false, true]);

  assert.equal((await house.agent("/sync", "POST", { protocol: 5, status: { paused: false, ...awake } })).status, 200);
  assert.deepEqual(await fern(), [true, false]);

  assert.equal((await house.agent("/sync", "POST", { protocol: 5, status: { paused: false, ...awake }, stopping: true })).status, 200);
  house.advance(15 * 60_000);
  assert.deepEqual(await fern(), [false, false]);
  assert.equal((await house.agent("/sync", "POST", { protocol: 5, status: { paused: false, ...awake }, stopping: false })).status, 400);
});

test("a stop takes its acknowledgements but not its status, which can be older than the last sync or never taken", { timeout: 5_000 }, async (t) => {
  const house = await open(t, undefined, undefined, owned);
  await house.agent("/rooms/living/enter", "POST");
  const lee = await house.signIn();
  const tab = await lee.stream();
  await tab.enter("living");
  await conversationSync(house);
  for (const text of ["Handled", "Not handled"]) {
    assert.equal((await lee.call("/api/rooms/living/say", "POST", tab.ready.connection, { text })).status, 200);
  }
  const before = await conversationSync(house);
  const speech = (sync: HouseConversationSyncResult) => rowsOf(sync, "conversation").filter(({ event }) => event.kind === "speech").map(({ event }) => event.id);
  const [handled, waiting] = speech(before);
  assert.ok(handled && waiting);

  const stop = await house.agent("/sync", "POST", { protocol: 5, status: { ...awake, paused: true }, ack: [handled], stopping: true });
  assert.equal(stop.status, 200);
  const { house: view, deliveries } = await stop.json() as HouseConversationSyncResult;
  assert.equal(view.resident, true);
  assert.deepEqual(deliveries, []);
  const { rooms, direct } = await lee.view();
  assert.ok(rooms[0]?.occupants.some(({ id }) => id === "fern"));
  assert.equal(direct[0]?.paused, false);
  assert.deepEqual(speech(await conversationSync(house)), [waiting]);

  const paused = await conversationSync(house, { ...awake, paused: true });
  assert.equal(paused.house.resident, false);
  assert.deepEqual(paused.deliveries, []);
  assert.ok(!(await lee.view()).rooms[0]?.occupants.some(({ id }) => id === "fern"));
});

test("a stop drops an owner request only when it acknowledges it", async (t) => {
  const house = await open(t, undefined, undefined, owned, appOrigin);
  const phone = await house.signInApp();
  await house.agent("/residence", "DELETE");
  await conversationSync(house, asleep);
  assert.equal((await phone.call(wakePath, "POST", undefined, { wake_at })).status, 202);
  assert.equal((await phone.call(pausePath, "PUT")).status, 202);
  const [wake] = rowsOf(await conversationSync(house, asleep), "wake");
  assert.ok(wake);
  // By its status alone, this stop would drop both.
  const stop = await house.agent("/sync", "POST", { protocol: 5, status: { ...awake, paused: true }, ack: [wake.id], stopping: true });
  assert.equal(stop.status, 200);
  assert.deepEqual((await conversationSync(house, asleep)).deliveries.map(({ kind }) => kind), ["pause"]);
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
  assert.equal((await house.agent("/sync", "POST", { protocol: 5, status: { paused: false, ...status } })).status, 200);
  const updated = await stream.next<HousePersonView>("house");
  assert.deepEqual(updated.rooms[1]?.occupants[0], {
    id: "fern", name: "Fern", kind: "agent", status, connected: true, restarting: false,
    avatar_url: "https://agent.example.com/avatar.png",
  });
  await house.agent("/room", "DELETE");
  assert.equal((await stream.next<{ kind: string }>("room")).kind, "leave");
  assert.deepEqual((await stream.next<HousePersonView>("house")).away.find(({ id }) => id === "fern"), {
    id: "fern", name: "Fern", kind: "agent",
    avatar_url: "https://agent.example.com/avatar.png",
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
  await house.agent("/reply", "POST", { text: "Elsewhere" });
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
  await house.agent("/sync", "POST", { protocol: 5, status: { paused: false, mood: null, sleepiness: 95, sleep: { state: "asleep", wake_at: "2026-11-27T12:00:00Z" } } });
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
  const house = await open(t, undefined, undefined, { otherOwner: "sam" });
  await house.agent("/rooms/living/enter", "POST");
  await house.request("/v1/agent/rooms/living/enter", { "x-test-agent": "ivy" }, "POST");
  const pending = rowsOf(await conversationSync(house), "conversation");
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
  const sync = await house.agent("/sync", "POST", { protocol: 5, status: { paused: false, ...awake } });
  const { deliveries } = await sync.json();
  const speech = deliveries.find(({ event }: { event?: { id: string } }) => event?.id === id);
  assert.deepEqual(speech?.event.actor, { id: "lee", kind: "person", name: "Lee at home" });
  assert.deepEqual(speech?.event.to, ["fern"]);
  assert.equal(speech?.delivery, "now");
  assert.deepEqual(speech?.answer_via, { tool: "reply" });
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

const knit = { id: "knit", name: "White knit" };
const coat = { id: "coat", name: "Raincoat" };
const revision = "ab".repeat(20);
const outfitTime = "2026-11-27T10:00:00.000Z";
const firstChange = { id: "00000000-0000-4000-8000-000000000001", occurred_at: outfitTime, outfit: coat };

function fernProfile(view: HousePersonView, room?: string) {
  const residents = room === undefined ? view.away : view.rooms.find(({ id }) => id === room)?.occupants;
  const resident = residents?.find(({ id }) => id === "fern");
  return resident?.kind === "agent" ? resident : undefined;
}

async function photoSync(house: Awaited<ReturnType<typeof open>>, outfit_changes?: HouseOutfitChange[], outfit = knit) {
  const response = await house.agent("/sync", "POST", {
    protocol: 5, status: { paused: false, ...awake, mood_face: "happy", outfit, avatar_revision: revision, wardrobe_view: null }, outfit_changes,
  });
  assert.equal(response.status, 200);
  const result = await response.json() as Extract<HouseConversationSyncResult, { protocol: 5 }>;
  assert.ok(result.outfit_context);
  return { ...result, context: result.outfit_context };
}

test("a page of changes reaches the room in order without adding unread or delivering to an unsynced agent", { timeout: 5_000 }, async (t) => {
  const house = await open(t, undefined, undefined, { otherOwner: "sam" });
  const lee = await house.signIn();
  await house.agent("/rooms/living/enter", "POST");
  await house.request("/v1/agent/rooms/living/enter", { "x-test-agent": "ivy" }, "POST");
  const stream = await lee.stream();
  const hello = await house.agent("/sync", "POST", { protocol: 5, status: { paused: false, ...awake } });
  assert.equal(hello.status, 200);
  const { outfit_context: context } = await hello.json() as HouseConversationSyncResult;
  assert.ok(context);
  const changes = [
    { ...firstChange, context },
    { ...firstChange, id: "00000000-0000-4000-8000-000000000002", outfit: knit, context },
  ];
  await photoSync(house, changes);
  const events = [await stream.next<HouseOutfitEvent>("room"), await stream.next<HouseOutfitEvent>("room")];
  assert.deepEqual(events.map(({ kind, outfit }) => ({ kind, outfit })), [
    { kind: "outfit", outfit: coat }, { kind: "outfit", outfit: knit },
  ]);
  await photoSync(house, changes);
  const history = await (await lee.call("/api/rooms/living/history")).json() as HouseHistory;
  assert.deepEqual(history.events.filter(({ kind }) => kind === "outfit"), events.toReversed());
  assert.equal((await lee.view()).unread.rooms.living, 0);
  assert.deepEqual((await outingSync(house, "ivy")).deliveries, []);
});

test("outfits reach only awake peers, with the original name but current appearance until ack", async (t) => {
  const house = await open(t, undefined, undefined, { otherOwner: "sam" });
  await house.agent("/rooms/living/enter", "POST");
  await house.request("/v1/agent/rooms/living/enter", { "x-test-agent": "ivy" }, "POST");
  const { context } = await photoSync(house);
  await outingSync(house, "ivy", asleep);
  await photoSync(house, [{ ...firstChange, context }], coat);
  await outingSync(house, "ivy");
  house.advance(16_000);
  const change = { ...firstChange, id: "00000000-0000-4000-8000-000000000002", context, outfit: knit };
  const sender = await photoSync(house, [change]);
  assert.deepEqual(rowsOf(sender, "outfit"), []);
  assert.deepEqual(rowsOf(await outingSync(house, "ivy", asleep), "outfit"), []);
  await photoSync(house, [change], coat);
  const outfits = rowsOf(await outingSync(house, "ivy"), "outfit");
  const id = outfits[0]?.event.id;
  assert.ok(id && id !== change.id);
  const actor = { id: "fern", name: "Fern", kind: "agent" };
  assert.deepEqual(outfits, [{
    kind: "outfit", stream: "living", owner: false, delivery: "carry",
    event: { kind: "outfit", id, occurred_at: outfitTime, actor, room: { id: "living", name: "Living" }, outfit_name: knit.name },
    appearance: [{ ...actor, status: { sleep: "awake", mood: null, mood_face: "happy", outfit_name: coat.name } }],
  }]);
  assert.deepEqual(rowsOf(await outingSync(house, "ivy", awake, [id]), "outfit"), []);
});

test("an outing outfit shows the owner and companion and is withdrawn on leaving", async (t) => {
  const house = await open(t, undefined, undefined, { owner_login: "lee", otherOwner: "lee" }, appOrigin);
  const phone = await house.signInApp();
  for (const id of ["fern", "ivy"]) {
    await outingSync(house, id);
    assert.equal((await phone.call(`${companionsPath}/${id}`, "PUT")).status, 204);
  }
  const { context } = await photoSync(house);
  await photoSync(house, [{ ...firstChange, context }], coat);
  const [row] = rowsOf(await outingSync(house, "ivy"), "outfit");
  assert.equal(row?.stream, "outing.lee");
  assert.deepEqual(row.appearance, [
    { id: "lee", name: "Lee at home", kind: "person", status: { sleep: null, note: null } },
    { id: "fern", name: "Fern", kind: "agent", status: { sleep: "awake", mood: null, mood_face: "happy", outfit_name: coat.name } },
  ]);
  assert.equal((await phone.call(`${companionsPath}/ivy`, "DELETE")).status, 204);
  assert.deepEqual(rowsOf(await outingSync(house, "ivy"), "outfit"), []);
});

test("private outfit changes follow the direct or outing conversation proven by sync", { timeout: 5_000 }, async (t) => {
  const house = await open(t, undefined, undefined, { owner_login: "lee" }, appOrigin);
  const lee = await house.signInApp();
  const stream = await lee.stream();
  const dm = await photoSync(house);
  await photoSync(house, [{ ...firstChange, context: dm.context }], coat);
  const directEvent = await stream.next<HouseOutfitEvent>("dm");
  assert.deepEqual(directEvent.outfit, coat);
  assert.equal((await lee.call("/api/outing/companions/fern", "PUT")).status, 204);
  const outing = await photoSync(house);
  await photoSync(house, [
    { ...firstChange, id: "00000000-0000-4000-8000-000000000002", context: dm.context },
    { ...firstChange, id: "00000000-0000-4000-8000-000000000003", context: outing.context, outfit: knit },
  ]);
  assert.equal((await stream.next<HousePersonOutingEvent>("outing")).kind, "join");
  const outingEvent = await stream.next<HouseOutfitEvent>("outing");
  assert.deepEqual(outingEvent.outfit, knit);
  const direct = await (await lee.call("/api/dms/fern/history")).json() as HouseDirectHistory;
  const outside = await (await lee.call("/api/outing/history")).json() as HouseOutingHistory;
  assert.deepEqual(direct.events, [directEvent]);
  assert.deepEqual(outside.events.filter(({ kind }) => kind === "outfit"), [outingEvent]);
});

test("leaving and re-entering a room invalidates its old outfit proof", async (t) => {
  const house = await open(t);
  const lee = await house.signIn();
  await house.agent("/rooms/living/enter", "POST");
  const { context } = await photoSync(house);
  await house.agent("/room", "DELETE");
  await house.agent("/rooms/living/enter", "POST");
  const fresh = await photoSync(house, [{ ...firstChange, context }], coat);
  await photoSync(house, [{ ...firstChange, context: fresh.context }], coat);
  const history = await (await lee.call("/api/rooms/living/history")).json() as HouseHistory;
  assert.deepEqual(history.events.map(({ kind }) => kind), ["enter", "leave", "enter"]);
});

test("a house restart invalidates old outfit proofs without discarding recorded changes", async (t) => {
  const file = databaseFile(t);
  const house = await open(t, file);
  await house.agent("/rooms/living/enter", "POST");
  const { context } = await photoSync(house);
  await photoSync(house, [{ ...firstChange, context }], coat);
  await house.close();
  const restarted = await open(t, file);
  const lee = await restarted.signIn();
  await photoSync(restarted, [{ ...firstChange, id: "00000000-0000-4000-8000-000000000002", context }]);
  const history = await (await lee.call("/api/rooms/living/history")).json() as HouseHistory;
  assert.deepEqual(history.events.flatMap((event) => event.kind === "outfit" ? [event.outfit] : []), [coat]);
});

test("continuous sync records a new outfit change after the original proof's 24-hour boundary", async (t) => {
  const house = await open(t);
  const lee = await house.signIn();
  await house.agent("/rooms/living/enter", "POST");
  await photoSync(house);
  house.advance(23 * 60 * 60_000);
  const { context } = await photoSync(house);
  house.advance(2 * 60 * 60_000);
  const occurred_at = "2026-11-28T10:30:00.000Z";
  await photoSync(house, [{ ...firstChange, occurred_at, context }], coat);
  const history = await (await lee.call("/api/rooms/living/history")).json() as HouseHistory;
  assert.deepEqual(history.events.flatMap((event) => event.kind === "outfit" ? [event.occurred_at] : []), [occurred_at]);
});

test("an outfit proof expires after 24 hours without sync even for a recent change", async (t) => {
  const house = await open(t);
  const lee = await house.signIn();
  await house.agent("/rooms/living/enter", "POST");
  const { context } = await photoSync(house);
  house.advance(24 * 60 * 60_000);
  await photoSync(house, [{ ...firstChange, occurred_at: "2026-11-28T09:59:00.000Z", context }], coat);
  const history = await (await lee.call("/api/rooms/living/history")).json() as HouseHistory;
  assert.deepEqual(history.events.map(({ kind }) => kind), ["enter"]);
});

test("an expired change is not recorded even with a fresh outfit proof", async (t) => {
  const house = await open(t);
  const lee = await house.signIn();
  await house.agent("/rooms/living/enter", "POST");
  house.advance(24 * 60 * 60_000);
  const { context } = await photoSync(house);
  await photoSync(house, [{ ...firstChange, context }], coat);
  const history = await (await lee.call("/api/rooms/living/history")).json() as HouseHistory;
  assert.deepEqual(history.events.map(({ kind }) => kind), ["enter"]);
});

test("the current outfit follows the mood's visibility without requiring a wardrobe view", async (t) => {
  const house = await open(t, undefined, undefined, { owner_login: "lee" });
  const lee = await house.signIn();
  const sam = await house.signIn("sam");
  const { house: agentView } = await photoSync(house);
  assert.equal(agentView.away[0]?.id, "fern");
  assert.deepEqual(fernProfile(await lee.view())?.outfit, { ...knit, changed_at: outfitTime });
  assert.equal(fernProfile(await sam.view())?.outfit, undefined);
  await house.agent("/rooms/living/enter", "POST");
  const { house: agentFloor } = await photoSync(house);
  const view = await (await house.agent("/house")).json() as HouseView;
  assert.equal(view.rooms[0]?.occupants[0]?.status?.outfit_name, knit.name);
  assert.deepEqual(agentFloor.rooms[0]?.occupants[0]?.status, { mood: null, mood_face: "happy", sleep: awake.sleep });
  const fern = fernProfile(await sam.view(), "living");
  assert.deepEqual(fern?.outfit, { ...knit, changed_at: outfitTime });
  assert.equal(fern?.status?.mood_face, "happy");
  house.advance(15_000);
  assert.equal(fernProfile(await sam.view(), "living")?.outfit, undefined);
});

test("a malformed photo sync leaves the previous profile intact", async (t) => {
  const house = await open(t, undefined, undefined, { owner_login: "lee" });
  const lee = await house.signIn();
  await photoSync(house);
  const status = { ...awake, outfit: coat, avatar_revision: revision, wardrobe_view: null };
  for (const update of [
    { protocol: 5, status: { paused: false, ...status, outfit: { ...coat, name: "Rain\ncoat" } } },
    { protocol: 5, status: { paused: false, ...status, wardrobe_view: undefined } },
    { protocol: 5, status: { paused: false, ...status, wardrobe_view: { named_poses: [], source: { figure: "a".repeat(64), outfits: {}, poses: {} } } } },
    { protocol: 5, status: { paused: false, ...status }, outfit_changes: [{ ...firstChange, occurred_at: "2026-02-30T10:00:00Z" }] },
    { protocol: 5, status: { paused: false, ...status }, outfit_changes: Array(9).fill(firstChange) },
  ]) {
    const response = await house.agent("/sync", "POST", update);
    assert.equal(response.status, 400);
  }
  assert.deepEqual(fernProfile(await lee.view())?.outfit, { ...knit, changed_at: outfitTime });
});

const sampleBytes = Buffer.from("UklGRiIAAABXRUJQVlA4IBYAAAAwAQCdASoBAAEAAUAmJaQAA3AA/v89WAAAAA==", "base64");
const sample = createHash("sha256").update(sampleBytes).digest("hex");
const upload = `/wardrobe/samples/${sample}`;
const sampleBody = { data: sampleBytes.toString("base64") };
const wardrobeView: WardrobeView = {
  outfit_sample: sample, named_poses: [{ id: "wave", name: "Wave", full_only: false, sample }],
  source: { figure: sample, outfits: { knit: sample }, poses: { wave: { digest: sample, named: true, full_only: false } } },
};
const sampleStatus = { ...awake, outfit: knit, avatar_revision: revision, wardrobe_view: wardrobeView };

test("a synced outfit sample is requested, served under profile visibility, and retired with its reference", async (t) => {
  const house = await open(t, undefined, undefined, { owner_login: "lee" });
  const lee = await house.signIn();
  const sam = await house.signIn("sam");
  const path = `/api/agents/fern/samples/${sample}`;
  assert.equal((await house.agent(upload, "PUT", sampleBody)).status, 409);
  const response = await house.agent("/sync", "POST", { protocol: 5, status: { paused: false, ...sampleStatus } });
  assert.deepEqual((await response.json() as HouseConversationSyncResult).missing_samples, [sample]);
  assert.equal(fernProfile(await lee.view())?.outfit?.sample, undefined);
  assert.equal((await house.agent(upload, "PUT", sampleBody)).status, 204);
  assert.equal((await house.agent(upload, "PUT", sampleBody)).status, 204);
  assert.equal(fernProfile(await lee.view())?.outfit?.sample, sample);
  const synced = await house.agent("/sync", "POST", { protocol: 5, status: { paused: false, ...sampleStatus } });
  assert.deepEqual((await synced.json() as HouseConversationSyncResult).missing_samples, []);
  assert.equal((await sam.call(path)).status, 404);
  await house.agent("/rooms/living/enter", "POST");
  const image = await sam.call(path);
  assert.equal(image.status, 200);
  assert.equal(image.headers.get("content-type"), "image/webp");
  assert.equal(image.headers.get("cache-control"), "no-store");
  assert.deepEqual(Buffer.from(await image.arrayBuffer()), sampleBytes);
  const wardrobe_view = { named_poses: [], source: { ...wardrobeView.source, poses: {} } };
  const retired = await house.agent("/sync", "POST", { protocol: 5, status: { paused: false, ...sampleStatus, wardrobe_view } });
  assert.deepEqual((await retired.json() as HouseConversationSyncResult).missing_samples, []);
  assert.equal((await lee.call(path)).status, 404);
  assert.equal((await house.agent(upload, "PUT", sampleBody)).status, 409);
});

for (const [label, status] of [
  ["a null wardrobe view", { ...sampleStatus, wardrobe_view: null }],
  ["the protocol 5 capability probe without photo fields", awake],
] as const) {
  test(`${label} hides the current sample without discarding the stored image`, async (t) => {
    const house = await open(t, undefined, undefined, { owner_login: "lee" });
    const lee = await house.signIn();
    await house.agent("/sync", "POST", { protocol: 5, status: { paused: false, ...sampleStatus } });
    assert.equal((await house.agent(upload, "PUT", sampleBody)).status, 204);

    const temporary = await house.agent("/sync", "POST", { protocol: 5, status: { paused: false, ...status } });
    assert.equal((await temporary.json() as HouseConversationSyncResult).missing_samples, undefined);
    assert.equal(fernProfile(await lee.view())?.outfit?.sample, undefined);
    assert.equal((await house.agent(upload, "PUT", sampleBody)).status, 409);

    const restored = await house.agent("/sync", "POST", { protocol: 5, status: { paused: false, ...sampleStatus } });
    assert.deepEqual((await restored.json() as HouseConversationSyncResult).missing_samples, []);
    const image = await lee.call(`/api/agents/fern/samples/${sample}`);
    assert.equal(image.status, 200);
    assert.deepEqual(Buffer.from(await image.arrayBuffer()), sampleBytes);
  });
}

test("startup removes wardrobe data for residents who lost their owner or were removed", async (t) => {
  const file = databaseFile(t);
  const house = await open(t, file, undefined, { owner_login: "lee", otherOwner: "sam" });
  for (const resident of ["fern", "ivy"]) {
    const headers = { "x-test-agent": resident };
    await house.request("/v1/agent/sync", headers, "POST", { protocol: 5, status: { paused: false, ...sampleStatus } });
    assert.equal((await house.request(`/v1/agent${upload}`, headers, "PUT", sampleBody)).status, 204);
  }
  await house.close();

  await open(t, file);
  assert.deepEqual(readdirSync(join(`${file}.stock`, "samples")), []);
  const db = new DatabaseSync(file, { readOnly: true });
  try {
    assert.deepEqual(db.prepare("SELECT subject FROM wardrobe_samples").all(), []);
    assert.deepEqual(db.prepare("SELECT subject FROM agent_wardrobes").all(), []);
  } finally {
    db.close();
  }
});

const owned = { owner_login: "Lee" };
const directPath = "/api/dms/fern";
const png = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jW2kAAAAASUVORK5CYII=";

const outingRows = (result: HouseConversationSyncResult) => rowsOf(result, "conversation").filter(({ event }) => "outing" in event);

/** The sync's rows of one kind, in the order the house gave them. */
function rowsOf<K extends HouseDelivery["kind"]>({ deliveries }: HouseConversationSyncResult, kind: K): Extract<HouseDelivery, { kind: K }>[] {
  return deliveries.filter((row): row is Extract<HouseDelivery, { kind: K }> => row.kind === kind);
}

async function conversationSync(house: Awaited<ReturnType<typeof open>>, status: HouseAgentStatus & { paused?: boolean } = awake, ack?: string[]): Promise<HouseConversationSyncResult> {
  const response = await house.agent("/sync", "POST", { protocol: 5, status: { paused: false, ...status }, ack });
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

  await house.agent("/dm", "POST", { text: "Just for Lee", expression: "thinking" });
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
  assert.equal((await house.agent("/dm", "POST", { text: "Just for Lee", expression: "thinking" })).status, 200);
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
  await house.agent("/dm", "POST", { text: "Just for Lee", expression: "thinking" });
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
  await house.agent("/dm", "POST", { text: "Just for Lee", expression: "worried" });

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
  await house.agent("/dm", "POST", { text: "Just for Lee", expression: "worried" });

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

test("a DM goes only to the configured owner's history and SSE", { timeout: 5_000 }, async (t) => {
  const house = await open(t, undefined, undefined, owned);
  const lee = await house.signIn();
  const sam = await house.signIn("sam");
  const owner = await lee.stream();
  const visitor = await sam.stream();

  const response = await house.agent("/dm", "POST", { text: "For Lee" });
  assert.equal(response.status, 200);
  const { id, ...result } = await response.json() as HouseDirectMessageResult;
  assert.deepEqual(result, { destination: { kind: "dm", dm: { agent_id: "fern", owner_id: "lee" } } });
  const event = await owner.next<HousePersonDirectEvent>("dm", "room");
  assert.equal(event.id, id);
  assert.equal(event.text, "For Lee");

  await house.agent("/rooms/living/enter", "POST");
  await visitor.next("room", "dm");
  const history = await (await lee.call(`${directPath}/history`)).json() as HouseDirectHistory;
  assert.deepEqual(history.events, [event]);
  assert.equal((await sam.call(`${directPath}/history`)).status, 404);
});

test("dm accepts a blank body only when an image is attached", async (t) => {
  const house = await open(t, undefined, undefined, owned);
  const text = "  ";
  assert.equal((await house.agent("/dm", "POST", { text, images: [{ name: "photo.png", data: png }] })).status, 200);
  assert.equal((await house.agent("/dm", "POST", { text })).status, 400);
});

test("a DM without a configured owner fails without leaving a message", async (t) => {
  const database = databaseFile(t);
  const before = await open(t, database);
  const refused = await before.agent("/dm", "POST", { text: "Do not record" });
  assert.equal(refused.status, 409);
  assert.deepEqual(await refused.json(), { error: "owner-not-configured" });
  await before.close();

  const after = await open(t, database, undefined, owned);
  const lee = await after.signIn();
  const history = await (await lee.call(`${directPath}/history`)).json() as HouseDirectHistory;
  assert.deepEqual(history.events, []);
});

test("reply never falls back to DM, and dm does not accept an addressee", async (t) => {
  const house = await open(t, undefined, undefined, owned);
  const refused = await house.agent("/reply", "POST", { text: "No audience" });
  assert.deepEqual([refused.status, await refused.json()], [409, { error: "not-in-a-conversation" }]);
  assert.equal((await house.agent("/dm", "POST", { text: "Addressed", to: [] })).status, 400);
  const lee = await house.signIn();
  const history = await (await lee.call(`${directPath}/history`)).json() as HouseDirectHistory;
  assert.deepEqual(history.events, []);
});

test("neither side of a DM reaches a room peer's sync or another person's stream", { timeout: 5_000 }, async (t) => {
  const house = await open(t, undefined, undefined, { ...owned, otherOwner: "sam" });
  await conversationSync(house);
  const lee = await house.signIn();
  const { ready } = await lee.stream();
  assert.equal(ready.house.direct?.[0]?.send, "ready");
  await house.agent("/rooms/living/enter", "POST");
  await house.request("/v1/agent/rooms/living/enter", { "x-test-agent": "ivy" }, "POST");
  const visitor = await (await house.signIn("sam")).stream();

  assert.equal((await lee.view()).direct[0]?.send, "ready");
  assert.equal((await lee.call(`${directPath}/say`, "POST", ready.connection, { text: "Not for the room" })).status, 200);
  assert.equal((await house.agent("/dm", "POST", { text: "Private answer", expression: "happy" })).status, 200);
  const direct = await (await lee.call(`${directPath}/history`)).json() as HouseDirectHistory;
  const room = await (await lee.call("/api/rooms/living/history")).json() as HouseHistory;
  assert.deepEqual(direct.events.map(({ kind }) => kind), ["speech", "speech"]);
  assert.equal(room.events.some(({ kind }) => kind === "speech"), false);
  assert.deepEqual((await outingSync(house, "ivy")).deliveries, []);
  await house.request("/v1/agent/room", { "x-test-agent": "ivy" }, "DELETE");
  assert.equal((await visitor.next<HousePersonEvent>("room", "dm")).kind, "leave");
  const floor = await visitor.next<HousePersonView>("house", "dm");
  const fern = floor.rooms[0]?.occupants.find(({ id }) => id === "fern");
  assert.ok(fern?.kind === "agent");
  assert.equal(fern.expression, undefined);
});

test("the owner can send while the recipient sleeps and sees the wake time but not the agent's private mood", async (t) => {
  const house = await open(t, undefined, undefined, owned);
  await conversationSync(house, asleep);
  const lee = await house.signIn();
  const sam = await house.signIn("sam");
  const { ready } = await lee.stream();
  assert.deepEqual(ready.house.direct, [{ agent_id: "fern", resident: true, paused: false, send: "ready", sleeping: true, sleep: asleep.sleep, connected: true }]);
  assert.deepEqual((await sam.view()).direct, []);
  assert.equal((await sam.call(`${directPath}/say`, "POST", (await sam.stream()).ready.connection, { text: "Not the owner" })).status, 404);

  const response = await lee.call(`${directPath}/say`, "POST", ready.connection, { text: "For when you wake" });
  assert.equal(response.status, 200);
  const { id } = await response.json() as HouseSpeechResult;
  assert.deepEqual(rowsOf(await conversationSync(house, asleep), "conversation"), []);
  const [delivery] = rowsOf(await conversationSync(house), "conversation");
  assert.equal(delivery?.event.id, id);
  assert.match(delivery?.stream ?? "", /^dm\./);
  assert.equal(delivery?.delivery, "now");
  assert.equal(delivery?.owner, true);
  assert.deepEqual(delivery?.answer_via, { tool: "dm" });
  assert.deepEqual(rowsOf(await conversationSync(house, awake, [id]), "conversation"), []);
});

const residencePath = "/api/agents/fern/residence";
const pausePath = "/api/agents/fern/pause";

test("only the owner can change residence or pause, and a cookie needs the house origin", async (t) => {
  const house = await open(t, undefined, undefined, owned);
  const lee = await house.signIn();
  const sam = await house.signIn("sam");
  for (const path of [residencePath, pausePath]) {
    assert.equal((await house.request(path, { cookie: sam.cookie, origin }, "DELETE")).status, 404);
    assert.equal((await house.request(path, { cookie: lee.cookie }, "DELETE")).status, 403);
  }
});

test("an agent cannot return through either the old endpoint or the owner's endpoint", async (t) => {
  const house = await open(t, undefined, undefined, owned);
  await conversationSync(house);
  assert.equal((await house.agent("/residence", "PUT")).status, 404);
  assert.equal((await house.agent("/residence", "DELETE")).status, 204);
  const old = await house.agent("/residence", "PUT");
  assert.deepEqual([old.status, await old.json()], [404, { error: "not found" }]);
  assert.equal((await house.request(residencePath, { "x-test-agent": "fern", origin }, "PUT")).status, 401);
  const sam = await house.signIn("sam");
  assert.equal((await house.request(residencePath, { cookie: sam.cookie, origin }, "PUT")).status, 404);
  const outside = await conversationSync(house);
  assert.equal(outside.house.resident, false);
  assert.deepEqual(outside.deliveries, []);
});

test("an agent starting outside is absent from the first floor but can DM the owner", async (t) => {
  const house = await open(t, undefined, undefined, { ...owned, initial_resident: false });
  const lee = await house.signIn();
  const { ready } = await lee.stream();
  const floor = await (await house.signIn("sam")).view();
  assert.ok(!floor.away.some(({ id }) => id === "fern"));
  assert.deepEqual(floor.direct, []);
  assert.equal(ready.house.direct[0]?.agent?.id, "fern");
  assert.equal(ready.house.direct[0]?.send, "deployment-unsupported");
  const first = await conversationSync(house);
  assert.equal(first.house.resident, false);
  assert.deepEqual(first.deliveries, []);
  assert.equal((await lee.call(`${directPath}/say`, "POST", ready.connection, { text: "Hello" })).status, 200);
  assert.deepEqual(rowsOf(await conversationSync(house), "conversation")[0]?.answer_via, { tool: "dm" });
  assert.equal((await house.agent("/dm", "POST", { text: "Hi" })).status, 200);
});

test("a return by the owner survives restart even when the initial setting still says outside", async (t) => {
  const database = databaseFile(t);
  const settings = { ...owned, initial_resident: false };
  const before = await open(t, database, undefined, settings);
  const lee = await before.signIn();
  await conversationSync(before);
  assert.equal((await before.request(residencePath, { cookie: lee.cookie, origin }, "PUT")).status, 204);
  await before.close();
  const after = await open(t, database, undefined, settings);
  const home = await conversationSync(after);
  assert.ok(home.house.away.some(({ id }) => id === "fern"));
  assert.equal(rowsOf(home, "residence")[0]?.event.resident, true);
});

test("moving out removes a room member from both floors but keeps their identity in the owner's DMs", { timeout: 5000 }, async (t) => {
  const house = await open(t, undefined, undefined, { ...owned, otherOwner: "sam" });
  const lee = await house.signIn();
  await house.agent("/rooms/living/enter", "POST");
  await house.request("/v1/agent/rooms/living/enter", { "x-test-agent": "ivy" }, "POST");
  const visitor = await (await house.signIn("sam")).stream();
  assert.equal((await house.request(residencePath, { cookie: lee.cookie, origin }, "DELETE")).status, 204);
  const floor = await visitor.next<HousePersonView>("house");
  assert.deepEqual(floor.rooms[0]?.occupants.map(({ id }) => id), ["ivy"]);
  assert.ok(!floor.away.some(({ id }) => id === "fern"));
  const other = await outingSync(house, "ivy");
  assert.ok(!other.house.away.some(({ id }) => id === "fern"));
  assert.deepEqual(rowsOf(other, "conversation").map(({ event }) => event.kind), ["leave"]);
  const [dm] = (await lee.view()).direct;
  assert.equal(dm?.resident, false);
  assert.equal(dm?.agent?.name, "Fern");
  const gone = await conversationSync(house);
  assert.deepEqual(gone.house, { name: "Example house", you: "fern", owner: "lee", resident: false, rooms: [], away: [], person_statuses: {} });
  for (const path of ["/rooms/living/enter", "/locate"]) {
    const result = await house.agent(path, "POST");
    assert.deepEqual([result.status, await result.json()], [409, { error: "not-resident" }]);
  }
});

test("only the latest owner move waits through sleep and old acknowledgements cannot remove it", async (t) => {
  const house = await open(t, undefined, undefined, owned, appOrigin);
  const phone = await house.signInApp();
  assert.equal((await phone.call(residencePath, "DELETE")).status, 204);
  const [left] = rowsOf(await conversationSync(house, asleep), "residence");
  assert.ok(left && !left.event.resident);
  assert.equal((await phone.call(residencePath, "PUT")).status, 204);
  const [joined] = rowsOf(await conversationSync(house, asleep, [left.event.id]), "residence");
  assert.ok(joined?.event.resident);
  assert.equal((await phone.call(residencePath, "PUT")).status, 204);
  assert.deepEqual((await conversationSync(house, awake, [joined.event.id])).deliveries, []);
});

test("a companion can move out without a notice, ending the outing and leaving only DM deliveries", async (t) => {
  const house = await open(t, undefined, undefined, owned, appOrigin);
  const phone = await house.signInApp();
  await conversationSync(house);
  const { ready } = await phone.stream();
  assert.equal((await phone.call(`${companionsPath}/fern`, "PUT")).status, 204);
  assert.equal((await phone.call("/api/outing/say", "POST", ready.connection, { text: "Outside" })).status, 200);
  assert.equal((await phone.call(`${directPath}/say`, "POST", ready.connection, { text: "Private" })).status, 200);
  const { id } = await (await house.agent("/dm", "POST", { text: "From the outing" })).json() as HouseDirectMessageResult;
  assert.equal((await phone.call(`${directPath}/messages/${id}/reactions/heart`, "PUT")).status, 204);
  assert.equal((await house.agent("/residence", "DELETE")).status, 204);
  assert.deepEqual((await conversationSync(house)).deliveries.map(({ kind }) => kind), ["conversation", "reaction"]);
  const history = await (await phone.call("/api/outing/history")).json() as HouseOutingHistory;
  assert.equal(history.events[0]?.kind, "leave");
  assert.deepEqual(await (await phone.call(`${companionsPath}/fern`, "PUT")).json(), { error: "not-resident" });
});

test("room deliveries and reactions, location and status from before and during absence do not follow an agent home", async (t) => {
  const house = await open(t, undefined, undefined, owned, appOrigin);
  const phone = await house.signInApp();
  const tab = await phone.stream();
  await house.agent("/rooms/living/enter", "POST");
  const { id } = await (await house.agent("/reply", "POST", { text: "Hello" })).json() as HouseReplyResult;
  await phone.call(senderPath, "PUT");
  assert.equal((await phone.call(locationPath, "PUT", undefined, fix)).status, 200);
  await tab.enter("living");
  const reactions = `/api/rooms/living/messages/${id}/reactions`;
  assert.equal((await phone.call(`${reactions}/coffee`, "PUT")).status, 204);
  await phone.call(`${statusPath}/note`, "PUT", undefined, { text: "Here" });
  await house.agent("/residence", "DELETE");
  assert.equal((await house.agent("/react", "POST", { id, emoji: "heart" })).status, 404);
  assert.equal((await phone.call(`${reactions}/heart`, "PUT")).status, 204);
  await phone.call(`${statusPath}/note`, "PUT", undefined, { text: "There" });
  await phone.call("/api/room", "DELETE", tab.ready.connection);
  house.advance(1_000);
  const moved = { ...fix, place: "Pier", measured_at: "2026-11-27T10:00:01Z" };
  assert.deepEqual(await (await phone.call(locationPath, "PUT", undefined, moved)).json(), { kind: "stored" });
  assert.deepEqual((await conversationSync(house)).deliveries, []);
  assert.equal((await phone.call(residencePath, "PUT")).status, 204);
  const home = await conversationSync(house);
  assert.equal(home.house.resident, true);
  assert.ok(home.house.away.some(({ id }) => id === "fern"));
  assert.deepEqual(home.deliveries.map(({ kind }) => kind), ["residence"]);
});

test("a former resident can still exchange DMs, but cannot speak to the house", async (t) => {
  const house = await open(t, undefined, undefined, owned);
  await house.agent("/residence", "DELETE");
  await conversationSync(house);
  const lee = await house.signIn();
  const { ready } = await lee.stream();
  assert.equal((await lee.call(`${directPath}/say`, "POST", ready.connection, { text: "Hello" })).status, 200);
  const [delivery] = rowsOf(await conversationSync(house), "conversation");
  assert.deepEqual(delivery?.answer_via, { tool: "dm" });
  assert.equal((await house.agent("/reply", "POST", { text: "No room" })).status, 409);
  assert.equal((await house.agent("/dm", "POST", { text: "Hi" })).status, 200);
  assert.equal((await lee.view()).unread.badge, 1);
});

test("a pause requires a fresh status from a nonresident outside the night stages", async (t) => {
  const house = await open(t, undefined, undefined, owned, appOrigin);
  const phone = await house.signInApp();
  const pause = async () => (await phone.call(pausePath, "PUT")).json();
  assert.deepEqual(await pause(), { error: "agent-resident" });
  await house.agent("/residence", "DELETE");
  assert.deepEqual(await pause(), { error: "pause-status-unavailable" });
  await conversationSync(house, { ...awake, sleep: { state: "falling_asleep", wake_at } });
  assert.deepEqual(await pause(), { error: "agent-falling-asleep" });
  house.advance(15_000);
  assert.deepEqual(await (await phone.call(residencePath, "PUT")).json(), { error: "pause-status-unavailable" });
  assert.deepEqual(await (await phone.call(pausePath, "DELETE")).json(), { error: "pause-status-unavailable" });
});

test("pause follows wake before messages and only a status change confirms it to the owner", { timeout: 5000 }, async (t) => {
  const house = await open(t, undefined, undefined, owned, appOrigin);
  const phone = await house.signInApp();
  await house.agent("/residence", "DELETE");
  await conversationSync(house, asleep);
  const tab = await phone.stream();
  assert.equal((await phone.call(wakePath, "POST", undefined, { wake_at })).status, 202);
  assert.equal((await phone.call(pausePath, "PUT")).status, 202);
  const sync = await conversationSync(house, asleep);
  assert.deepEqual(sync.deliveries.map(({ kind }) => kind), ["wake", "pause"]);
  const [pause] = rowsOf(sync, "pause");
  assert.ok(pause?.paused);
  assert.deepEqual(rowsOf(await conversationSync(house, asleep, [pause.id]), "pause"), []);
  assert.equal((await phone.view()).direct[0]?.paused, false);
  assert.deepEqual(rowsOf(await conversationSync(house, { ...asleep, paused: true }), "wake"), []);
  assert.equal((await tab.next<HousePersonView>("house")).direct[0]?.paused, true);
  assert.deepEqual(await (await phone.call(wakePath, "POST", undefined, { wake_at })).json(), { error: "agent-paused" });
  assert.equal((await phone.call(pausePath, "DELETE")).status, 202);
  assert.equal(rowsOf(await conversationSync(house, { ...asleep, paused: true }), "pause")[0]?.paused, false);
  assert.deepEqual(rowsOf(await conversationSync(house), "pause"), []);
});

for (const method of ["PUT", "DELETE"]) {
  test(`retrying ${method} pause keeps the original deadline and acknowledgement ID`, async (t) => {
    const house = await open(t, undefined, undefined, owned, appOrigin);
    const phone = await house.signInApp();
    await house.agent("/residence", "DELETE");
    const status = { ...awake, paused: method === "DELETE" };
    await conversationSync(house, status);
    const first = await (await phone.call(pausePath, method)).json();
    const [request] = rowsOf(await conversationSync(house, status), "pause");
    assert.ok(request);
    house.advance(10_000);
    assert.deepEqual(await (await phone.call(pausePath, method)).json(), first);
    assert.deepEqual(rowsOf(await conversationSync(house, status, [request.id]), "pause"), []);
    if (method === "PUT") {
      house.advance(25_000);
      await conversationSync(house);
      assert.equal((await phone.call(residencePath, "PUT")).status, 204);
    }
  });
}

test("a resume cancels a pending pause but neither it nor restart shortens the move-in hold", async (t) => {
  const database = databaseFile(t);
  const before = await open(t, database, undefined, owned, appOrigin);
  const phone = await before.signInApp();
  await before.agent("/residence", "DELETE");
  await conversationSync(before);
  const pause = await phone.call(pausePath, "PUT");
  assert.deepEqual(await pause.json(), { expires_at: "2026-11-27T10:00:30.000Z" });
  const resume = await phone.call(pausePath, "DELETE");
  assert.deepEqual(await resume.json(), { expires_at: "2026-11-27T10:00:00.000Z" });
  assert.deepEqual((await conversationSync(before)).deliveries, []);
  await before.close();
  const after = await open(t, database, undefined, owned);
  after.advance(34_999);
  const result = await conversationSync(after);
  assert.equal(result.house.resident, false);
  const lee = await after.signIn();
  assert.deepEqual(await (await after.request(residencePath, { cookie: lee.cookie, origin }, "PUT")).json(), { error: "agent-paused" });
  after.advance(1);
  assert.equal((await after.request(residencePath, { cookie: lee.cookie, origin }, "PUT")).status, 204);
});

test("a paused sync evicts a room member before responding and the pause still blocks DMs after restart", { timeout: 5_000 }, async (t) => {
  const database = databaseFile(t);
  const before = await open(t, database, undefined, owned);
  await before.agent("/rooms/living/enter", "POST");
  await (await (await before.signIn()).stream()).enter("living");
  const visitor = await (await before.signIn("sam")).stream();
  const result = await conversationSync(before, { ...awake, paused: true });
  assert.equal(result.house.resident, false);
  assert.deepEqual(result.deliveries, []);
  const leave = await visitor.next<HousePersonEvent>("room");
  assert.deepEqual([leave.kind, leave.actor.id], ["leave", "fern"]);
  const floor = await visitor.next<HousePersonView>("house");
  assert.deepEqual(floor.rooms[0]?.occupants.map(({ id }) => id), ["lee"]);
  assert.ok(!floor.away.some(({ id }) => id === "fern"));
  await before.close();
  const house = await open(t, database, undefined, owned);
  const lee = await house.signIn();
  const { ready } = await lee.stream();
  const [dm] = ready.house.direct;
  assert.equal(dm?.send, "ready");
  assert.equal(dm?.paused, true);
  assert.equal(dm?.connected, false);
  const refused = await lee.call(`${directPath}/say`, "POST", ready.connection, { text: "Hello" });
  assert.deepEqual([refused.status, await refused.json()], [409, { error: "agent-paused" }]);
});

test("a fresh paused status blocks a return even without an owner pause request", async (t) => {
  const house = await open(t, undefined, undefined, owned);
  await conversationSync(house, { ...awake, paused: true });
  const lee = await house.signIn();
  const result = await house.request(residencePath, { cookie: lee.cookie, origin }, "PUT");
  assert.deepEqual([result.status, await result.json()], [409, { error: "agent-paused" }]);
});

test("a rejected sync cannot acknowledge a queued direct message", async (t) => {
  const house = await open(t, undefined, undefined, owned);
  const lee = await house.signIn();
  const { ready } = await lee.stream();
  const send = () => lee.call(`${directPath}/say`, "POST", ready.connection, { text: "For Fern" });
  await conversationSync(house);
  const response = await send();
  assert.equal(response.status, 200);
  const { id } = await response.json() as HouseSpeechResult;

  const refused = await house.agent("/sync", "POST", { status: awake, ack: [id] });
  assert.equal(refused.status, 400);
  assert.equal(rowsOf(await conversationSync(house), "conversation")[0]?.event.id, id);
});

test("after a house restart an owner can queue a direct message for a known modern recipient before it reconnects", async (t) => {
  const database = databaseFile(t);
  const before = await open(t, database, undefined, owned);
  await conversationSync(before);
  await before.close();

  const after = await open(t, database, undefined, owned);
  const lee = await after.signIn();
  const { ready } = await lee.stream();
  assert.deepEqual(ready.house.direct, [{ agent_id: "fern", resident: true, paused: false, send: "ready", sleeping: false, connected: false }]);
  const response = await lee.call(`${directPath}/say`, "POST", ready.connection, { text: "For when you reconnect" });
  assert.equal(response.status, 200);
  const { id } = await response.json() as HouseSpeechResult;
  assert.equal(rowsOf(await conversationSync(after), "conversation")[0]?.event.id, id);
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
  const [delivery] = rowsOf(await conversationSync(house), "conversation");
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

// ADR-0101: a person may attach a PDF; it is served to be downloaded, sandboxed. An agent's reply stays images only.
test("a person's direct PDF reaches the agent and is served as a sandboxed download", async (t) => {
  const house = await open(t, undefined, undefined, owned);
  await conversationSync(house);
  const lee = await house.signIn();
  const { ready } = await lee.stream();
  const pdf = Buffer.from("%PDF-1.7\n%%EOF\n").toString("base64");
  assert.equal((await lee.call(`${directPath}/say`, "POST", ready.connection, { text: "Read this", images: [{ name: "plan.pdf", data: pdf }] })).status, 200);
  const [delivery] = rowsOf(await conversationSync(house), "conversation");
  assert.ok(delivery?.event.kind === "speech");
  const [file] = delivery.event.images ?? [];
  assert.equal(file?.mime_type, "application/pdf");
  const copy = await lee.call(`/api/images/${file.id}`);
  assert.equal(copy.headers.get("content-type"), "application/pdf");
  assert.equal(copy.headers.get("content-disposition"), "attachment");
  assert.equal(copy.headers.get("content-security-policy"), "sandbox");
  assert.equal((await house.agent("/dm", "POST", { text: "Mine", images: [{ name: "reply.pdf", data: pdf }] })).status, 400);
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
  const { id } = await (await house.agent("/dm", "POST", { text: "For Lee" })).json() as HouseDirectMessageResult;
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
  const { id } = await (await house.agent("/dm", "POST", { text: "For Lee" })).json() as HouseDirectMessageResult;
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
  const older = await (await before.agent("/dm", "POST", { text: "Earlier" })).json() as HouseDirectMessageResult;
  const latest = await (await before.agent("/dm", "POST", { text: "Later" })).json() as HouseDirectMessageResult;
  assert.equal((await lee.readThrough(directPath, latest.id)).status, 204);
  await before.agent("/dm", "POST", { text: "Unread" });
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
  await before.agent("/dm", "POST", { text: "Before access was removed" });
  await before.close();

  const removed = await open(t, database);
  assert.equal((await removed.withCookie(lee.cookie).call(`${directPath}/history`)).status, 404);
  await removed.close();

  const after = await open(t, database, undefined, owned);
  await after.agent("/dm", "POST", { text: "After access returned" });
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
  assert.deepEqual(rowsOf(await conversationSync(house, awake, [pending.id]), "conversation"), []);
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

const fernRegistration = `
  CREATE TABLE agent_residence_initialized (agent_subject TEXT PRIMARY KEY NOT NULL) STRICT;
  INSERT INTO agent_residence_initialized VALUES ('system:serviceaccount:example:fern');
`;

test("migrating version 3 room speech preserves its unacknowledged delivery", async (t) => {
  const database = databaseFile(t);
  const sqlite = new DatabaseSync(database);
  sqlite.exec(readFileSync(new URL("./house-v3.sql", import.meta.url), "utf8"));
  sqlite.exec(fernRegistration);
  sqlite.close();

  const house = await open(t, database);
  const lee = await house.signIn();
  const history = await (await lee.call("/api/rooms/living/history")).json() as HouseHistory;
  const [speech] = history.events;
  assert.ok(speech?.kind === "speech");
  assert.equal(speech.text, "Saved before the upgrade");
  const sam = await house.signIn("sam");
  assert.equal((await sam.view()).unread.rooms.living, 0);
  const sync = await conversationSync(house);
  assert.equal(rowsOf(sync, "conversation")[0]?.event.id, speech.id);
});

test("former companions can receive direct messages after migrating version 11 outings", async (t) => {
  const database = databaseFile(t);
  const sqlite = new DatabaseSync(database);
  sqlite.exec(readFileSync(new URL("./house-v11.sql", import.meta.url), "utf8"));
  sqlite.exec(fernRegistration);
  sqlite.close();

  const house = await open(t, database, undefined, owned, appOrigin);
  const phone = await house.signInApp();
  const { ready } = await phone.stream();
  await conversationSync(house);
  const sent = await phone.call(`${directPath}/say`, "POST", ready.connection, { text: "Still here" });
  assert.equal(sent.status, 200);
  const { id } = await sent.json() as HouseSpeechResult;
  assert.deepEqual(rowsOf(await conversationSync(house), "conversation").map(({ event }) => event.id), [id]);
});

const transparentWebp = "UklGRh4AAABXRUJQVlA4TBEAAAAvAUAAEA8Q8x/zH4wJiOh/BAA=";
const cameraFigure = "a".repeat(64);
const cameraOutfits = { coat: "b".repeat(64), shirt: "c".repeat(64) };
const cameraPoses = {
  wave: { digest: "d".repeat(64), named: false, full_only: false },
  turn: { digest: "1".repeat(64), named: false, full_only: true },
  back: { digest: "e".repeat(64), named: false, full_only: true, faceless: true as const },
  bow: { digest: "f".repeat(64), named: true, full_only: true, moods: ["neutral"] as ["neutral"] },
};
const cameraWardrobe: WardrobeView = {
  named_poses: [{ id: "bow", name: "Bow", full_only: true, moods: ["neutral"] }],
  source: { figure: cameraFigure, outfits: cameraOutfits, poses: cameraPoses },
};
const cameraRoom = { kind: "room", room_id: "living" };
const cameraView = { conversation: cameraRoom, view_id: "00000000-0000-4000-8000-000000000001" };
const shotPath = "/api/camera/shots";

function pictureId(n: number, offset = 0) {
  const time = (Date.parse(measured) + offset).toString(16).padStart(12, "0");
  return `${time.slice(0, 8)}-${time.slice(8)}-7000-8000-${n.toString(16).padStart(12, "0")}`;
}

function cameraStatus(outfit: keyof typeof cameraOutfits = "coat", face: HouseAgentStatus["mood_face"] = "neutral") {
  return { protocol: 5, status: { paused: false, ...awake, mood_face: face, outfit: { id: outfit, name: outfit }, avatar_revision: "a".repeat(40), wardrobe_view: cameraWardrobe } };
}

function standing(pose: keyof typeof cameraPoses = "wave", outfit: keyof typeof cameraOutfits = "coat", face: HouseStockUpload["face"] = "neutral"): HouseStockUpload {
  const { full_only, named, digest } = cameraPoses[pose];
  return {
    outfit_id: outfit, face, pose: { id: pose, name: pose }, slot: named ? "named" : "pool",
    source: { figure: cameraFigure, outfit: cameraOutfits[outfit], pose: digest, face },
    ...(full_only ? { full_only, images: { full: transparentWebp } }
      : { full_only, images: { full: transparentWebp, knee: transparentWebp, bust: transparentWebp } }),
  };
}

async function stockOf(house: Awaited<ReturnType<typeof open>>): Promise<HouseStock> {
  const response = await house.agent("/stock");
  assert.equal(response.status, 200);
  return await response.json() as HouseStock;
}

test("a pool replacement retires all used alternatives and can fit after reclaiming their space", async (t) => {
  const bytes = Buffer.from(transparentWebp, "base64").length;
  const house = await open(t, undefined, undefined, { ...owned, stockLimit: bytes * 8 }, appOrigin);
  const phone = await house.signInApp();
  assert.equal((await house.agent("/sync", "POST", cameraStatus("shirt"))).status, 200);
  assert.equal((await house.agent(`/stock/pictures/${pictureId(1)}`, "PUT", standing("wave", "shirt"))).status, 201);
  await house.agent("/sync", "POST", cameraStatus());
  assert.equal((await house.agent(`/stock/pictures/${pictureId(2)}`, "PUT", standing())).status, 201);
  assert.equal((await house.agent(`/stock/pictures/${pictureId(3)}`, "PUT", standing("back", "coat", null))).status, 201);
  assert.equal((await house.agent(`/stock/pictures/${pictureId(4)}`, "PUT", standing("bow"))).status, 201);
  assert.equal((await phone.call(shotPath, "POST", undefined, { pictures: [2, 3, 4].map((n) => ({ agent_id: "fern", picture_id: pictureId(n) })) })).status, 204);

  const replacement = await house.agent(`/stock/pictures/${pictureId(5)}`, "PUT", { ...standing(), replaces: pictureId(2) });
  assert.equal(replacement.status, 201);
  const stock = await stockOf(house);
  assert.deepEqual(new Set(stock.pictures.map(({ id }) => id)), new Set([1, 4, 5].map((n) => pictureId(n))));
  assert.equal(stock.size, bytes * 7);
});

test("a 507 leaves every picture intact when counting an explicit replacement twice would fit", async (t) => {
  const bytes = Buffer.from(transparentWebp, "base64").length;
  const largerWebp = "UklGRo4AAABXRUJQVlA4TIIAAAAvC8ACED9AIAExgQ0yylwLrDFGbds2zO7VD9hpez7PhYHiSDKgPYjA21sO8k9LEQgk+TPucoi9NfKpWwbDvHvxLrCKJNmprn0OogIU8GpBwEv/EQmcAkJE/6NdzP9/zJN8PMlAQ5LFGNJnY2JZVenAspTZr+u20HGJBeIlFkCVDUAR";
  const stockLimit = bytes * 3 + Buffer.from(largerWebp, "base64").length - 1;
  const house = await open(t, undefined, undefined, { ...owned, stockLimit }, appOrigin);
  const phone = await house.signInApp();
  const stream = await phone.stream();
  await house.agent("/rooms/living/enter", "POST");
  await house.agent("/sync", "POST", cameraStatus("shirt"));
  assert.equal((await house.agent(`/stock/pictures/${pictureId(1)}`, "PUT", standing("wave", "shirt"))).status, 201);
  await house.agent("/sync", "POST", cameraStatus());
  for (const n of [2, 3]) {
    assert.equal((await house.agent(`/stock/pictures/${pictureId(n)}`, "PUT", standing("back", "coat", null))).status, 201);
  }
  assert.equal((await phone.call(shotPath, "POST", undefined, { pictures: [2, 3].map((n) => ({ agent_id: "fern", picture_id: pictureId(n) })) })).status, 204);
  const before = await stockOf(house);
  const failed = await house.agent(`/stock/pictures/${pictureId(4)}`, "PUT", {
    ...standing("back", "coat", null), images: { full: largerWebp }, replaces: pictureId(2),
  });
  assert.equal(failed.status, 507);
  assert.deepEqual(await failed.json(), { error: "stock-full" });
  assert.deepEqual((await stockOf(house)).pictures, before.pictures);
  const response = await phone.call("/api/camera/view", "PUT", stream.ready.connection, cameraView);
  const stand = (await response.json() as HouseCamera).residents[0]!.stand!;
  assert.deepEqual(stand.drawing, { state: "stock-full" });
  for (const { images } of stand.pictures) {
    const image = await phone.call(`/api/camera/images/${images.full.id}`);
    assert.equal(image.status, 200);
    assert.equal(Buffer.from(await image.arrayBuffer()).toString("base64"), transparentWebp);
  }
});

test("the DM camera excludes a former resident both before and after a pause", async (t) => {
  const house = await open(t, undefined, undefined, owned, appOrigin);
  const phone = await house.signInApp();
  const { ready } = await phone.stream();
  const view = { ...cameraView, conversation: { kind: "dm", agent_id: "fern" } };
  const residents = async () => {
    const response = await phone.call("/api/camera/view", "PUT", ready.connection, view);
    assert.equal(response.status, 200);
    return (await response.json() as HouseCamera).residents.map(({ id }) => id);
  };
  await conversationSync(house);
  assert.deepEqual(await residents(), ["fern"]);
  await house.agent("/residence", "DELETE");
  assert.deepEqual(await residents(), []);
  await conversationSync(house, { ...awake, paused: true });
  assert.deepEqual(await residents(), []);
});

test("camera view is scoped to its credential and omits other owners' or stale residents", { timeout: 5_000 }, async (t) => {
  const house = await open(t, undefined, undefined, { ...owned, otherOwner: "sam" }, appOrigin);
  const phone = await house.signInApp();
  const second = await house.signInApp("Second phone");
  const web = await house.signIn();
  const stream = await phone.stream();
  await house.agent("/rooms/living/enter", "POST");
  await house.request("/v1/agent/rooms/living/enter", { "x-test-agent": "ivy" }, "POST");
  await house.request("/v1/agent/sync", { "x-test-agent": "ivy" }, "POST", cameraStatus());
  await house.agent("/sync", "POST", cameraStatus());
  assert.equal((await house.request("/api/camera/view", { cookie: web.cookie }, "PUT", cameraView)).status, 403);
  assert.equal((await second.call("/api/camera/view", "PUT", stream.ready.connection, cameraView)).status, 409);
  const first = await phone.call("/api/camera/view", "PUT", stream.ready.connection, cameraView);
  assert.equal(first.status, 200);
  const view = await first.json() as HouseCamera;
  assert.deepEqual(view.residents.map(({ id }) => id), ["fern"]);
  house.advance(15_000);
  const fresh = await phone.call("/api/camera/view", "PUT", stream.ready.connection, cameraView);
  assert.deepEqual((await fresh.json() as HouseCamera).residents, []);
});

test("a saved shot moves its picture behind unused stock and a replay cannot consume it again", { timeout: 5_000 }, async (t) => {
  const house = await open(t, undefined, undefined, owned, appOrigin);
  const phone = await house.signInApp();
  const stream = await phone.stream();
  await house.agent("/rooms/living/enter", "POST");
  await house.agent("/sync", "POST", cameraStatus());
  for (const n of [1, 2]) assert.equal((await house.agent(`/stock/pictures/${pictureId(n)}`, "PUT", standing())).status, 201);
  const first = await phone.call("/api/camera/view", "PUT", stream.ready.connection, cameraView);
  assert.equal(first.status, 200);
  const view = await first.json() as HouseCamera;
  const [picture] = view.residents[0]!.stand!.pictures;
  assert.equal(picture?.id, pictureId(1));
  const image = await phone.call(`/api/camera/images/${picture!.images.full.id}`);
  assert.equal(image.status, 200);
  assert.equal(image.headers.get("cache-control"), "no-store");
  assert.equal(Buffer.from(await image.arrayBuffer()).toString("base64"), transparentWebp);
  const shot = { pictures: [{ agent_id: "fern", picture_id: pictureId(1) }] };
  assert.equal((await phone.call(shotPath, "POST", undefined, shot)).status, 204);
  const update = await stream.next<HouseCamera>("camera");
  assert.ok(update.generation > view.generation);
  assert.deepEqual(update.residents[0]?.stand?.pictures.map(({ id, used }) => [id, used]), [[pictureId(2), false], [pictureId(1), true]]);
  const rev = (await stockOf(house)).rev;
  assert.equal((await phone.call(shotPath, "POST", undefined, shot)).status, 204);
  assert.equal((await stockOf(house)).rev, rev);
});

test("explicit replaces rejects a used alternative with a different framing set", async (t) => {
  const house = await open(t, undefined, undefined, owned, appOrigin);
  const phone = await house.signInApp();
  await house.agent("/sync", "POST", cameraStatus());
  assert.equal((await house.agent(`/stock/pictures/${pictureId(1)}`, "PUT", standing("turn"))).status, 201);
  assert.equal((await phone.call(shotPath, "POST", undefined, { pictures: [{ agent_id: "fern", picture_id: pictureId(1) }] })).status, 204);
  const response = await house.agent(`/stock/pictures/${pictureId(2)}`, "PUT", { ...standing(), replaces: pictureId(1) });
  assert.equal(response.status, 409);
  assert.deepEqual(await response.json(), { error: "invalid-replacement" });
  assert.deepEqual((await stockOf(house)).pictures.map(({ id }) => id), [pictureId(1)]);
});

test("a shot naming an agent owned by another person consumes none of its pictures", async (t) => {
  const house = await open(t, undefined, undefined, { ...owned, otherOwner: "sam" }, appOrigin);
  const phone = await house.signInApp();
  await house.agent("/sync", "POST", cameraStatus());
  assert.equal((await house.agent(`/stock/pictures/${pictureId(1)}`, "PUT", standing())).status, 201);
  const result = await phone.call(shotPath, "POST", undefined, { pictures: [
    { agent_id: "fern", picture_id: pictureId(1) }, { agent_id: "ivy", picture_id: pictureId(2) },
  ] });
  assert.equal(result.status, 404);
  assert.equal((await stockOf(house)).pictures[0]?.used, false);
});

test("discarding a picture removes all its framings and rejects retired upload replays", { timeout: 5_000 }, async (t) => {
  const house = await open(t, undefined, undefined, owned, appOrigin);
  const phone = await house.signInApp();
  const other = await house.signIn("sam");
  const stream = await phone.stream();
  await house.agent("/rooms/living/enter", "POST");
  await house.agent("/sync", "POST", cameraStatus());
  const path = `/stock/pictures/${pictureId(1)}`;
  assert.equal((await house.agent(path, "PUT", standing())).status, 201);
  const view = await phone.call("/api/camera/view", "PUT", stream.ready.connection, cameraView);
  const [picture] = (await view.json() as HouseCamera).residents[0]!.stand!.pictures;
  const discard = `/api/camera/pictures/${pictureId(1)}?framing=knee`;
  const imagePath = `/api/camera/images/${picture!.images.full.id}`;
  assert.equal((await other.call(imagePath)).status, 404);
  assert.equal((await house.request(discard, { cookie: other.cookie, origin: appOrigin }, "DELETE")).status, 204);
  assert.equal((await phone.call(imagePath)).status, 200);
  assert.equal((await phone.call(discard, "DELETE")).status, 204);
  assert.deepEqual((await stream.next<HouseCamera>("camera")).residents[0]?.stand?.pictures, []);
  for (const image of Object.values(picture!.images)) {
    assert.equal((await phone.call(`/api/camera/images/${image.id}`)).status, 404);
  }
  const rev = (await stockOf(house)).rev;
  assert.equal((await phone.call(discard, "DELETE")).status, 204);
  assert.equal((await stockOf(house)).rev, rev);
  const replay = await house.agent(path, "PUT", standing());
  assert.equal(replay.status, 410);
  assert.deepEqual(await replay.json(), { error: "picture-retired" });
});

test("a full-only picture cannot be discarded under a different framing", async (t) => {
  const house = await open(t, undefined, undefined, owned, appOrigin);
  const phone = await house.signInApp();
  await house.agent("/sync", "POST", cameraStatus());
  assert.equal((await house.agent(`/stock/pictures/${pictureId(1)}`, "PUT", standing("back", "coat", null))).status, 201);
  assert.equal((await phone.call(`/api/camera/pictures/${pictureId(1)}?framing=knee`, "DELETE")).status, 400);
  assert.deepEqual((await stockOf(house)).pictures.map(({ id }) => id), [pictureId(1)]);
});

test("an accepted picture upload can replay after the status lease expires, but a new picture cannot", async (t) => {
  const house = await open(t, undefined, undefined, owned);
  const path = `/stock/pictures/${pictureId(1)}`;
  await house.agent("/sync", "POST", cameraStatus());
  assert.equal((await house.agent(path, "PUT", standing())).status, 201);
  house.advance(15_000);
  assert.equal((await house.agent(path, "PUT", standing())).status, 200);
  const conflict = await house.agent(path, "PUT", standing("back", "coat", null));
  assert.equal(conflict.status, 409);
  assert.deepEqual(await conflict.json(), { error: "picture-id-conflict" });
  const newPicture = await house.agent(`/stock/pictures/${pictureId(2)}`, "PUT", standing());
  assert.equal(newPicture.status, 409);
  assert.deepEqual(await newPicture.json(), { error: "stale-outfit" });
});

test("a late shot of the previous outfit retires that picture without deleting other unused pictures", async (t) => {
  const house = await open(t, undefined, undefined, owned, appOrigin);
  const phone = await house.signInApp();
  await house.agent("/sync", "POST", cameraStatus());
  for (const n of [1, 2, 3]) assert.equal((await house.agent(`/stock/pictures/${pictureId(n)}`, "PUT", standing())).status, 201);
  await phone.call(shotPath, "POST", undefined, { pictures: [{ agent_id: "fern", picture_id: pictureId(1) }] });
  await house.agent("/sync", "POST", cameraStatus("shirt"));
  assert.deepEqual((await stockOf(house)).pictures.map(({ id }) => id), [pictureId(2), pictureId(3)]);
  const delayedShot = { pictures: [{ agent_id: "fern", picture_id: pictureId(2) }] };
  assert.equal((await phone.call(shotPath, "POST", undefined, delayedShot)).status, 204);
  assert.deepEqual((await stockOf(house)).pictures.map(({ id }) => id), [pictureId(3)]);
});

test("revoking one camera device removes its pose demand without closing another device's camera", { timeout: 5_000 }, async (t) => {
  const house = await open(t, undefined, undefined, owned, appOrigin);
  const phone = await house.signInApp();
  const other = await house.signInApp("Second phone");
  const first = await phone.stream();
  const second = await other.stream();
  await house.agent("/sync", "POST", cameraStatus());
  const view = { ...cameraView, conversation: { kind: "dm", agent_id: "fern" } };
  assert.equal((await other.call("/api/camera/view", "PUT", second.ready.connection, view)).status, 200);
  const rev = (await stockOf(house)).rev;
  const waiting = house.agent(`/stock?after=${rev}&wait=3`);
  const withPose = { ...view, waiting: [{ agent_id: "fern", pose_id: "bow" }] };
  assert.equal((await phone.call("/api/camera/view", "PUT", first.ready.connection, withPose)).status, 200);
  const changed = await (await waiting).json() as HouseStock;
  assert.ok(changed.rev > rev);
  assert.deepEqual(changed.camera, { open: true, waiting_poses: ["bow"] });
  assert.equal((await phone.call("/api/app/devices/current", "DELETE")).status, 204);
  assert.equal((await phone.call("/api/camera/view", "PUT", first.ready.connection, withPose)).status, 401);
  assert.deepEqual((await stockOf(house)).camera, { open: true, waiting_poses: [] });
  assert.equal((await other.call("/api/camera/view", "PUT", second.ready.connection, { conversation: null })).status, 204);
  assert.deepEqual((await stockOf(house)).camera, { open: false, waiting_poses: [] });
});

test("a new upload cannot use an ID issued 24 hours ago", async (t) => {
  const house = await open(t, undefined, undefined, owned);
  await house.agent("/sync", "POST", cameraStatus());
  const oldId = await house.agent(`/stock/pictures/${pictureId(1, -86_400_000)}`, "PUT", standing());
  assert.equal(oldId.status, 410);
  assert.deepEqual(await oldId.json(), { error: "picture-expired" });
});

test("an opaque WebP is not accepted as a standing picture", async (t) => {
  const house = await open(t, undefined, undefined, owned);
  await house.agent("/sync", "POST", cameraStatus());
  const opaque = await house.agent(`/stock/pictures/${pictureId(2)}`, "PUT", {
    ...standing("back", "coat", null), images: { full: "UklGRhwAAABXRUJQVlA4TA8AAAAvAUAAAAcQ/Y/+ByKi/wEA" },
  });
  assert.equal(opaque.status, 400);
  assert.deepEqual((await stockOf(house)).pictures, []);
});

test("a restored house retires a picture with missing bytes and refuses uploads at the restore fence", async (t) => {
  const database = databaseFile(t);
  const house = await open(t, database, undefined, owned);
  await house.agent("/sync", "POST", cameraStatus());
  const id = pictureId(1);
  assert.equal((await house.agent(`/stock/pictures/${id}`, "PUT", standing())).status, 201);
  const before = await stockOf(house);
  await house.close();
  rmSync(`${database}.stock`, { recursive: true });
  const db = new DatabaseSync(database);
  db.prepare("UPDATE stock_restore SET min_issued_ms = ?").run(Date.parse(measured) + 60_000);
  db.close();

  const restored = await open(t, database, undefined, owned);
  const after = await stockOf(restored);
  assert.ok(after.rev > before.rev);
  assert.deepEqual(after.pictures, []);
  const replay = await restored.agent(`/stock/pictures/${id}`, "PUT", standing());
  assert.equal(replay.status, 410);
  assert.deepEqual(await replay.json(), { error: "picture-retired" });
  const atFence = await restored.agent(`/stock/pictures/${pictureId(2, 60_000)}`, "PUT", standing());
  assert.equal(atFence.status, 410);
  assert.deepEqual(await atFence.json(), { error: "picture-expired" });
});

test("the camera shows the last named pose as failed after its drawer becomes idle", { timeout: 5_000 }, async (t) => {
  const house = await open(t, undefined, undefined, owned, appOrigin);
  const phone = await house.signInApp();
  const stream = await phone.stream();
  const view = { ...cameraView, conversation: { kind: "dm", agent_id: "fern" } };
  await house.agent("/sync", "POST", cameraStatus());
  assert.equal((await house.agent("/stock/progress", "PUT", {
    ...drawerReport, state: "idle", items: [{ target: { slot: "named", pose_id: "bow" }, state: "failed" }],
  })).status, 204);
  const response = await phone.call("/api/camera/view", "PUT", stream.ready.connection, view);
  assert.equal(response.status, 200);
  const { residents } = await response.json() as HouseCamera;
  const bow = residents[0]?.stand?.named_poses.find(({ pose }) => pose.id === "bow");
  assert.deepEqual(bow?.drawing, { state: "failed" });
});

test("expired drawer progress no longer appears in a new camera view", { timeout: 5_000 }, async (t) => {
  const house = await open(t, undefined, undefined, owned, appOrigin);
  const phone = await house.signInApp();
  const stream = await phone.stream();
  const view = { ...cameraView, conversation: { kind: "dm", agent_id: "fern" } };
  await house.agent("/sync", "POST", cameraStatus());
  assert.equal((await house.agent("/stock/progress", "PUT", {
    ...drawerReport, state: "working", items: [{ target: { slot: "pool", face: "neutral" }, state: "drawing", eta_seconds: 4 }],
  })).status, 204);
  const first = await phone.call("/api/camera/view", "PUT", stream.ready.connection, view);
  assert.deepEqual((await first.json() as HouseCamera).residents[0]?.stand?.drawing, { state: "drawing", eta_seconds: 4 });
  house.advance(60_000);
  await house.agent("/sync", "POST", cameraStatus());
  const next = await phone.call("/api/camera/view", "PUT", stream.ready.connection, view);
  assert.deepEqual((await next.json() as HouseCamera).residents[0]?.stand?.drawing, { state: "idle" });
});

const ownerStockPath = "/api/agents/fern/stock";
const orderPath = `${ownerStockPath}/orders`;
const catalogPath = "/wardrobe/catalog";
const shirtOrder = { outfit_id: "shirt", face: "neutral", pose_id: "wave", count: 2 } as const;
const drawerReport: HouseStockProgress = {
  state: "idle", items: [], avatar_revision: "a".repeat(40), mood_face: "neutral",
  targets: { current_mood: 4, other_moods: 1, named: 1 },
};
const cameraCatalog = {
  avatar_revision: drawerReport.avatar_revision,
  outfits: [{ id: "coat", name: "coat" }, { id: "shirt", name: "Linen shirt", sample }],
  poses: Object.keys(cameraPoses).map((id) => ({ id, name: id === "bow" ? "Bow" : id })),
};

async function orderingHouse(t: TestContext, stockLimit?: number) {
  const house = await open(t, undefined, undefined, { ...owned, stockLimit });
  const owner = await house.signIn();
  const headers = { cookie: owner.cookie, origin };
  assert.equal((await house.agent("/sync", "POST", cameraStatus())).status, 200);
  assert.equal((await house.agent("/stock/progress", "PUT", drawerReport)).status, 204);
  return {
    ...house, headers,
    ownerStock: async () => {
      const result = await owner.call(ownerStockPath);
      assert.equal(result.status, 200);
      return await result.json() as HouseOwnerStock;
    },
    order: async (draft: HouseStockOrderDraft = shirtOrder) => {
      const result = await house.request(orderPath, headers, "POST", draft);
      assert.equal(result.status, 201);
      return await result.json() as HouseStockOrder;
    },
  };
}

test("the owner's stock lists ordered pictures of unworn outfits with all three frames", async (t) => {
  const house = await orderingHouse(t);
  const order = await house.order();
  const body = { ...standing("wave", "shirt"), order_id: order.id };
  assert.equal((await house.agent(`/stock/pictures/${pictureId(1)}`, "PUT", body)).status, 201);
  const { status, pictures } = await house.ownerStock();
  assert.equal(status?.outfit_id, "coat");
  assert.equal(pictures[0]?.outfit_id, "shirt");
  assert.deepEqual(Object.keys(pictures[0]!.images).sort(), ["bust", "full", "knee"]);
  const { id } = pictures[0]!.images.full;
  assert.equal((await house.request(`/api/camera/images/${id}`, house.headers)).status, 200);
});

test("an ordered picture replay does not spend the remaining copy or advance rev", async (t) => {
  const house = await orderingHouse(t);
  const before = await stockOf(house);
  const order = await house.order();
  const ordered = await stockOf(house);
  assert.ok(ordered.rev > before.rev);
  assert.deepEqual(ordered.orders, [order]);
  const path = `/stock/pictures/${pictureId(1)}`;
  const body = { ...standing("wave", "shirt"), order_id: order.id };
  assert.equal((await house.agent(path, "PUT", body)).status, 201);
  const accepted = await stockOf(house);
  assert.ok(accepted.rev > ordered.rev);
  assert.equal(accepted.orders[0]?.remaining, 1);
  assert.equal((await house.agent(path, "PUT", body)).status, 200);
  assert.deepEqual(await stockOf(house), accepted);
  const other = await house.agent(path, "PUT", { ...body, order_id: undefined });
  assert.deepEqual(await other.json(), { error: "picture-id-conflict" });
});

test("cancelling during an upload only preserves pictures accepted before cancellation", async (t) => {
  const house = await orderingHouse(t);
  const order = await house.order({ ...shirtOrder, count: 3 });
  const body = { ...standing("wave", "shirt"), order_id: order.id };
  assert.equal((await house.agent(`/stock/pictures/${pictureId(1)}`, "PUT", body)).status, 201);
  const before = await stockOf(house);
  const path = `${orderPath}/${order.id}`;
  const [cancelled, upload] = await Promise.all([
    house.request(path, house.headers, "DELETE"), house.agent(`/stock/pictures/${pictureId(2)}`, "PUT", body),
  ]);
  assert.equal(cancelled.status, 204);
  if (upload.status !== 201) {
    assert.equal(upload.status, 409);
    assert.deepEqual(await upload.json(), { error: "stale-order" });
  }
  const late = await house.agent(`/stock/pictures/${pictureId(3)}`, "PUT", body);
  assert.equal(late.status, 409);
  assert.deepEqual(await late.json(), { error: "stale-order" });
  const after = await stockOf(house);
  assert.ok(after.rev > before.rev);
  assert.deepEqual(after.pictures.map(({ id }) => id), upload.status === 201 ? [pictureId(1), pictureId(2)] : [pictureId(1)]);
  assert.deepEqual(after.orders, []);
  assert.equal((await house.request(path, house.headers, "DELETE")).status, 204);
  assert.equal((await stockOf(house)).rev, after.rev);
});

test("a missing order cannot fall back to replenishing the worn outfit", async (t) => {
  const house = await orderingHouse(t);
  const body = { ...standing(), order_id: "00000000-0000-4000-8000-000000000001" };
  const response = await house.agent(`/stock/pictures/${pictureId(1)}`, "PUT", body);
  assert.equal(response.status, 409);
  assert.deepEqual(await response.json(), { error: "stale-order" });
});

test("a matching order with obsolete drawing inputs does not spend a copy", async (t) => {
  const house = await orderingHouse(t);
  const order = await house.order();
  const label = standing("wave", "shirt");
  const obsolete = { ...label, source: { ...label.source, outfit: cameraOutfits.coat }, order_id: order.id };
  const response = await house.agent(`/stock/pictures/${pictureId(1)}`, "PUT", obsolete);
  assert.equal(response.status, 409);
  assert.deepEqual(await response.json(), { error: "stale-source" });
  assert.deepEqual((await stockOf(house)).orders, [order]);
});

test("a capacity rejection preserves the order and reports the stock stop to both clients", async (t) => {
  const house = await orderingHouse(t, Buffer.from(transparentWebp, "base64").length);
  const order = await house.order();
  const before = await stockOf(house);
  const response = await house.agent(`/stock/pictures/${pictureId(1)}`, "PUT", { ...standing("wave", "shirt"), order_id: order.id });
  assert.equal(response.status, 507);
  const after = await stockOf(house);
  assert.ok(after.rev > before.rev);
  assert.deepEqual(after.orders, [order]);
  assert.equal(after.stock_full, true);
  assert.equal((await house.ownerStock()).stock_full, true);
  await house.order();
});

test("the owner can discard an ordered picture without bringing back a filled order", async (t) => {
  const house = await orderingHouse(t);
  const { id } = await house.order({ ...shirtOrder, count: 1 });
  assert.equal((await house.agent(`/stock/pictures/${pictureId(1)}`, "PUT", { ...standing("wave", "shirt"), order_id: id })).status, 201);
  assert.deepEqual((await stockOf(house)).orders, []);
  assert.equal((await house.request(`/api/camera/pictures/${pictureId(1)}?framing=bust`, house.headers, "DELETE")).status, 204);
  const stock = await house.ownerStock();
  assert.deepEqual(stock.pictures, []);
  assert.deepEqual(stock.orders, []);
});

test("owner stock authorizes before parsing a draft or order ID", async (t) => {
  const house = await open(t, undefined, undefined, owned);
  const owner = await house.signIn();
  const other = await house.signIn("sam");
  for (const [path, method, body] of [
    [ownerStockPath, "GET", undefined], [orderPath, "POST", {}], [`${orderPath}/invalid`, "DELETE", undefined],
  ] as const) {
    assert.equal((await house.request(path, undefined, method, body)).status, 401);
    const notFound = await house.request(path, { cookie: other.cookie, origin }, method, body);
    assert.equal(notFound.status, 404);
    assert.equal(notFound.headers.get("cache-control"), "no-store");
    if (method !== "GET") {
      const crossOrigin = await house.request(path, { cookie: owner.cookie }, method, body);
      assert.equal(crossOrigin.status, 403);
      assert.deepEqual(await crossOrigin.json(), { error: "wrong-origin" });
      assert.equal((await house.request(path, { cookie: owner.cookie, origin }, method, body)).status, 400);
    }
  }
});

test("the house rejects order creation without valid drawer progress", async (t) => {
  const house = await open(t, undefined, undefined, owned, appOrigin);
  const owner = await house.signInApp();
  assert.equal((await house.agent("/sync", "POST", cameraStatus())).status, 200);
  const order = await owner.call(orderPath, "POST", undefined, shirtOrder);
  assert.equal(order.status, 409);
  assert.deepEqual(await order.json(), { error: "drawer-unsupported" });
});

test("the house rejects a drawer report without a plan", async (t) => {
  const house = await orderingHouse(t);
  const response = await house.agent("/stock/progress", "PUT", { state: "working", items: [] });
  assert.equal(response.status, 400);
  assert.deepEqual((await house.ownerStock()).drawer, drawerReport);
});

test("renewing the same photo lease leaves rev unchanged until the lease lapses", async (t) => {
  const house = await orderingHouse(t);
  const rev = (await stockOf(house)).rev;
  house.advance(14_999);
  await house.agent("/sync", "POST", cameraStatus());
  assert.equal((await stockOf(house)).rev, rev);
  house.advance(15_000);
  await house.agent("/sync", "POST", cameraStatus());
  assert.ok((await stockOf(house)).rev > rev);
});

test("the drawer lease expires independently of fresh photo status", async (t) => {
  const house = await orderingHouse(t);
  assert.equal((await house.ownerStock()).ordering, "ready");
  house.advance(59_999);
  await house.agent("/sync", "POST", cameraStatus());
  assert.deepEqual((await house.ownerStock()).drawer, drawerReport);
  house.advance(1);
  const expired = await house.ownerStock();
  assert.equal(expired.ordering, "drawer-unsupported");
  assert.equal(expired.drawer, null);
});

test("the owner sees a saved order blocked by an incompatible source, even offline", async (t) => {
  const house = await orderingHouse(t);
  const order = await house.order();
  const status = cameraStatus().status;
  await house.agent("/sync", "POST", { protocol: 5, status: { ...status, avatar_revision: "b".repeat(40), wardrobe_view: {
    ...cameraWardrobe, source: { ...cameraWardrobe.source, outfits: { coat: cameraOutfits.coat } },
  } } });
  house.advance(15_000);
  const snapshot = await house.ownerStock();
  assert.deepEqual(snapshot.orders, [{ ...order, blocked: "stale-source" }]);
  assert.equal(snapshot.status, null);
});

test("the house rejects duplicate targets in a drawer report", async (t) => {
  const house = await orderingHouse(t);
  const item = { target: { slot: "named", pose_id: "bow" }, state: "queued" };
  const report = await house.agent("/stock/progress", "PUT", { ...drawerReport, items: [item, { ...item, state: "failed" }] });
  assert.equal(report.status, 400);
  assert.deepEqual((await house.ownerStock()).drawer, drawerReport);
});

test("a matching catalog exposes unworn samples only to the owner and preserves them across versions", async (t) => {
  const house = await orderingHouse(t);
  const other = await house.signIn("sam");
  const sync = async (status = cameraStatus().status) => {
    const response = await house.agent("/sync", "POST", { protocol: 5, status: status });
    assert.equal(response.status, 200);
    const result = await response.json() as HouseConversationSyncResult;
    assert.equal(result.protocol, 5);
    return result;
  };
  const first = await sync();
  assert.equal(first.catalog_needed, cameraCatalog.avatar_revision);
  assert.deepEqual(first.missing_samples, []);
  assert.equal((await house.agent(catalogPath, "PUT", cameraCatalog)).status, 204);
  const listed = await sync();
  assert.equal(listed.catalog_needed, undefined);
  assert.deepEqual(listed.missing_samples, [sample]);
  assert.equal((await house.agent(upload, "PUT", sampleBody)).status, 204);
  const samplePath = `/api/agents/fern/samples/${sample}`;
  assert.equal((await other.call(samplePath)).status, 404);
  house.advance(15_000);
  assert.equal((await house.request(samplePath, house.headers)).status, 200);
  assert.deepEqual((await house.ownerStock()).catalog?.outfits, cameraCatalog.outfits);
  const next = await sync({ ...cameraStatus().status, avatar_revision: "b".repeat(40) });
  assert.equal(next.catalog_needed, "b".repeat(40));
  assert.equal((await house.request(samplePath, house.headers)).status, 404);
  assert.equal((await house.ownerStock()).catalog, null);
  assert.equal((await house.agent(catalogPath, "PUT", { ...cameraCatalog, avatar_revision: next.catalog_needed })).status, 204);
  assert.deepEqual((await sync({ ...cameraStatus().status, avatar_revision: "b".repeat(40) })).missing_samples, []);
  assert.equal((await house.request(samplePath, house.headers)).status, 200);
});

test("catalog writes reject a stale revision and names that disagree with the photo status", async (t) => {
  const house = await orderingHouse(t);
  const stale = await house.agent(catalogPath, "PUT", { ...cameraCatalog, avatar_revision: "b".repeat(40) });
  assert.equal(stale.status, 409);
  assert.deepEqual(await stale.json(), { error: "stale-source" });
  const wrongName = await house.agent(catalogPath, "PUT", { ...cameraCatalog, outfits: [{ id: "coat", name: "Other coat" }, cameraCatalog.outfits[1]] });
  assert.equal(wrongName.status, 400);
  assert.equal((await house.ownerStock()).catalog, null);
});

test("a catalog enables all 50 outfit and eight named-pose sample requests", async (t) => {
  const house = await open(t, undefined, undefined, owned);
  const hash = (n: number) => n.toString(16).padStart(64, "0");
  const outfits = Array.from({ length: 50 }, (_, i) => ({ id: `coat-${i}`, name: `Coat ${i}`, sample: hash(i) }));
  const named_poses = Array.from({ length: 8 }, (_, i) => ({ id: `pose-${i}`, name: `Pose ${i}`, full_only: true, sample: hash(50 + i) }));
  const [wearing] = outfits;
  const wardrobe_view: WardrobeView = {
    outfit_sample: wearing!.sample, named_poses, source: { figure: cameraFigure,
      outfits: Object.fromEntries(outfits.map(({ id }) => [id, cameraOutfits.coat])),
      poses: Object.fromEntries(named_poses.map(({ id }) => [id, { digest: cameraPoses.bow.digest, named: true, full_only: true }])),
    },
  };
  const status = { ...cameraStatus().status, outfit: { id: wearing!.id, name: wearing!.name }, wardrobe_view };
  const sync = () => house.agent("/sync", "POST", { protocol: 5, status: status });
  const initial = await sync();
  assert.equal(initial.status, 200);
  assert.deepEqual((await initial.json() as HouseConversationSyncResult).missing_samples, [wearing!.sample, ...named_poses.map(({ sample }) => sample)]);
  const saved = await house.agent(catalogPath, "PUT", {
    avatar_revision: status.avatar_revision, outfits, poses: named_poses.map(({ id, name }) => ({ id, name })),
  });
  assert.equal(saved.status, 204);
  const final = await sync();
  assert.equal(final.status, 200);
  assert.deepEqual(new Set((await final.json() as HouseConversationSyncResult).missing_samples),
    new Set([...outfits, ...named_poses].map(({ sample }) => sample)));
});

test("the owner drawer queue drops an item when the last copy of its order is accepted", async (t) => {
  const house = await orderingHouse(t);
  const order = await house.order({ ...shirtOrder, count: 1 });
  const item = { target: { slot: "order", order_id: order.id }, state: "drawing" } as const;
  assert.equal((await house.agent("/stock/progress", "PUT", { ...drawerReport, state: "working", items: [item] })).status, 204);
  assert.deepEqual((await house.ownerStock()).drawer?.items, [item]);
  assert.equal((await house.agent(`/stock/pictures/${pictureId(1)}`, "PUT", { ...standing("wave", "shirt"), order_id: order.id })).status, 201);
  assert.deepEqual((await house.ownerStock()).drawer?.items, []);
});

test("people can add or remove a room reaction only while in that room", async (t) => {
  const house = await open(t);
  const lee = await house.signIn();
  const tab = await lee.stream();
  await house.agent("/rooms/living/enter", "POST");
  const { id } = await (await house.agent("/reply", "POST", { text: "Yesterday's news" })).json() as HouseReplyResult;
  const path = `/api/rooms/living/messages/${id}/reactions/coffee`;
  const react = (method: "PUT" | "DELETE") => house.request(path, { cookie: lee.cookie, origin }, method);

  const addWhileAway = await react("PUT");
  assert.equal(addWhileAway.status, 409);
  assert.deepEqual(await addWhileAway.json(), { error: "you are not in that room" });
  assert.equal((await tab.enter("living")).status, 200);
  assert.equal((await react("PUT")).status, 204);

  assert.equal((await tab.enter("bath")).status, 200);
  const removeFromAnotherRoom = await react("DELETE");
  assert.equal(removeFromAnotherRoom.status, 409);
  assert.deepEqual(await removeFromAnotherRoom.json(), { error: "you are not in that room" });
  const { events } = await (await lee.call("/api/rooms/living/history")).json() as HouseHistory;
  const speech = events.find((event) => event.id === id);
  assert.ok(speech?.kind === "speech");
  assert.deepEqual(speech.reactions?.map(({ emoji, mine }) => ({ emoji, mine })), [{ emoji: "coffee", mine: true }]);
  assert.equal(speech.reaction_version, 1);

  assert.equal((await tab.enter("living")).status, 200);
  assert.equal((await react("DELETE")).status, 204);
});

test("room reactions update peeking viewers without adding a speech or unread event", { timeout: 5_000 }, async (t) => {
  const house = await open(t);
  const lee = await house.signIn();
  const { cookie } = lee;
  const sam = await house.signIn("sam");
  const owner = await lee.stream();
  const visitor = await sam.stream();
  assert.equal((await house.agent("/rooms/living/enter", "POST")).status, 200);
  await owner.next("room");
  await house.agent("/reply", "POST", { text: "Yesterday's news" });
  const speech = await owner.next<HousePersonEvent>("room");
  assert.ok(speech.kind === "speech");
  assert.deepEqual(speech.reactions, []);
  assert.equal(speech.reaction_version, 0);
  assert.equal((await owner.enter("living")).status, 200);
  const unread = (await lee.view()).unread;
  const path = `/api/rooms/living/messages/${speech.id}/reactions/%2B1`;
  assert.equal((await house.request(path, { cookie, origin }, "PUT")).status, 204);
  const reaction = { emoji: "+1", count: 1, actors: [{ id: "lee", name: "Lee at home", kind: "person" }], mine: true };
  assert.deepEqual(await owner.next<HouseReactionUpdate>("reaction"), {
    kind: "reaction", id: speech.id, seq: speech.seq, conversation: { kind: "room", room_id: "living" }, reactions: [reaction], reaction_version: 1,
  });
  assert.deepEqual((await visitor.next<HouseReactionUpdate>("reaction")).reactions, [{ ...reaction, mine: false }]);
  assert.equal((await house.request(path, { cookie, origin }, "PUT")).status, 204);
  const { events } = await (await lee.call("/api/rooms/living/history")).json() as HouseHistory;
  assert.deepEqual(events.filter(({ kind }) => kind === "speech"), [{ ...speech, reactions: [reaction], reaction_version: 1 }]);
  assert.deepEqual((await lee.view()).unread, unread);
  await house.agent("/rooms/bath/enter", "POST");
  await owner.next("room", "reaction");
});

test("history groups reactions in name and actor order with each viewer's own state", async (t) => {
  const house = await open(t);
  const lee = await house.signIn();
  const sam = await house.signIn("sam");
  await house.agent("/rooms/living/enter", "POST");
  const { id } = await (await house.agent("/reply", "POST", { text: "Group these reactions" })).json() as HouseReplyResult;
  const path = `/api/rooms/living/messages/${id}/reactions`;
  assert.equal((await (await lee.stream()).enter("living")).status, 200);
  assert.equal((await (await sam.stream()).enter("living")).status, 200);
  assert.equal((await house.request(`${path}/heart`, { cookie: sam.cookie, origin }, "PUT")).status, 204);
  house.advance(1);
  assert.equal((await house.request(`${path}/heart`, { cookie: lee.cookie, origin }, "PUT")).status, 204);
  assert.equal((await house.request(`${path}/coffee`, { cookie: sam.cookie, origin }, "PUT")).status, 204);

  const history = "/api/rooms/living/history";
  const leeHistory = await (await lee.call(history)).json() as HouseHistory;
  const samHistory = await (await sam.call(history)).json() as HouseHistory;
  const samActor = { id: "sam", name: "Sam", kind: "person" };
  const leeActor = { id: "lee", name: "Lee at home", kind: "person" };
  const heart = { emoji: "heart", count: 2, actors: [samActor, leeActor], mine: true };
  const coffee = { emoji: "coffee", count: 1, actors: [samActor], mine: true };
  const leeSpeech = leeHistory.events.find((event) => event.id === id);
  const samSpeech = samHistory.events.find((event) => event.id === id);
  assert.ok(leeSpeech?.kind === "speech" && samSpeech?.kind === "speech");
  assert.deepEqual(leeSpeech.reactions, [{ ...coffee, mine: false }, heart]);
  assert.deepEqual(samSpeech.reactions, [coffee, heart]);
});

test("only the current direct owner can react and receive the update after the agent moves", { timeout: 5_000 }, async (t) => {
  const house = await open(t, undefined, undefined, owned, appOrigin);
  const lee = await house.signInApp();
  const sam = await house.signIn("sam");
  const owner = await lee.stream();
  const visitor = await sam.stream();
  const { id } = await (await house.agent("/dm", "POST", { text: "For my owner" })).json() as HouseDirectMessageResult;
  await owner.next("dm");
  await house.agent("/rooms/living/enter", "POST");
  await visitor.next("room");
  const path = `${directPath}/messages/${id}/reactions/coffee`;
  const forbidden = await house.request(path, { cookie: sam.cookie, origin: appOrigin }, "PUT");
  assert.equal(forbidden.status, 404);
  assert.deepEqual(await forbidden.json(), { error: "speech-not-found" });
  assert.equal((await house.request(path, { ...lee.headers, origin: "https://example.org" }, "PUT")).status, 204);
  assert.equal((await owner.next<HouseReactionUpdate>("reaction")).id, id);
  await house.agent("/rooms/bath/enter", "POST");
  await visitor.next("room", "reaction");
});

test("a closed outing still allows its owner to remove a reaction", async (t) => {
  const house = await open(t, undefined, undefined, owned);
  const { cookie } = await house.signIn();
  const owner = { cookie, origin };
  await outingSync(house);
  assert.equal((await house.request(`${companionsPath}/fern`, owner, "PUT")).status, 204);
  const { id } = await (await house.agent("/reply", "POST", { text: "Outside" })).json() as HouseReplyResult;
  const path = `/api/outing/messages/${id}/reactions/coffee`;
  assert.equal((await house.request(path, owner, "PUT")).status, 204);
  assert.equal((await house.request(`${companionsPath}/fern`, owner, "DELETE")).status, 204);
  assert.equal((await house.request(path, owner, "DELETE")).status, 204);
  const { events } = await (await house.request("/api/outing/history", owner)).json() as HouseOutingHistory;
  const speech = events.find((event) => event.id === id);
  assert.ok(speech?.kind === "speech");
  assert.deepEqual(speech.reactions, []);
  assert.equal(speech.reaction_version, 2);
});

test("a reaction request validates its credential, path and speech without changing state", async (t) => {
  const house = await open(t, undefined, undefined, owned);
  const { cookie } = await house.signIn();
  await house.agent("/rooms/living/enter", "POST");
  const { id } = await (await house.agent("/reply", "POST", { text: "Here" })).json() as HouseReplyResult;
  const path = `/api/rooms/living/messages/${id}/reactions/coffee`;
  assert.equal((await house.request(path, {}, "PUT")).status, 401);
  assert.equal((await house.request(path, { cookie }, "PUT")).status, 403);
  for (const name of ["%ZZ", "%252B1", "Coffee", "constructor"]) {
    const invalid = await house.request(path.replace("coffee", name), { cookie, origin }, "PUT");
    assert.equal(invalid.status, 400);
    if (name !== "%ZZ") assert.deepEqual(await invalid.json(), { error: "unknown-emoji" });
  }
  assert.equal((await house.request(path.replace(id, "not-a-uuid"), { cookie, origin }, "PUT")).status, 400);
  const { events } = await (await house.request("/api/rooms/living/history", { cookie })).json() as HouseHistory;
  const entered = events.find(({ kind }) => kind === "enter")!;
  for (const missing of [path.replace("living", "bath"), path.replace(id, entered.id), path.replace("living", "unknown")]) {
    const response = await house.request(missing, { cookie, origin }, "PUT");
    assert.equal(response.status, 404);
    assert.deepEqual(await response.json(), { error: "speech-not-found" });
  }
  const history = await (await house.request("/api/rooms/living/history", { cookie })).json() as HouseHistory;
  const speech = history.events.find((event) => event.id === id);
  assert.ok(speech?.kind === "speech");
  assert.deepEqual(speech.reactions, []);
  assert.equal(speech.reaction_version, 0);
});

test("the reaction limit applies only to new names from the same actor", async (t) => {
  const house = await open(t, undefined, undefined, owned);
  const { cookie } = await house.signIn();
  const { id } = await (await house.agent("/dm", "POST", { text: "Ten names" })).json() as HouseDirectMessageResult;
  const put = (emoji: string) => house.request(`${directPath}/messages/${id}/reactions/${emoji}`, { cookie, origin }, "PUT");
  const react = (emoji: string) => house.agent("/react", "POST", { id, emoji });
  for (const name of ["coffee", "heart", "smile", "rocket", "tada", "eyes", "wave", "cat", "dog", "fire"]) {
    assert.equal((await put(name)).status, 204);
  }
  assert.equal((await put("coffee")).status, 204);
  const extra = await put("sparkles");
  assert.equal(extra.status, 409);
  assert.deepEqual(await extra.json(), { error: "reaction-limit" });
  const added = await react("sparkles");
  assert.equal(added.status, 200);
  assert.deepEqual(await added.json(), { id, emoji: "sparkles", added: true, changed: true });
});

async function reactionSync(house: Awaited<ReturnType<typeof open>>, { agent = "fern", status = awake, ack }: {
  agent?: string; status?: HouseAgentStatus; ack?: string[];
} = {}) {
  const response = await house.request("/v1/agent/sync", { "x-test-agent": agent }, "POST", { protocol: 5, status: { paused: false, ...status }, ack });
  assert.equal(response.status, 200);
  return await response.json() as HouseConversationSyncResult;
}

test("an agent can react to someone else's speech only after acknowledging its delivery", async (t) => {
  const house = await open(t, undefined, undefined, { ...owned, otherOwner: "sam" });
  const ivy = (path: string, body?: unknown) => house.request(`/v1/agent${path}`, { "x-test-agent": "ivy" }, "POST", body);
  await house.agent("/rooms/living/enter", "POST");
  await ivy("/rooms/living/enter");
  const { id } = await (await ivy("/reply", { text: "For Fern", to: ["fern"] })).json() as HouseReplyResult;
  const react = { id, emoji: "coffee" };
  assert.equal((await house.agent("/react", "POST", react)).status, 404);
  assert.ok(rowsOf(await conversationSync(house), "conversation").some(({ event }) => event.id === id));
  assert.equal((await house.agent("/react", "POST", react)).status, 404);
  await conversationSync(house, awake, [id]);
  await house.agent("/rooms/bath/enter", "POST");
  const allowed = await house.agent("/react", "POST", react);
  assert.equal(allowed.status, 200);
  assert.deepEqual(await allowed.json(), { ...react, added: true, changed: true });
  const delivery = rowsOf(await reactionSync(house, { agent: "ivy" }), "reaction");
  assert.deepEqual(delivery?.map(({ event }) => [event.target.id, event.actor.id]), [[id, "fern"]]);
});

test("an agent's removal updates the owner's stream once despite retried writes", { timeout: 5_000 }, async (t) => {
  const house = await open(t, undefined, undefined, owned);
  const lee = await house.signIn();
  const tab = await lee.stream();
  await house.agent("/dm", "POST", { text: "One reaction to remove" });
  const speech = await tab.next<HousePersonDirectEvent>("dm");
  const reaction = { id: speech.id, emoji: "coffee" };
  const react = (remove: boolean) => house.agent("/react", "POST", { ...reaction, remove });
  assert.equal((await react(false)).status, 200);
  const added = await tab.next<HouseReactionUpdate>("reaction");
  assert.equal(added.reaction_version, 1);
  const repeatedAdd = await react(false);
  assert.equal(repeatedAdd.status, 200);
  assert.deepEqual(await repeatedAdd.json(), { ...reaction, added: true, changed: false });

  const removed = await react(true);
  assert.equal(removed.status, 200);
  assert.deepEqual(await removed.json(), { ...reaction, added: false, changed: true });
  assert.deepEqual(await tab.next<HouseReactionUpdate>("reaction"), { ...added, reactions: [], reaction_version: 2 });
  const repeatedRemoval = await react(true);
  assert.equal(repeatedRemoval.status, 200);
  assert.deepEqual(await repeatedRemoval.json(), { ...reaction, added: false, changed: false });

  await house.agent("/rooms/living/enter", "POST");
  await tab.next("room", "reaction");
  const { events } = await (await lee.call(`${directPath}/history`)).json() as HouseDirectHistory;
  assert.deepEqual(events, [{ ...speech, reactions: [], reaction_version: 2 }]);
});

test("a reaction is carried only to the speaking agent", async (t) => {
  const house = await open(t, undefined, undefined, { ...owned, otherOwner: "lee" });
  const { cookie } = await house.signIn();
  const text = "First\n \tsecond\u0007 " + "🌿".repeat(80);
  const { id } = await (await house.agent("/dm", "POST", { text })).json() as HouseDirectMessageResult;
  const own = await house.agent("/react", "POST", { id, emoji: "heart" });
  assert.equal(own.status, 200);
  assert.equal((await house.request(`${directPath}/messages/${id}/reactions/coffee`, { cookie, origin }, "PUT")).status, 204);
  assert.deepEqual(rowsOf(await reactionSync(house, { agent: "ivy" }), "reaction"), []);
  const [delivery] = rowsOf(await reactionSync(house, { status: sleeping }), "reaction") ?? [];
  assert.ok(delivery && "dm" in delivery.event);
  assert.match(delivery.stream, /^dm\./);
  assert.deepEqual(delivery, {
    kind: "reaction", stream: delivery.stream, owner: true, delivery: "carry",
    event: {
      kind: "reaction", id: delivery.event.id, occurred_at: "2026-11-27T10:00:00.000Z", added: true, reaction: "coffee",
      actor: { id: "lee", name: "Lee at home", kind: "person" }, dm: { owner_id: "lee", agent_id: "fern" },
      target: { id, actor: { id: "fern", name: "Fern", kind: "agent" }, occurred_at: "2026-11-27T10:00:00.000Z", excerpt: "First second " + "🌿".repeat(66) + "…" },
    },
  });
  await reactionSync(house, { agent: "ivy", ack: [delivery.event.id] });
  assert.deepEqual(rowsOf(await reactionSync(house), "reaction"), [delivery]);
  assert.deepEqual(rowsOf(await reactionSync(house, { ack: [delivery.event.id] }), "reaction"), []);

  const image = await house.agent("/dm", "POST", { text: "", images: [{ name: "photo.png", data: png }] });
  assert.equal(image.status, 200);
  const { id: imageId } = await image.json() as HouseReplyResult;
  assert.equal((await house.request(`${directPath}/messages/${imageId}/reactions/coffee`, { cookie, origin }, "PUT")).status, 204);
  assert.deepEqual(rowsOf(await reactionSync(house), "reaction").map(({ event }) => event.target), [
    { id: imageId, actor: { id: "fern", name: "Fern", kind: "agent" }, occurred_at: "2026-11-27T10:00:00.000Z", excerpt: "[image]" },
  ]);
});

test("removing a reaction cancels any queued addition without queuing a removal", async (t) => {
  const house = await open(t, undefined, undefined, owned);
  const { cookie } = await house.signIn();
  const { id } = await (await house.agent("/dm", "POST", { text: "React again" })).json() as HouseDirectMessageResult;
  const path = `${directPath}/messages/${id}/reactions/coffee`;
  assert.equal((await house.request(path, { cookie, origin }, "PUT")).status, 204);
  const [first] = rowsOf(await reactionSync(house), "reaction") ?? [];
  assert.ok(first);
  assert.equal((await house.request(path, { cookie, origin }, "DELETE")).status, 204);
  assert.deepEqual(rowsOf(await reactionSync(house), "reaction"), []);
  assert.equal((await house.request(path, { cookie, origin }, "PUT")).status, 204);
  const [second] = rowsOf(await reactionSync(house, { ack: [first.event.id] }), "reaction") ?? [];
  assert.ok(second);
  assert.notEqual(second.event.id, first.event.id);
  assert.deepEqual(rowsOf(await reactionSync(house, { ack: [second.event.id] }), "reaction"), []);
  assert.equal((await house.request(path, { cookie, origin }, "DELETE")).status, 204);
  assert.deepEqual(rowsOf(await reactionSync(house), "reaction"), []);
});

test("reaction delivery expires without removing the reaction from history", async (t) => {
  const house = await open(t, undefined, undefined, owned);
  const lee = await house.signIn();
  const { id } = await (await house.agent("/dm", "POST", { text: "Keep the reaction" })).json() as HouseDirectMessageResult;
  const path = `${directPath}/messages/${id}/reactions/coffee`;
  assert.equal((await house.request(path, { cookie: lee.cookie, origin }, "PUT")).status, 204);
  assert.equal(rowsOf(await reactionSync(house), "reaction").length, 1);
  house.advance(24 * 60 * 60 * 1000);
  assert.deepEqual(rowsOf(await reactionSync(house), "reaction"), []);
  const { events } = await (await lee.call(`${directPath}/history`)).json() as HouseDirectHistory;
  const speech = events.find((event) => event.id === id);
  assert.ok(speech?.kind === "speech");
  assert.equal(speech.reactions?.[0]?.emoji, "coffee");
});

test("a former owner relationship no longer grants an agent access to a direct speech", async (t) => {
  const database = databaseFile(t);
  const before = await open(t, database, undefined, owned);
  const { cookie } = await before.signIn();
  const { id } = await (await before.agent("/dm", "POST", { text: "Private" })).json() as HouseDirectMessageResult;
  assert.equal((await before.request(`${directPath}/messages/${id}/reactions/coffee`, { cookie, origin }, "PUT")).status, 204);
  assert.equal(rowsOf(await reactionSync(before), "reaction").length, 1);
  await before.close();

  const after = await open(t, database, undefined, { owner_login: "sam" });
  const refused = await after.agent("/react", "POST", { id, emoji: "heart" });
  assert.equal(refused.status, 404);
  assert.deepEqual(await refused.json(), { error: "speech-not-found" });
  assert.deepEqual(rowsOf(await reactionSync(after), "reaction"), []);
});

test("an outing no longer grants reaction access or delivery after the agent changes owners", async (t) => {
  const database = databaseFile(t);
  const before = await open(t, database, undefined, owned);
  const { cookie } = await before.signIn();
  const lee = { cookie, origin };
  await outingSync(before);
  assert.equal((await before.request(`${companionsPath}/fern`, lee, "PUT")).status, 204);
  const speech = await before.agent("/reply", "POST", { text: "From Lee's outing" });
  assert.equal(speech.status, 200);
  const { id } = await speech.json() as HouseReplyResult;
  const path = `/api/outing/messages/${id}/reactions`;
  assert.equal((await before.request(`${path}/coffee`, lee, "PUT")).status, 204);
  assert.deepEqual(rowsOf(await reactionSync(before), "reaction").map(({ event }) => event.target.id), [id]);
  await before.close();

  const after = await open(t, database, undefined, { owner_login: "sam" });
  const refused = await after.agent("/react", "POST", { id, emoji: "heart" });
  assert.equal(refused.status, 404);
  assert.deepEqual(await refused.json(), { error: "speech-not-found" });
  assert.equal((await after.request(`${path}/heart`, lee, "PUT")).status, 204);
  assert.deepEqual(rowsOf(await reactionSync(after), "reaction"), []);
});

test("deleting a speech does not carry its reactions over to a new speech at the same position", async (t) => {
  const database = databaseFile(t);
  const house = await open(t, database, undefined, owned);
  const lee = await house.signIn();
  const old = await (await house.agent("/dm", "POST", { text: "Old speech" })).json() as HouseDirectMessageResult;
  const path = `${directPath}/messages/${old.id}/reactions/coffee`;
  assert.equal((await house.request(path, { cookie: lee.cookie, origin }, "PUT")).status, 204);
  const { events: [previous] } = await (await lee.call(`${directPath}/history`)).json() as HouseDirectHistory;
  {
    using db = new DatabaseSync(database, { enableForeignKeyConstraints: false });
    db.prepare("DELETE FROM events WHERE id = ?").run(old.id);
  }
  const fresh = await (await house.agent("/dm", "POST", { text: "New speech" })).json() as HouseDirectMessageResult;
  assert.equal((await house.request(`${directPath}/messages/${fresh.id}/reactions/heart`, { cookie: lee.cookie, origin }, "PUT")).status, 204);
  const { events: [next] } = await (await lee.call(`${directPath}/history`)).json() as HouseDirectHistory;
  assert.ok(next?.kind === "speech" && previous);
  assert.equal(next.seq, previous.seq);
  assert.deepEqual(next.reactions?.map(({ emoji }) => emoji), ["heart"]);
  assert.deepEqual(rowsOf(await reactionSync(house), "reaction").map(({ event }) => [event.target.id, event.reaction]), [[fresh.id, "heart"]]);
});

const widgetRoom = "/rooms/living/widgets";
const widgetPath = widgetRoom + "/tasks";
const tasks = { title: "Tasks", components: [{ id: "root", component: "Text", text: "Today" }] };

function removeWidgetSchema(db: DatabaseSync) {
  db.exec("DROP TABLE widget_images; DROP TABLE widget_input_pending; DROP TABLE widget_action_pending; DROP TABLE widget_reads; DROP TABLE widget_person_reads; DROP TABLE widget_order; DROP TABLE widgets;");
}

test("a version 21 resident can place widgets without re-entering after migration", async t => {
  const database = databaseFile(t);
  const before = await open(t, database);
  await before.agent("/rooms/living/enter", "POST");
  await before.close();
  {
    using db = new DatabaseSync(database);
    removeWidgetSchema(db);
    db.exec("PRAGMA user_version = 21");
  }
  const after = await open(t, database);
  assert.equal((await after.agent(widgetPath, "PUT", tasks)).status, 201);
});

const actionable = {
  title: "Board",
  components: [
    { id: "root", component: "Column", children: ["done", "ask"] },
    { id: "done", component: "Button", child: "label", action: { event: { name: "finish" } } },
    { id: "ask", component: "Button", child: "label", action: { event: { name: "ask" } } },
    { id: "label", component: "Text", text: "Press" },
  ],
  actions: { finish: { kind: "patch", ops: [
    { op: "set", path: "/at", value: { $: "now" } },
    { op: "set", path: "/rows/[$id]/by", value: { $: "actor" } },
  ] }, ask: { kind: "notify" } },
  data: { rows: [{ id: "a" }] },
};

const writable = {
  ...actionable,
  components: [
    { id: "root", component: "Column", children: ["note", "post", "tell", "ask"] },
    { id: "note", component: "TextField", label: "Note", required: true },
    { id: "post", component: "Button", child: "label", action: { event: { name: "post" } } },
    { id: "tell", component: "Button", child: "label", action: { event: { name: "tell" } } },
    ...actionable.components.slice(2),
  ],
  actions: {
    post: { kind: "patch", inputs: ["note"], ops: [
      { op: "append", path: "/rows", value: { id: { $: "newId" }, text: { $: "input", id: "note" } } },
    ] },
    tell: { kind: "notify", inputs: ["note"] }, ask: { kind: "notify" },
  },
};

async function boardInRoom(t: TestContext, widget: object = actionable) {
  const house = await open(t, ":memory:", undefined, { ...owned, otherOwner: "sam" }, appOrigin);
  await house.agent("/rooms/living/enter", "POST");
  assert.equal((await house.agent(widgetPath, "PUT", widget)).status, 201);
  const lee = await house.signInApp();
  const tab = await lee.stream();
  await tab.enter("living");
  const list = async () => (await (await lee.call("/api" + widgetRoom)).json() as { widgets: HousePersonWidget[] }).widgets[0]!;
  const { id } = await list();
  const press = (fields: object = {}) => lee.call("/api" + widgetPath + "/actions", "POST", tab.ready.connection,
    { id, rev: 1, component: "done", action: "finish", context: { id: "a" }, ...fields });
  const notify = () => press({ action: "ask", component: "ask" });
  const seen = (rev: number) => lee.call("/api" + widgetPath + "/seen", "POST", tab.ready.connection, { id, rev });
  return { house, lee, tab, list, press, notify, seen };
}

const drawing = { title: "Map", components: [{ id: "root", component: "Image", asset: "plan", alt: "North" }],
  images: { plan: "R0lGODdhAwACAIEAAP8AAAAAAAAAAAAAACwAAAAAAwACAAAIBgABCBwYEAA7" } };

test("opening a version 23 database keeps old widgets and lets their authors add images", async t => {
  const database = databaseFile(t);
  const before = await open(t, database);
  await before.agent("/rooms/living/enter", "POST");
  await before.agent(widgetPath, "PUT", tasks);
  const { id } = await (await before.agent(widgetPath)).json();
  await before.close();
  {
    using db = new DatabaseSync(database);
    db.exec("DROP TABLE widget_images");
  }
  const after = await open(t, database);
  assert.equal((await after.agent(widgetPath, "PUT", { ...drawing, rev: 1 })).status, 200);
  const widget = await (await after.agent(widgetPath)).json();
  assert.equal(widget.id, id);
  assert.deepEqual(widget.images, drawing.images);
});

test("widget image access requires login but not entering the room", async t => {
  const { house, list } = await boardInRoom(t, drawing);
  const plan = (await list()).images!.plan!;
  const path = "/api/widget-images/" + plan.id;
  assert.equal((await house.request(path)).status, 401);
  const sam = await house.signIn("sam");
  const response = await sam.call(path);
  assert.equal(response.headers.get("content-type"), "image/gif");
  assert.equal(response.headers.get("cache-control"), "no-store");
  assert.equal(response.headers.get("x-content-type-options"), "nosniff");
  assert.deepEqual(Buffer.from(await response.arrayBuffer()), Buffer.from(drawing.images.plan, "base64"));
});

test("only different bytes advance the widget appearance and invalidate the previous image id", async t => {
  const { house, lee, list } = await boardInRoom(t, drawing);
  const before = await list();
  const plan = before.images!.plan!;
  assert.deepEqual(plan, { id: plan.id, width: 3, height: 2 });
  await house.agent(widgetPath, "PUT", { ...drawing, rev: 1 });
  assert.deepEqual(await list(), before);
  await house.agent(widgetPath, "PUT", { ...drawing, rev: 1, images: {
    plan: "iVBORw0KGgoAAAANSUhEUgAAAAMAAAACCAIAAAASFvFNAAAAEElEQVR4nGP8zwAFTDAGAwATKQED8NgHhAAAAABJRU5ErkJggg==",
  } });
  const after = await list();
  assert.equal(after.appearance_rev, 2);
  assert.equal((await lee.call("/api/widget-images/" + plan.id)).status, 404);
  await house.agent(widgetPath + "/data", "POST", { rev: 2, ops: [{ op: "set", path: "/a", value: 1 }] });
  const patched = await list();
  assert.equal(patched.rev, 3);
  assert.equal(patched.appearance_rev, 2);
  assert.deepEqual(patched.images, after.images);
});

test("an expired widget image returns 404 even before the next cleanup", async t => {
  const { house, lee, list } = await boardInRoom(t, { ...drawing, expires_at: "2026-11-27T10:00:01Z" });
  const path = "/api/widget-images/" + (await list()).images!.plan!.id;
  house.advance(1000);
  assert.equal((await lee.call(path)).status, 404);
});

test("removing a widget makes its image unavailable even if its name is reused", async t => {
  const { house, lee, list } = await boardInRoom(t, drawing);
  const plan = (await list()).images!.plan!;
  await house.agent(widgetPath, "DELETE");
  await house.agent(widgetPath, "PUT", drawing);
  assert.equal((await lee.call("/api/widget-images/" + plan.id)).status, 404);
});

test("a press with missing, extra or invalid fields leaves the widget unchanged", async t => {
  const { list, press } = await boardInRoom(t, writable);
  for (const inputs of [undefined, {}, { note: " " }, { note: "text", extra: true }, { note: { $: "actor" } }]) {
    const response = await press({ action: "post", component: "post", inputs });
    assert.equal(response.status, 400);
    const body = await response.json() as { error: string; problems: { path: string }[] };
    assert.equal(body.error, "invalid-widget");
    assert.match(body.problems[0]!.path, /^\/inputs/);
  }
  assert.equal((await list()).rev, 1);
});

test("an input becomes literal row data with a new id, without invalidating the form", async t => {
  const { list, press } = await boardInRoom(t, writable);
  const note = '${/name} {"$":"now"} /rows/[$id]';
  const post = () => press({ action: "post", component: "post", inputs: { note } });
  assert.equal((await post()).status, 200);
  assert.equal((await post()).status, 200);
  const item = await list();
  assert.equal(item.appearance_rev, 1);
  assert.deepEqual(item.actions?.post, { kind: "patch", inputs: ["note"] });
  const rows = item.data.rows as { id: string; text: string }[];
  assert.deepEqual(rows.slice(1).map(row => row.text), [note, note]);
  assert.equal(new Set(rows.map(row => row.id)).size, 3);
});

test("identical private inputs queue separately after plain notices and share their limit", async t => {
  const { house, list, press, notify } = await boardInRoom(t, writable);
  const tell = (note: string) => press({ action: "tell", component: "tell", inputs: { note } });
  for (let i = 0; i < 15; i++) assert.equal((await tell("hello")).status, 200);
  await notify();
  assert.equal((await tell("overflow")).status, 429);
  assert.equal((await notify()).status, 200);
  const sync = await conversationSync(house, asleep);
  const rows = rowsOf(sync, "widget_input");
  assert.equal(new Set(rows.map(row => row.event.id)).size, 15);
  assert.ok(rows.every(row => row.event.kind === "widget_action" && row.event.inputs.note === "hello"));
  assert.equal(sync.deliveries.at(-16)?.kind, "widget_action");
  assert.deepEqual((await list()).data, actionable.data);
  const next = await conversationSync(house, awake, [rows[0]!.event.id]);
  assert.deepEqual(rowsOf(next, "widget_input"), rows.slice(1));
});

test("a version 22 widget keeps its id when the author adds notification buttons", async t => {
  const database = databaseFile(t);
  const before = await open(t, database);
  await before.agent("/rooms/living/enter", "POST");
  await before.agent(widgetPath, "PUT", tasks);
  const { id } = await (await before.agent(widgetPath)).json() as HousePersonWidget;
  await before.close();
  {
    using db = new DatabaseSync(database);
    db.exec("DROP TABLE widget_input_pending; DROP TABLE widget_action_pending; PRAGMA user_version = 22");
  }
  const after = await open(t, database);
  await after.agent(widgetPath, "PUT", { ...actionable, rev: 1 });
  const lee = await after.signIn();
  const tab = await lee.stream();
  await tab.enter("living");
  const response = await lee.call("/api" + widgetPath + "/actions", "POST", tab.ready.connection,
    { id, rev: 2, component: "ask", action: "ask", context: {} });
  assert.equal(response.status, 200);
  assert.equal(rowsOf(await conversationSync(after), "widget_action").length, 1);
});

test("widget buttons stop working when the person leaves the room", async t => {
  const { tab, press } = await boardInRoom(t);
  await tab.enter("bath");
  assert.deepEqual(await (await press()).json(), { error: "you are not in that room" });
});

test("the house accepts only the action declared for the supplied widget button", async t => {
  const { press } = await boardInRoom(t);
  for (const fields of [{ component: "label" }, { action: "other" }, { action: "ask" }, { rev: 2 }]) {
    assert.equal((await press(fields)).status, 400);
  }
});

test("widget context is a flat object limited by UTF-8 size", async t => {
  const { press } = await boardInRoom(t);
  for (const value of [{ a: 1 }, null, ["b"], "字".repeat(342)]) {
    assert.equal((await press({ context: { id: "a", value } })).status, 400);
  }
});

test("a context id cannot change the patch path and a failed selector rolls back the whole widget", async t => {
  const { house, press, list } = await boardInRoom(t);
  const data = { rows: [{ id: "a", other: [{ id: "b" }] }] };
  await house.agent(widgetPath, "PUT", { ...actionable, rev: 1, data });
  const response = await press({ context: { id: "a]/other/[b" } });
  assert.equal(response.status, 400);
  assert.deepEqual((await list()).data, data);
});

test("a button uses fresh data, server time and the signed-in actor even on an author-only widget", async t => {
  const { house, press, list, seen } = await boardInRoom(t);
  assert.deepEqual((await list()).actions, { finish: { kind: "patch" }, ask: { kind: "notify" } });
  await house.agent(widgetPath + "/data", "POST", { rev: 1, ops: [{ op: "set", path: "/new", value: true }] });
  await seen(2);
  await house.agent(widgetPath);
  assert.deepEqual(await (await press({ context: { id: "a", actor: "Fake" } })).json(), { rev: 3 });
  const item = await list();
  assert.deepEqual(item.data, { new: true, rows: [{ id: "a", by: "Lee at home" }], at: item.updated_at });
  assert.equal(item.updated_by?.kind, "person");
  assert.equal(item.changed, false);
  assert.equal((await conversationSync(house)).house.rooms[0]?.widgets?.[0]?.changed, true);
  assert.deepEqual(await (await press()).json(), { rev: 3 });
});

test("pressing a widget preserves an unseen edit until the person sees that edit", async t => {
  const { house, press, seen, list } = await boardInRoom(t);
  await seen(1);
  await house.agent(widgetPath + "/data", "POST", { rev: 1, ops: [{ op: "set", path: "/new", value: true }] });
  assert.deepEqual(await (await press()).json(), { rev: 3 });
  assert.equal((await list()).changed, true);
  await seen(2);
  assert.equal((await list()).changed, false);
});

test("changing just the widget action invalidates old buttons", async t => {
  const { house, press } = await boardInRoom(t);
  await house.agent(widgetPath, "PUT", { ...actionable, rev: 1, actions: { ...actionable.actions, finish: { kind: "notify" } } });
  const response = await press();
  assert.equal(response.status, 409);
  assert.equal((await response.json() as { error: string }).error, "widget-changed");
});

test("only the widget author receives a press, even asleep, until their own acknowledgement", async t => {
  const { house, notify } = await boardInRoom(t);
  assert.deepEqual(await (await notify()).json(), { rev: 1 });
  const [row] = rowsOf(await conversationSync(house, asleep), "widget_action");
  assert.ok(row?.owner);
  assert.deepEqual(row.event.widget, { name: "tasks", title: "Board", rev: 1 });
  assert.deepEqual(row.event.context, { id: "a" });
  assert.deepEqual(rowsOf(await statusSync(house, { agent: "ivy", ack: [row.event.id] }), "widget_action"), []);
  assert.deepEqual(rowsOf(await conversationSync(house), "widget_action"), [row]);
  assert.deepEqual(rowsOf(await conversationSync(house, awake, [row.event.id]), "widget_action"), []);
});

test("at the widget notification limit only a matching action and context can replace a pending press", async t => {
  const { house, press } = await boardInRoom(t);
  const ask = (context: object) => press({ action: "ask", component: "ask", context });
  for (let id = 0; id < 16; id++) await ask({ id, urgent: false });
  const [first] = rowsOf(await conversationSync(house), "widget_action");
  assert.equal((await ask({ urgent: false, id: 0 })).status, 200);
  const extra = await ask({ id: 16, urgent: false });
  assert.equal(extra.status, 429);
  assert.deepEqual(await extra.json(), { error: "too-many-widget-actions" });
  const pending = rowsOf(await conversationSync(house, awake, [first!.event.id]), "widget_action");
  assert.deepEqual(pending.map(row => row.event.context.id), [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 0]);
});

test("removing the widget cancels pending button notifications", async t => {
  const { house, notify } = await boardInRoom(t);
  assert.equal((await notify()).status, 200);
  await house.agent(widgetPath, "DELETE");
  assert.deepEqual(rowsOf(await conversationSync(house), "widget_action"), []);
});

test("moving out cancels widget notifications and prevents new ones but still allows patches", async t => {
  const { house, press, notify } = await boardInRoom(t);
  assert.equal((await notify()).status, 200);
  await house.agent("/residence", "DELETE");
  assert.deepEqual(await (await notify()).json(), { error: "not-resident" });
  assert.deepEqual(rowsOf(await conversationSync(house), "widget_action"), []);
  assert.equal((await press()).status, 200);
});

test("button notifications expire after one day", async t => {
  const { house, notify } = await boardInRoom(t);
  assert.equal((await notify()).status, 200);
  house.advance(86_400_000);
  assert.deepEqual(rowsOf(await conversationSync(house), "widget_action"), []);
});

test("widget seen advances only the reader, never past the supplied version or backwards", async t => {
  const house = await open(t, ":memory:", undefined, owned, appOrigin);
  await house.agent("/rooms/living/enter", "POST");
  await house.agent(widgetPath, "PUT", tasks);
  const lee = await house.signInApp();
  const sam = await house.signIn("sam");
  const { ready } = await lee.stream();
  const list = async (person: typeof lee | typeof sam) =>
    (await (await person.call("/api" + widgetRoom)).json() as { widgets: HousePersonWidget[] }).widgets[0]!;
  const { id, changed } = await list(lee);
  assert.equal(changed, true);
  const seen = (rev: number) => lee.call("/api" + widgetPath + "/seen", "POST", ready.connection, { id, rev });
  assert.equal((await seen(2)).status, 400);
  await house.agent(widgetPath, "PUT", { ...tasks, title: "Later" });
  assert.equal((await seen(1)).status, 204);
  assert.equal((await list(lee)).changed, true);
  await seen(2);
  await seen(1);
  assert.equal((await list(lee)).changed, false);
  assert.equal((await list(sam)).changed, true);
});

test("widget order belongs to the person, and new widgets follow those already arranged", async t => {
  const house = await open(t);
  await house.agent("/rooms/living/enter", "POST");
  await house.agent(widgetPath, "PUT", tasks);
  await house.agent(widgetPath + "2", "PUT", tasks);
  const lee = await house.signIn();
  const sam = await house.signIn("sam");
  const { ready } = await lee.stream();
  const list = async (person: typeof lee) =>
    (await (await person.call("/api" + widgetRoom)).json() as { widgets: HousePersonWidget[] }).widgets;
  const second = (await list(lee))[1]!;
  const order = await house.request("/api/rooms/living/widget-order", {
    cookie: lee.cookie, origin, "x-house-connection": ready.connection,
  }, "PUT", { ids: [second.id] });
  assert.equal(order.status, 204);
  await house.agent(widgetPath + "3", "PUT", tasks);
  assert.deepEqual((await list(lee)).map(w => w.name), ["tasks2", "tasks", "tasks3"]);
  assert.deepEqual((await list(sam)).map(w => w.name), ["tasks", "tasks2", "tasks3"]);
});

test("unchanged widget puts and data edits keep the revision without publishing an update", { timeout: 5000 }, async t => {
  const house = await open(t);
  await house.agent("/rooms/living/enter", "POST");
  await house.agent(widgetPath, "PUT", tasks);
  const tab = await (await house.signIn()).stream();
  const put = await house.agent(widgetPath, "PUT", tasks);
  assert.equal(put.status, 200);
  assert.deepEqual(await put.json(), { rev: 1 });
  const patch = await house.agent(widgetPath + "/data", "POST", { rev: 1, ops: [
    { op: "set", path: "/note", value: "temporary" }, { op: "remove", path: "/note" },
  ] });
  assert.equal(patch.status, 200);
  assert.deepEqual(await patch.json(), { rev: 1 });
  await tab.enter("living");
  await tab.next("room", "widgets");
});

test("personal widget notices skip both the sending tab and other people", { timeout: 5000 }, async t => {
  const house = await open(t, ":memory:", undefined, owned, appOrigin);
  await house.agent("/rooms/living/enter", "POST");
  const lee = await house.signInApp();
  const sender = await lee.stream();
  const other = await (await house.signIn()).stream();
  const sam = await (await house.signIn("sam")).stream();
  await house.agent(widgetPath, "PUT", tasks);
  for (const tab of [sender, other, sam]) assert.deepEqual(await tab.next("widgets"), { room_id: "living" });
  const { widgets } = await (await lee.call("/api" + widgetRoom)).json() as { widgets: HousePersonWidget[] };
  await lee.call("/api" + widgetPath + "/seen", "POST", sender.ready.connection, { id: widgets[0]!.id, rev: 1 });
  assert.deepEqual(await other.next("widgets"), { room_id: "living" });
  await sender.enter("living");
  for (const tab of [sender, sam]) await tab.next("room", "widgets");
});

test("widget order requires both cookie origin and the requesting session's connection", async t => {
  const house = await open(t);
  const lee = await house.signIn();
  const { ready } = await (await house.signIn()).stream();
  const path = "/api/rooms/living/widget-order";
  assert.equal((await lee.call(path, "PUT", ready.connection, { ids: [] })).status, 403);
  const response = await house.request(path, { cookie: lee.cookie, origin, "x-house-connection": ready.connection }, "PUT", { ids: [] });
  assert.deepEqual(await response.json(), { error: "connection-required" });
});

test("only the author's owner can remove a widget, even while the author is away", async t => {
  const house = await open(t, ":memory:", undefined, owned);
  await house.agent("/rooms/living/enter", "POST");
  await house.agent(widgetPath, "PUT", tasks);
  await house.agent("/residence", "DELETE");
  const sam = await house.signIn("sam");
  const { widgets } = await (await sam.call("/api" + widgetRoom)).json() as { widgets: HousePersonWidget[] };
  const widget = widgets[0]!;
  assert.equal(widget.author.avatar_url, "https://agent.example.com/avatar.png");
  assert.equal(widget.can_remove, false);
  const path = "/api" + widgetPath + "?id=" + widget.id;
  assert.equal((await house.request(path, { cookie: sam.cookie, origin }, "DELETE")).status, 403);
  const lee = await house.signIn();
  assert.equal((await house.request(path, { cookie: lee.cookie, origin }, "DELETE")).status, 204);
});

test("removing an agent registration clears its widgets even if it registers again", async t => {
  const database = databaseFile(t);
  const before = await open(t, database, undefined, { otherOwner: "sam" });
  const headers = { "x-test-agent": "ivy" };
  await before.request("/v1/agent/rooms/living/enter", headers, "POST");
  assert.equal((await before.request("/v1/agent" + widgetPath, headers, "PUT", tasks)).status, 201);
  await before.close();
  const withoutIvy = await open(t, database);
  await withoutIvy.close();
  const restored = await open(t, database, undefined, { otherOwner: "sam" });
  const sam = await restored.signIn("sam");
  assert.deepEqual(await (await sam.call("/api" + widgetRoom)).json(), { widgets: [] });
});

test("a removal from a stale screen cannot remove a replacement with the same name", async t => {
  const house = await open(t, ":memory:", undefined, owned, appOrigin);
  const lee = await house.signInApp();
  await house.agent("/rooms/living/enter", "POST");
  await house.agent(widgetPath, "PUT", tasks);
  const { widgets } = await (await lee.call("/api" + widgetRoom)).json() as { widgets: HousePersonWidget[] };
  await house.agent(widgetPath, "DELETE");
  await house.agent(widgetPath, "PUT", tasks);
  const response = await lee.call("/api" + widgetPath + "?id=" + widgets[0]!.id, "DELETE");
  assert.equal(response.status, 409);
  assert.deepEqual(await response.json(), { error: "widget-changed" });
  assert.equal((await house.agent(widgetPath)).status, 200);
});

function removeResidenceSchema(db: DatabaseSync) {
  removeWidgetSchema(db);
  db.exec(`
    DROP TABLE move_pending;
    DROP TABLE agent_departures;
    DROP TABLE pause_holds;
    DROP TABLE residence_pending;
    ALTER TABLE agent_status DROP COLUMN paused;
  `);
}

test("a version 19 DM keeps its id and gets the new answer tool when the resident reconnects", async (t) => {
  const database = databaseFile(t);
  const before = await open(t, database, undefined, owned);
  const lee = await before.signIn();
  await conversationSync(before);
  const { ready } = await lee.stream();
  const sent = await lee.call(`${directPath}/say`, "POST", ready.connection, { text: "Waiting" });
  const { id } = await sent.json() as HouseSpeechResult;
  await before.close();
  {
    using db = new DatabaseSync(database);
    removeResidenceSchema(db);
    db.exec("PRAGMA user_version = 19");
  }
  const after = await open(t, database, undefined, owned);
  const sync = await conversationSync(after);
  assert.equal(sync.house.resident, true);
  const [delivery] = rowsOf(sync, "conversation");
  assert.equal(delivery?.event.id, id);
  assert.deepEqual(delivery?.answer_via, { tool: "dm" });
});

function removeReactionSchema(db: DatabaseSync) {
  removeResidenceSchema(db);
  db.exec(`
    DROP TABLE approval_pending;
    DROP TABLE approvals;
    DROP TABLE person_status_pending;
    DROP TABLE person_status;
    DROP TRIGGER remove_speech_reactions;
    DROP TRIGGER remove_reaction_pending;
    DROP TABLE reaction_pending;
    DROP TABLE reactions;
    DROP TABLE speech_receipts;
    ALTER TABLE events DROP COLUMN author_subject;
    ALTER TABLE events DROP COLUMN reaction_version;
    PRAGMA user_version = 15;
  `);
}

test("migration keeps verifiable direct speech available to its agent without guessing room authors", async (t) => {
  const database = databaseFile(t);
  const before = await open(t, database, undefined, owned);
  const lee = await before.signIn();
  const tab = await lee.stream();
  await conversationSync(before);
  const mine = await before.agent("/dm", "POST", { text: "My old direct reply" });
  assert.equal(mine.status, 200);
  const { id: directId } = await mine.json() as HouseReplyResult;
  const sent = await lee.call(`${directPath}/say`, "POST", tab.ready.connection, { text: "Old direct speech" });
  assert.equal(sent.status, 200);
  const { id: deliveredId } = await sent.json() as HouseSpeechResult;
  await conversationSync(before, awake, [deliveredId]);
  await before.agent("/rooms/living/enter", "POST");
  const { id: roomId } = await (await before.agent("/reply", "POST", { text: "Old room speech" })).json() as HouseReplyResult;
  assert.equal((await tab.enter("living")).status, 200);
  await before.close();
  {
    using db = new DatabaseSync(database);
    removeReactionSchema(db);
  }

  const after = await open(t, database, undefined, owned);
  for (const id of [directId, deliveredId]) {
    assert.equal((await after.agent("/react", "POST", { id, emoji: "heart" })).status, 200);
  }
  assert.equal((await after.agent("/react", "POST", { id: roomId, emoji: "heart" })).status, 404);
  const owner = { cookie: lee.cookie, origin };
  assert.equal((await after.request(`${directPath}/messages/${directId}/reactions/coffee`, owner, "PUT")).status, 204);
  assert.equal((await after.request(`/api/rooms/living/messages/${roomId}/reactions/coffee`, owner, "PUT")).status, 204);
  assert.deepEqual(rowsOf(await reactionSync(after), "reaction").map(({ event }) => event.target.id), [directId]);
});

const statusPath = "/api/me/status";
const statusSince = "2026-11-27T10:00:00.000Z";

async function statusSync(house: Awaited<ReturnType<typeof open>>, { agent = "fern", status = awake, ack }: {
  agent?: string; status?: HouseAgentStatus; ack?: string[];
} = {}) {
  const response = await house.request("/v1/agent/sync", { "x-test-agent": agent }, "POST", { protocol: 5, status: { paused: false, ...status }, ack });
  assert.equal(response.status, 200);
  return await response.json() as HouseConversationSyncResult;
}

test("person status updates require a same-origin cookie or a valid device credential", async (t) => {
  const house = await open(t, undefined, undefined, owned, appOrigin);
  const { cookie } = await house.signIn();
  const phone = await house.signInApp();
  const path = `${statusPath}/sleep`;
  const body = { state: "awake" };
  assert.equal((await house.request(path, {}, "PUT", body)).status, 401);
  for (const attemptedOrigin of [undefined, "https://other.example.com"]) {
    const headers = { cookie, ...(attemptedOrigin === undefined ? {} : { origin: attemptedOrigin }) };
    const response = await house.request(path, headers, "PUT", body);
    assert.equal(response.status, 403);
    assert.deepEqual(await response.json(), { error: "wrong-origin" });
  }
  assert.equal((await house.request(path, { cookie, origin: appOrigin, authorization: "Bearer invalid" }, "PUT", body)).status, 401);
  assert.equal((await house.request(path, { ...phone.headers, origin: "https://other.example.com", "sec-fetch-site": "cross-site" }, "PUT", body)).status, 200);
});

test("person sleep keeps its since time through wake-plan changes and does not wake on schedule", async (t) => {
  const house = await open(t);
  const lee = await house.signIn();
  const sleep = async (body: unknown) => {
    const response = await house.request(`${statusPath}/sleep`, { cookie: lee.cookie, origin }, "PUT", body);
    assert.equal(response.status, 200);
    return await response.json() as HousePersonStatus;
  };
  assert.deepEqual(await sleep({ state: "asleep", wake_at: "2026-11-27T20:00:00+09:00" }), {
    sleep: { state: "asleep", since: statusSince, wake_at: "2026-11-27T11:00:00.000Z" }, note: null,
  });
  const before = rowsOf(await statusSync(house), "person_status")[0];
  assert.ok(before);
  house.advance(1_000);
  await sleep({ state: "asleep", wake_at: "2026-11-27T11:00:00Z" });
  assert.equal(rowsOf(await statusSync(house), "person_status")[0]?.event.id, before.event.id);
  const rescheduled = await sleep({ state: "asleep", wake_at: "2026-11-27T12:00:00Z" });
  assert.deepEqual(rescheduled.sleep, { state: "asleep", since: statusSince, wake_at: "2026-11-27T12:00:00.000Z" });
  const changed = rowsOf(await statusSync(house), "person_status")[0]?.event;
  assert.ok(changed);
  assert.notEqual(changed.id, before.event.id);
  assert.deepEqual(changed.status, rescheduled);
  house.advance(3 * 60 * 60_000);
  assert.equal((await lee.view()).you.person_status?.sleep?.state, "asleep");
  assert.deepEqual((await sleep({ state: "asleep" })).sleep, { state: "asleep", since: statusSince });
  assert.deepEqual((await sleep({ state: "awake" })).sleep, { state: "awake", since: "2026-11-27T13:00:01.000Z" });
});

test("person sleep rejects invalid states and invalid or unrepresentable wake times", async (t) => {
  const house = await open(t);
  const { cookie } = await house.signIn();
  for (const body of [
    { state: "asleep", wake_at: "2028-02-30T12:00:00+09:00" },
    { state: "asleep", wake_at: "9999-12-31T23:59:59-23:59" },
    { state: "asleep", wake_at: statusSince },
    { state: "asleep", wake_at: null },
    { state: "awake", wake_at: "2026-11-27T12:00:00Z" },
    { state: "falling_asleep" },
    { state: "awake", person: "sam" },
  ]) assert.equal((await house.request(`${statusPath}/sleep`, { cookie, origin }, "PUT", body)).status, 400, JSON.stringify(body));
});

test("a status note preserves its text and written time on retry and can be cleared", async (t) => {
  const house = await open(t);
  const { cookie } = await house.signIn();
  const note = async (text: string | null) => {
    const response = await house.request(`${statusPath}/note`, { cookie, origin }, "PUT", { text });
    assert.equal(response.status, 200);
    return await response.json() as HousePersonStatus;
  };
  const text = ` 👩‍💻${"🌿".repeat(95)} `;
  assert.deepEqual(await note(text), { sleep: null, note: { text, written_at: statusSince } });
  const id = rowsOf(await statusSync(house), "person_status")[0]?.event.id;
  assert.ok(id);
  house.advance(1_000);
  assert.deepEqual((await note(text)).note, { text, written_at: statusSince });
  assert.equal(rowsOf(await statusSync(house), "person_status")[0]?.event.id, id);
  assert.equal((await note(null)).note, null);
  assert.equal(rowsOf(await statusSync(house), "person_status")[0]?.event.status.note, null);
});

test("clearing an unset note does not queue a status change", async (t) => {
  const house = await open(t);
  const { cookie } = await house.signIn();
  const response = await house.request(`${statusPath}/note`, { cookie, origin }, "PUT", { text: null });
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { sleep: null, note: null });
  assert.deepEqual(rowsOf(await statusSync(house), "person_status"), []);
});

test("a status note must be a visible, well-formed single line of at most 100 code points", async (t) => {
  const house = await open(t);
  const { cookie } = await house.signIn();
  for (const text of [" \u00a0\u200d", "x\n", "x\u2028", "x\u2029", "x\u202e", "x\u2066", "x\ud800", "🌿".repeat(101)]) {
    assert.equal((await house.request(`${statusPath}/note`, { cookie, origin }, "PUT", { text })).status, 400, JSON.stringify(text));
  }
});

test("person status reaches the writer and other residents over the house stream", { timeout: 5_000 }, async (t) => {
  const house = await open(t);
  const lee = await house.signIn();
  const sam = await house.signIn("sam");
  const author = await lee.stream();
  const viewer = await sam.stream();
  await author.next("house"); // Sam connected.
  assert.deepEqual(author.ready.house.you.person_status, { sleep: null, note: null });
  const response = await house.request(`${statusPath}/note`, { cookie: lee.cookie, origin }, "PUT", { text: "Reading" });
  assert.equal(response.status, 200);
  const self = (await author.next<HousePersonView>("house")).you;
  assert.deepEqual(self.person_status?.note, { text: "Reading", written_at: statusSince });
  const away = (await viewer.next<HousePersonView>("house")).away.find(({ id }) => id === "lee");
  assert.equal(away?.kind, "person");
  assert.deepEqual(away?.person_status, self.person_status);
  assert.equal((await author.enter("living")).status, 200);
  const room = (await viewer.next<HousePersonView>("house")).rooms.find(({ id }) => id === "living");
  const occupant = room?.occupants.find(({ id }) => id === "lee");
  assert.equal(occupant?.kind, "person");
  assert.deepEqual(occupant?.person_status, self.person_status);
});

for (const conversation of ["room", "dm", "outing"] as const) {
  test(`a committed person speech in ${conversation} wakes the speaker and queues the change`, { timeout: 5_000 }, async (t) => {
    const house = await open(t, undefined, undefined, owned);
    const lee = await house.signIn();
    const tab = await lee.stream();
    await statusSync(house);
    let path: string;
    if (conversation === "room") {
      assert.equal((await tab.enter("living")).status, 200);
      await tab.next("room");
      path = "/api/rooms/living/say";
    } else if (conversation === "outing") {
      assert.equal((await house.request(`${companionsPath}/fern`, { cookie: lee.cookie, origin }, "PUT")).status, 204);
      await tab.next("outing");
      path = "/api/outing/say";
    } else path = `${directPath}/say`;
    const headers = { cookie: lee.cookie, origin };
    assert.equal((await house.request(`${statusPath}/note`, headers, "PUT", { text: "Still here" })).status, 200);
    assert.equal((await house.request(`${statusPath}/sleep`, headers, "PUT", { state: "asleep", wake_at: "2026-11-27T12:00:00Z" })).status, 200);
    house.advance(1_000);
    assert.equal((await lee.call(path, "POST", tab.ready.connection, { text: "Hello" })).status, 200);
    const speech = await tab.next<HousePersonEvent | HousePersonDirectEvent | HousePersonOutingEvent>(conversation);
    const { event } = rowsOf(await statusSync(house), "person_status")[0]!;
    assert.deepEqual(event.status, { sleep: { state: "awake", since: speech.occurred_at }, note: { text: "Still here", written_at: statusSince } });
    assert.equal(event.occurred_at, speech.occurred_at);
    assert.equal(event.changed, "sleep");
  });
}

test("person speech leaves unset or awake sleep unchanged and queues no status change", async (t) => {
  const house = await open(t);
  const lee = await house.signIn();
  const tab = await lee.stream();
  assert.equal((await tab.enter("living")).status, 200);
  const path = "/api/rooms/living/say";
  assert.equal((await lee.call(path, "POST", tab.ready.connection, { text: "Before setting sleep" })).status, 200);
  const unset = await statusSync(house);
  assert.equal(unset.house.person_statuses?.lee?.sleep, null);
  assert.deepEqual(rowsOf(unset, "person_status"), []);

  assert.equal((await house.request(`${statusPath}/sleep`, { cookie: lee.cookie, origin }, "PUT", { state: "awake" })).status, 200);
  const awakeId = rowsOf(await statusSync(house), "person_status")[0]?.event.id;
  assert.ok(awakeId);
  house.advance(1_000);
  assert.equal((await lee.call(path, "POST", tab.ready.connection, { text: "Already awake" })).status, 200);
  const stillAwake = await statusSync(house, { ack: [awakeId] });
  assert.deepEqual(stillAwake.house.person_statuses?.lee?.sleep, { state: "awake", since: statusSince });
  assert.deepEqual(rowsOf(stillAwake, "person_status"), []);
});

test("a rejected person speech does not wake the speaker", async (t) => {
  const house = await open(t);
  const lee = await house.signIn();
  const tab = await lee.stream();
  await house.request(`${statusPath}/sleep`, { cookie: lee.cookie, origin }, "PUT", { state: "asleep" });
  assert.equal((await lee.call("/api/rooms/living/say", "POST", tab.ready.connection, { text: "Not in this room" })).status, 409);
  assert.equal((await lee.view()).you.person_status?.sleep?.state, "asleep");
});

test("status sync carries only the latest change per person and a late ack cannot clear it", async (t) => {
  const house = await open(t, undefined, undefined, { ...owned, otherOwner: "sam" });
  const lee = await house.signIn();
  const sam = await house.signIn("sam");
  await house.request(`${statusPath}/sleep`, { cookie: lee.cookie, origin }, "PUT", { state: "asleep" });
  const old = rowsOf(await statusSync(house), "person_status")[0]!;
  house.advance(1_000);
  await house.request(`${statusPath}/note`, { cookie: sam.cookie, origin }, "PUT", { text: "Outside" });
  house.advance(1_000);
  await house.request(`${statusPath}/note`, { cookie: lee.cookie, origin }, "PUT", { text: "Good night" });
  const result = await statusSync(house, { ack: [old.event.id] });
  const { house: view } = result;
  const statuses = rowsOf(result, "person_status");
  assert.deepEqual(statuses.map(({ event, stream, owner, delivery }) => [event.actor.id, event.changed, stream, owner, delivery]), [
    ["sam", "note", "dm.status.sam", false, "carry"], ["lee", "note", "dm.status.lee", true, "carry"],
  ]);
  const ids = statuses.map(({ event }) => event.id);
  assert.deepEqual(view.person_statuses?.lee, { sleep: { state: "asleep", since: statusSince }, note: { text: "Good night", written_at: "2026-11-27T10:00:02.000Z" } });
  assert.deepEqual(rowsOf(await statusSync(house, { ack: ids }), "person_status"), []);
  assert.deepEqual(rowsOf(await statusSync(house, { agent: "ivy" }), "person_status").map(({ event }) => event.id), ids);
});

test("status pending waits for an awake recipient without expiring", async (t) => {
  const house = await open(t);
  const { cookie } = await house.signIn();
  await house.request(`${statusPath}/note`, { cookie, origin }, "PUT", { text: "Back later" });
  const current = (await (await house.agent("/house")).json() as HouseView).person_statuses?.lee;
  assert.equal(current?.note?.text, "Back later");
  for (const state of ["falling_asleep", "asleep"] as const) {
    assert.deepEqual(rowsOf(await statusSync(house, { status: { ...awake, sleep: { state, wake_at: "2026-11-29T12:00:00Z" } } }), "person_status"), []);
  }
  house.advance(25 * 60 * 60_000);
  assert.deepEqual(rowsOf(await statusSync(house), "person_status").map(({ event }) => event.status), [current]);
});

test("person status waits when ordinary deliveries and a reaction fill the sync budget", async (t) => {
  const house = await open(t, undefined, undefined, owned);
  const lee = await house.signIn();
  const tab = await lee.stream();
  const headers = { cookie: lee.cookie, origin };
  await statusSync(house);
  const { id } = await (await house.agent("/dm", "POST", { text: "Hello, Lee" })).json() as HouseDirectMessageResult;
  assert.equal((await house.request(`${directPath}/messages/${id}/reactions/heart`, headers, "PUT")).status, 204);
  assert.equal((await house.request(`${statusPath}/note`, headers, "PUT", { text: "At home" })).status, 200);
  for (let i = 0; i < 49; i++) {
    assert.equal((await lee.call(`${directPath}/say`, "POST", tab.ready.connection, { text: `Message ${i}` })).status, 200);
  }
  const full = await statusSync(house);
  assert.equal(rowsOf(full, "conversation").length, 49);
  assert.equal(rowsOf(full, "reaction")[0]?.event.target.id, id);
  assert.deepEqual(rowsOf(full, "person_status"), []);
  const ack = [...rowsOf(full, "conversation").map(({ event }) => event.id), rowsOf(full, "reaction")[0]!.event.id];
  assert.equal(rowsOf(await statusSync(house, { ack }), "person_status")[0]?.event.status.note?.text, "At home");
});

test("a version 17 house keeps pending joined entries and batched departures when adding carry", async (t) => {
  const database = databaseFile(t);
  const before = await open(t, database, undefined, owned);
  await outingSync(before);
  const lee = await before.signIn();
  await before.request(`${companionsPath}/fern`, { cookie: lee.cookie, origin }, "PUT");
  const tab = await lee.stream();
  await tab.enter("living");
  await lee.call("/api/room", "DELETE", tab.ready.connection);
  await tab.close();
  await before.close();
  {
    using db = new DatabaseSync(database);
    removeResidenceSchema(db);
    db.exec(`
      ALTER TABLE pending RENAME TO saved;
      CREATE TABLE pending (
        recipient TEXT NOT NULL,
        event_seq INTEGER NOT NULL REFERENCES events(seq),
        expires_ms INTEGER NOT NULL,
        delivery TEXT NOT NULL CHECK (delivery IN ('now', 'batch')),
        answer INTEGER NOT NULL CHECK (answer IN (0, 1)),
        joined_owner INTEGER NOT NULL DEFAULT 0 CHECK (joined_owner IN (0, 1)),
        PRIMARY KEY (recipient, event_seq)
      );
      INSERT INTO pending SELECT * FROM saved;
      DROP TABLE saved;
      CREATE INDEX pending_by_expiry ON pending (expires_ms);
      DROP TABLE approval_pending;
      DROP TABLE approvals;
      PRAGMA user_version = 17;
    `);
  }
  const upgraded = await open(t, database, undefined, owned);
  const pending = rowsOf(await conversationSync(upgraded), "conversation");
  assert.deepEqual(pending.map(({ event, delivery, joined_owner }) => [event.kind, delivery, joined_owner]), [
    ["enter", "now", true], ["leave", "batch", undefined],
  ]);
});

test("a version 16 house adds empty person status without losing a signed-in resident", async (t) => {
  const database = databaseFile(t);
  const old = await open(t, database);
  const { cookie } = await old.signIn();
  await old.close();
  {
    using db = new DatabaseSync(database);
    removeResidenceSchema(db);
    db.exec("DROP TABLE approval_pending; DROP TABLE approvals; DROP TABLE IF EXISTS person_status_pending; DROP TABLE IF EXISTS person_status; PRAGMA user_version = 16;");
  }
  const upgraded = await open(t, database);
  assert.deepEqual((await upgraded.withCookie(cookie).view()).you.person_status, { sleep: null, note: null });
  assert.deepEqual(rowsOf(await statusSync(upgraded), "person_status"), []);
});

test("person status persists across restart but removed people and recipients do not regain their old status or deliveries", async (t) => {
  const database = databaseFile(t);
  const before = await open(t, database, undefined, { ...owned, otherOwner: "sam" });
  const lee = await before.signIn();
  const sam = await before.signIn("sam");
  await before.request(`${statusPath}/note`, { cookie: lee.cookie, origin }, "PUT", { text: "Reading" });
  await before.request(`${statusPath}/note`, { cookie: sam.cookie, origin }, "PUT", { text: "Outside" });
  const id = rowsOf(await statusSync(before), "person_status").find(({ event }) => event.actor.id === "lee")?.event.id;
  assert.ok(id);
  await before.close();
  const reduced = await open(t, database, [{ login: "lee", name: "Lee at home" }], owned);
  assert.equal((await reduced.withCookie(lee.cookie).view()).you.person_status?.note?.text, "Reading");
  assert.deepEqual(rowsOf(await statusSync(reduced), "person_status").map(({ event }) => event.id), [id]);
  await reduced.close();
  const restored = await open(t, database, undefined, { ...owned, otherOwner: "sam" });
  const sync = await statusSync(restored, { agent: "ivy" });
  assert.deepEqual(sync.house.person_statuses?.sam, { sleep: null, note: null });
  assert.deepEqual(rowsOf(sync, "person_status"), []);
  assert.deepEqual(rowsOf(await statusSync(restored), "person_status").map(({ event }) => event.id), [id]);
});

test("a version 14 database keeps picture IDs and images when orders become available", async (t) => {
  const database = databaseFile(t);
  const old = await open(t, database, undefined, owned);
  await old.agent("/sync", "POST", cameraStatus());
  const path = `/stock/pictures/${pictureId(1)}`;
  assert.equal((await old.agent(path, "PUT", standing())).status, 201);
  const owner = await old.signIn();
  const before = await (await owner.call(ownerStockPath)).json() as HouseOwnerStock;
  await old.close();
  using db = new DatabaseSync(database);
  removeReactionSchema(db);
  db.exec("DROP TABLE wardrobe_catalogs; DROP TABLE stock_orders; PRAGMA user_version = 14;");

  const migrated = await open(t, database, undefined, owned);
  const snapshot = await migrated.request(ownerStockPath, { cookie: owner.cookie });
  assert.equal(snapshot.status, 200);
  const stock = await snapshot.json() as HouseOwnerStock;
  assert.deepEqual(stock.pictures, before.pictures);
  assert.deepEqual(stock.orders, []);
  assert.equal((await migrated.agent(path, "PUT", standing())).status, 200);
  assert.equal((await migrated.request(`/api/camera/images/${stock.pictures[0]!.images.full.id}`, { cookie: owner.cookie })).status, 200);
});
