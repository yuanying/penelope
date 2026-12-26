// The real house server (packages/house) over made-up settings, behind a
// front that stands in for GitHub: /auth/github/start?as=<login> signs a
// browser in. The front also serves the repository's avatars as the agents'
// pictures. The agents are driven through the house's own API for them.
// The development server (dev.ts) and the checks in Chromium (browser/) stand
// on it. Nothing here is in the build.
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import http from "node:http";
import { type AddressInfo, createServer as createTcpServer } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";

import { EXPRESSIONS, type HouseAgentStatus, type HouseConversationDelivery, type HouseConversationSyncResult, type HouseDirectMessage, type HouseDirectMessageResult, type HouseOutingDelivery, type HouseReply, type HouseReplyResult, type HouseSync, type HouseWidgetUpload } from "@penelope/contract";
import type { AccessApproval } from "@penelope/contract/access";
import { parseConfig, startHouse } from "@penelope/house";

import { approvalRelay, approvalScenes, type ApprovalScene } from "./approvals.ts";
import { seedDms } from "./dm.ts";
import { locationScenes } from "./location.ts";
import { stockScenes } from "./stock.ts";
import { laundry, seedWidgets } from "./widgets.ts";

const AVATARS = path.join(import.meta.dirname, "../../../assets/avatars");
const AVATAR_PATH = "/__dev/avatars/";
/** Where the made-up GitHub says a person's picture is. Nothing answers there. */
export const PERSON_AVATAR = "https://avatars.example.com/u/";

export const ROOMS = [
  { id: "living", name: "居間", description: "みんなで話す場所", capacity: null },
  { id: "bath", name: "風呂", description: "一人で過ごす場所", capacity: 1 },
  { id: "penelope-room", name: "ペネロペの部屋", description: "ペネロペの個人の部屋。寝室として使う", capacity: null },
  { id: "natsumi-room", name: "なつみの部屋", description: "なつみの個人の部屋。寝室として使う", capacity: null },
  { id: "aki-room", name: "アキの部屋", description: "アキの個人の部屋。寝室として使う", capacity: null },
  { id: "myao-room", name: "ミャオの部屋", description: "ミャオの個人の部屋。寝室として使う", capacity: null },
  { id: "sayaka-room", name: "さやかの部屋", description: "さやかの個人の部屋。寝室として使う", capacity: null },
] as const;

export const AGENTS = [
  { id: "penelope", name: "ペネロペ" },
  { id: "natsumi", name: "なつみ" },
  { id: "aki", name: "アキ" },
  { id: "myao", name: "ミャオ" },
  { id: "sayaka", name: "さやか" },
] as const;
export type AgentId = (typeof AGENTS)[number]["id"] | "sora";

export const PEOPLE = [
  { login: "lee", name: "Lee", id: 42 },
  { login: "sam", name: "サム", id: 43 },
] as const;

const AWAKE: HouseAgentStatus = { mood: null, sleepiness: 20, sleep: { state: "awake" } };

export type FakeAgent = {
  /** Sends the status; the agent then stays connected until `stop`. Returns what the house had for it. */
  sync: (status?: HouseAgentStatus) => Promise<HouseConversationDelivery[]>;
  /** The deployment goes quiet: the house shows the agent as not connected once its last word is 15 seconds old. */
  stop: () => void;
  enter: (room: string) => Promise<void>;
  describe: (room: string, text: string) => Promise<void>;
  leave: () => Promise<void>;
  putWidget: (room: string, name: string, widget: HouseWidgetUpload) => Promise<void>;
  say: (room: string, text: string, to?: string[]) => Promise<void>;
  reply: (speech: HouseReply) => Promise<void>;
  dm: (speech: HouseDirectMessage) => Promise<HouseDirectMessageResult>;
  access: (items: AccessApproval[]) => Promise<void>;
  ask: (scene: ApprovalScene) => Promise<void>;
};

export type FakeHouse = {
  origin: string;
  agent: (id: AgentId) => FakeAgent;
  /** The status an agent last sent; none when its deployment is quiet. */
  statusOf: (id: AgentId) => HouseAgentStatus | undefined;
  /** Moves the house's clock on, and has the connected agents send their status again. */
  advance: (ms: number) => Promise<void>;
  now: () => number;
  seedDms?: () => Promise<void>;
  seedLocation?: () => Promise<void>;
  joinOuting: (agent: AgentId) => Promise<void>;
  /** Drops every connection of the browsers and takes no new one, as a network that went away, until `mend`. */
  cut: () => void;
  mend: () => void;
  close: () => Promise<void>;
};

async function freePort(): Promise<number> {
  const probe = createTcpServer();
  await new Promise<void>((resolve) => probe.listen(0, "127.0.0.1", resolve));
  const { port } = probe.address() as AddressInfo;
  await new Promise((resolve) => probe.close(resolve));
  return port;
}

export type FakeHouseOptions = {
  webDir: string;
  port?: number;
  /** How far behind the real time the house's clock starts, so that a made-up evening can be played up to now. */
  behindMs?: number;
  withDmScenes?: boolean;
  /** The screenshot script drives syncs itself to capture requests before they take effect. */
  manualSync?: boolean;
  onPause?: (agent: AgentId) => void;
  withLocationScenes?: boolean;
  withStockScenes?: boolean;
  publicUrl?: string;
  /** Adds to each page the front serves, before `</body>`. */
  pageTail?: string;
  /** Called with what an agent was delivered each time it syncs: the development server answers from here. */
  onDelivery?: (agent: AgentId, delivery: HouseConversationDelivery, house: FakeHouse) => void;
  onOutingDelivery?: (agent: AgentId, delivery: HouseOutingDelivery, house: FakeHouse) => void;
};

export async function startFakeHouse({ webDir, port, behindMs = 0, withDmScenes, manualSync, onPause, withLocationScenes, withStockScenes, publicUrl, pageTail, onDelivery, onOutingDelivery }: FakeHouseOptions): Promise<FakeHouse> {
  const frontPort = port ?? (await freePort());
  const origin = `http://127.0.0.1:${frontPort}`;
  const assetOrigin = publicUrl ? new URL(publicUrl).origin : origin;
  const publicOrigin = publicUrl ? assetOrigin : withLocationScenes ? "https://house.example.com" : origin;
  let skew = -behindMs;
  const now = () => Date.now() + skew;

  // The house reads the OAuth App's secret from a file. Nothing asks GitHub with it here.
  const scratch = mkdtempSync(path.join(tmpdir(), "penelope-house-web-"));
  writeFileSync(path.join(scratch, "client-secret"), "unused");
  const agents = withDmScenes ? [...AGENTS, { id: "sora", name: "そら" }] : AGENTS;
  const config = parseConfig({
    name: "Example house",
    database: ":memory:",
    stock: { dir: path.join(scratch, "stock") },
    listen: { host: "127.0.0.1", port: 0 },
    rooms: ROOMS.map((room) => ({ ...room, mcp_servers: ["calendar", "mail"] })),
    mcp: {
      relay: { url: "https://relay.example.com", token_file: path.join(scratch, "client-secret") },
      servers: [{ id: "calendar", tools: [{ name: "create" }] }, { id: "mail", tools: [{ name: "trash" }] }],
    },
    agents: agents.map(({ id, name }) => ({
      id,
      name,
      service_account: `example/${id}`,
      owner_login: "lee",
      ...(id === "sora" ? { avatar_url: assetOrigin + "/__dev/sky.svg" } : { avatar_url: `${assetOrigin}${AVATAR_PATH}${id}/icons/neutral.webp`, avatar_urls: Object.fromEntries(EXPRESSIONS.map((expression) => [expression, `${assetOrigin}${AVATAR_PATH}${id}/icons/${expression}.webp`])) }),
      personal_url: `https://${id}.example.com/`,
    })),
    people: PEOPLE.map(({ login, name }) => ({ login, name })),
    web_dir: webDir,
    auth: {
      // Never asked: the check below answers for the agents.
      gated_assertion: { issuer: "https://gate.example.com", jwks_url: "https://gate.example.com/jwks", public_url: "https://house.example.com" },
      github: { client_id: "dev", client_secret_file: path.join(scratch, "client-secret"), public_url: publicOrigin },
    },
  });
  const server = await startHouse(config, {
    now,
    log: () => {},
    relay: approvalRelay(now),
    checks: [
      {
        name: "dev",
        precedence: 0,
        carries: (headers) => typeof headers["x-dev-agent"] === "string",
        check: async (headers) => ({ kind: "subject", subject: `system:serviceaccount:example:${String(headers["x-dev-agent"])}` }),
      },
    ],
    // The code the front hands the house is `<login>:<id>`; GitHub would turn it into this profile.
    github: async (url, init) => {
      if (String(url).endsWith("/access_token")) {
        return Response.json({ access_token: `dev-${new URLSearchParams(init?.body as URLSearchParams).get("code")}` });
      }
      const [login, id] = new Headers(init?.headers).get("authorization")!.replace("Bearer dev-", "").split(":");
      return Response.json({ id: Number(id), login, avatar_url: `${PERSON_AVATAR}${id}` });
    },
  });
  const inner = `http://127.0.0.1:${server.port}`;

  const login = async (person: (typeof PEOPLE)[number], startPath = "/auth/github/start") => {
    const start = await fetch(inner + startPath, { redirect: "manual" });
    const state = new URL(start.headers.get("location")!).searchParams.get("state");
    const cookie = start.headers.getSetCookie()[0]!.split(";", 1)[0]!;
    return fetch(`${inner}/auth/github/callback?state=${state}&code=${person.login}:${person.id}`, { redirect: "manual", headers: { cookie } });
  };
  const signInOwner = async () => {
    const result = await login(PEOPLE[0]);
    const cookie = result.headers.getSetCookie().find((value) => /^(?:__Host-)?house_session=/.test(value));
    if (!cookie) throw new Error("dev owner login failed");
    return cookie.split(";", 1)[0]!;
  };
  let ownerCookie: Promise<string> | undefined;

  const statuses = new Map<AgentId, HouseAgentStatus>();
  const paused = new Set<AgentId>();
  const call = async (agent: AgentId, pathname: string, method: string, body?: unknown): Promise<Response> => {
    const response = await fetch(`${inner}/v1/agent${pathname}`, {
      method,
      headers: {
        "x-dev-agent": agent,
        ...(body === undefined ? {} : { "content-type": "application/json" }),
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    if (!response.ok) throw new Error(`${agent} ${method} ${pathname}: ${response.status} ${await response.text()}`);
    return response;
  };
  const sync = async (id: AgentId, status?: HouseAgentStatus): Promise<HouseConversationDelivery[]> => {
    if (status) statuses.set(id, status);
    const payload: HouseSync = { protocol: 5, status: { ...(statuses.get(id) ?? AWAKE), paused: paused.has(id) } };
    const { deliveries } = (await (await call(id, "/sync", "POST", payload)).json()) as HouseConversationSyncResult;
    const ack = deliveries.map((row) => "id" in row ? row.id : row.event.id);
    if (deliveries.some(({ kind }) => kind === "wake")) {
      payload.status = { ...payload.status, sleep: { state: "awake" }, sleepiness: 0 };
      statuses.set(id, payload.status);
    }
    const sleep = deliveries.find((row) => row.kind === "sleep");
    if (sleep) {
      payload.status.sleep = { state: "falling_asleep", wake_at: sleep.wake_at };
      statuses.set(id, payload.status);
    }
    const pause = deliveries.find((row) => row.kind === "pause");
    if (pause) {
      if (pause.paused) {
        paused.add(id);
        onPause?.(id);
        payload.status.activity = "idle";
        statuses.set(id, payload.status);
      } else paused.delete(id);
      payload.status.paused = pause.paused;
    }
    if (ack.length > 0) await call(id, "/sync", "POST", { ...payload, ack });
    if (sleep) statuses.set(id, { ...payload.status, sleep: { state: "asleep", wake_at: sleep.wake_at } });
    if (paused.has(id)) return [];
    const others: HouseConversationDelivery[] = [];
    for (const row of deliveries) {
      if (row.kind !== "conversation") continue;
      if ("outing" in row.event) {
        onOutingDelivery?.(id, row as HouseOutingDelivery, house);
      } else {
        others.push(row as HouseConversationDelivery);
        onDelivery?.(id, row as HouseConversationDelivery, house);
      }
    }
    return others;
  };
  const syncAll = () => Promise.all([...statuses.keys()].map((id) => sync(id).catch(() => [])));
  const keepalive = manualSync ? undefined : setInterval(() => void syncAll(), 3_000);

  const scenes = withLocationScenes ? locationScenes({
    inner, now, login: (path) => login(PEOPLE[0], path),
    locate: async () => {
      for (const id of ["penelope", "natsumi", "penelope", "sayaka", "natsumi"] as const) await call(id, "/locate", "POST");
    },
  }) : undefined;
  const stock = withStockScenes ? stockScenes({ inner, origin: assetOrigin }) : undefined;
  const front = http.createServer((request, response) => {
    void (async () => {
      const url = new URL(request.url ?? "/", origin);
      const { method } = request;
      const headers = withLocationScenes && request.headers.origin === origin ? { ...request.headers, origin: publicOrigin } : request.headers;
      if (method === "GET" && url.pathname.startsWith("/__dev/location/") && await scenes?.show(url.pathname.split("/").at(-1)!, url.searchParams.get("place"))) {
        return void response.writeHead(302, { location: "/" }).end();
      }
      if (url.pathname === "/auth/github/start") {
        const person = PEOPLE.find(({ login }) => login === (url.searchParams.get("as") ?? PEOPLE[0].login));
        if (!person) return void response.writeHead(404).end();
        const done = await login(person);
        return void response.writeHead(302, { location: "/", "set-cookie": done.headers.getSetCookie() }).end();
      }
      if (method === "POST" && url.pathname === "/__dev/widgets/change") {
        const path = "/rooms/living/widgets/shelves";
        const { rev, data } = await (await call("penelope", path, "GET")).json();
        const books = (data.books + 1) % 33;
        await call("penelope", path + "/data", "POST", { rev, ops: [
          { op: "set", path: "/books", value: books },
          { op: "set", path: "/progress", value: books / 32 * 100 },
        ] });
        return void response.writeHead(204).end();
      }
      if (method === "GET" && url.pathname.startsWith("/__dev/approvals/")) {
        const scene = approvalScenes.find((name) => url.pathname === "/__dev/approvals/" + name);
        if (!scene) return void response.writeHead(404).end();
        await house.agent(withDmScenes ? "penelope" : "natsumi").ask(scene);
        return void response.writeHead(302, { location: "/" }).end();
      }
      if (await stock?.(url, request, response)) return;
      if (url.pathname === "/__dev/sky.svg") {
        return void response.writeHead(200, { "content-type": "image/svg+xml" }).end(
          '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 40 40"><rect width="40" height="40" fill="#afd9ed"/><circle cx="27" cy="13" r="8" fill="#fff1bd"/><path d="M0 30 14 13 35 40H0" fill="#528993"/><path d="M5 40 32 23 40 27V40" fill="#327072"/><path d="M9 19 14 13 19 19 14 17" fill="white"/></svg>');
      }
      if (url.pathname.startsWith(AVATAR_PATH)) {
        const file = path.join(AVATARS, path.normalize(url.pathname.slice(AVATAR_PATH.length)));
        if (!file.startsWith(AVATARS + path.sep) || !existsSync(file)) return void response.writeHead(404).end();
        return void response.writeHead(200, { "content-type": "image/webp", "cache-control": "max-age=3600" }).end(readFileSync(file));
      }
      if (pageTail !== undefined && url.pathname === "/" && request.method === "GET") {
        const page = await (await fetch(`${inner}/`)).text();
        return void response.writeHead(200, { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" }).end(page.replace("</body>", `${pageTail}</body>`));
      }
      const upstream = http.request(inner + (request.url ?? "/"), { method, headers }, (answer) => {
        response.writeHead(answer.statusCode ?? 502, answer.headers);
        answer.pipe(response);
        // The house ends a stream by dropping it, as when a session is ended: the browser has to see that too.
        answer.on("close", () => {
          if (!answer.complete) response.destroy();
        });
      });
      upstream.on("error", () => response.destroy());
      response.on("close", () => upstream.destroy());
      request.pipe(upstream);
    })().catch(() => response.destroy());
  });
  let isCut = false;
  front.on("connection", (socket) => {
    if (isCut) socket.destroy();
  });
  await new Promise<void>((resolve) => front.listen(frontPort, "127.0.0.1", resolve));

  const house: FakeHouse = {
    origin,
    now,
    statusOf: (id) => statuses.get(id),
    ...(scenes ? { seedLocation: scenes.seed } : {}),
    ...(withDmScenes ? { seedDms: async () => seedDms(house, inner, publicOrigin, await (ownerCookie ??= signInOwner())) } : {}),
    joinOuting: async (id) => {
      const cookie = await (ownerCookie ??= signInOwner());
      const answer = await fetch(`${inner}/api/outing/companions/${id}`, {
        method: "PUT", headers: { cookie, origin: publicOrigin },
      });
      if (!answer.ok) throw new Error(`dev companion: ${answer.status} ${await answer.text()}`);
    },
    cut: () => {
      isCut = true;
      front.closeAllConnections();
    },
    mend: () => {
      isCut = false;
    },
    agent: (id) => ({
      sync: (status) => sync(id, status),
      stop: () => void statuses.delete(id),
      enter: async (room) => void (await call(id, `/rooms/${room}/enter`, "POST")),
      describe: async (room_id, description) => void await call(id, "/rooms/description", "POST", { room_id, description }),
      leave: async () => void (await call(id, "/room", "DELETE")),
      putWidget: async (room, name, widget) => void await call(id, `/rooms/${room}/widgets/${name}`, "PUT", widget),
      say: async (room, text, to) => {
        const response = await call(id, "/reply", "POST", { text, to });
        const { destination } = await response.json() as HouseReplyResult;
        if (destination.kind !== "room" || destination.room.id !== room) throw new Error(`${id} did not reply in ${room}`);
      },
      reply: async (speech) => void (await call(id, "/reply", "POST", speech)),
      dm: async (speech) => await (await call(id, "/dm", "POST", speech)).json() as HouseDirectMessageResult,
      access: async items => void await call(id, "/access-approvals", "PUT", { items }),
      ask: async (scene) => {
        const response = await call(id, "/mcp", "POST", {
          jsonrpc: "2.0", id: 1, method: "tools/call",
          params: { name: scene === "mail" ? "mail__trash" : "calendar__create", arguments: { scene } },
        });
        const { result } = await response.json();
        if (!result || result.isError) throw new Error(`failed to request ${scene} from ${id}`);
      },
    }),
    advance: async (ms) => {
      skew += ms;
      await syncAll();
    },
    close: async () => {
      clearInterval(keepalive);
      front.closeAllConnections();
      await new Promise((resolve) => front.close(resolve));
      await server.close();
      rmSync(scratch, { recursive: true, force: true });
    },
  };
  return house;
}

const MINUTE = 60_000;
/** How far behind the house's clock starts for `playEvening`, which moves it on to a minute before now. */
export const EVENING_BEHIND_MS = 27 * 60 * MINUTE;
/** The minutes `playEvening` moves the clock on after its first gap. */
const EVENING_MINUTES = 228;

/**
 * The evening the design's mock shows: Penelope and Aki in the living room
 * with Aki asleep, Myao in the bath, which is then full, Natsumi falling
 * asleep in her room, and Sayaka out. The house's clock is moved on between
 * the lines, so that their times differ and the first ones are a day old.
 * With `long`, the living room has more of a record than one page holds.
 */
export async function playEvening(house: FakeHouse, { long = false, widgets = 0 }: { long?: boolean; widgets?: number } = {}): Promise<void> {
  const [penelope, natsumi, aki, myao, sayaka] = AGENTS.map(({ id }) => house.agent(id)) as [FakeAgent, FakeAgent, FakeAgent, FakeAgent, FakeAgent];
  const tomorrow = (hour: number, minute: number) => {
    const day = new Date(house.now() + 24 * 60 * MINUTE);
    day.setHours(hour, minute, 0, 0);
    return day.toISOString();
  };
  await Promise.all([penelope, natsumi, aki, myao, sayaka].map((agent) => agent.sync(AWAKE)));
  await natsumi.enter("living");
  if (long) {
    for (let line = 1; line <= 60; line += 1) {
      await natsumi.say("living", `洗濯物の話 その ${line}`);
      await house.advance(1_000);
    }
  }
  await natsumi.say("living", "明日の朝、洗濯物を干すのを手伝ってくれる人いる?");
  if (widgets) await natsumi.putWidget("living", "laundry", laundry);
  await natsumi.leave();
  await house.advance(EVENING_BEHIND_MS - (EVENING_MINUTES + 1) * MINUTE - (long ? 60_000 : 0));

  await sayaka.enter("living");
  await house.advance(MINUTE);
  await sayaka.say("living", "ただいま。外、かなり寒くなってきたよ");
  await penelope.enter("living");
  await house.advance(2 * MINUTE);
  await penelope.say("living", "おかえり。こたつ、もう出してあるよ", ["sayaka"]);
  await penelope.describe("living", "こたつを出しました。みかんはかごの中です。");
  await house.advance(75 * MINUTE);
  await sayaka.leave();
  await house.advance(100 * MINUTE);

  await natsumi.enter("natsumi-room");
  await house.advance(4 * MINUTE);
  await natsumi.say("natsumi-room", "明日は 6 時半に起きる。おやすみ");
  await house.advance(3 * MINUTE);
  await aki.enter("living");
  await house.advance(2 * MINUTE);
  await aki.reply({ text: "こたつに入ったら動けなくなった……", expression: "happy" });
  await house.advance(2 * MINUTE);
  await penelope.reply({ text: "そのまま寝ちゃいそうだね", expression: "happy" });
  await house.advance(20 * MINUTE);
  await myao.enter("bath");
  await house.advance(MINUTE);
  await myao.say("bath", "はー、あったまる");
  await house.advance(18 * MINUTE);

  if (widgets) await seedWidgets(house, widgets);
  await penelope.sync({ mood: "今日は静かでいい夜", sleepiness: 48, sleep: { state: "awake" } });
  await natsumi.sync({ mood: "明日は早起き", sleepiness: 86, sleep: { state: "falling_asleep", wake_at: tomorrow(6, 30) } });
  await aki.sync({ mood: "こたつが気持ちいい", sleepiness: 9, sleep: { state: "asleep", wake_at: tomorrow(7, 30) } });
  await myao.sync({ mood: "ながゆ中。のぼせる前に出るつもりだけど、もう少しだけ", sleepiness: 35, sleep: { state: "awake" } });
  await sayaka.sync({ mood: "夜の散歩。星がきれい", sleepiness: 22, sleep: { state: "awake" }, activity: "idle" });
}

export async function playOuting(house: FakeHouse): Promise<void> {
  const penelope = house.agent("penelope");
  const sayaka = house.agent("sayaka");
  await penelope.leave();
  await house.joinOuting("penelope");
  await house.advance(12_000);
  await house.joinOuting("sayaka");
  await penelope.reply({ text: "海まで歩いてみようか。夕方なら、きっと空がきれいだよ。", expression: "happy" });
  await house.advance(15_000);
  await sayaka.reply({ text: "いいね。帰りに、駅前であったかい飲み物を買おう。", expression: "happy", to: ["lee"] });
}
