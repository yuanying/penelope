import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { mkdirSync, readFileSync, renameSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import path from "node:path";
import { describe, it } from "node:test";

import { SubAgents } from "../src/agents.ts";
import type { AgentSettings } from "../src/avatar.ts";
import { loadConfig } from "../src/config.ts";
import { Conversation } from "../src/conversation.ts";
import { openDatabase } from "../src/db.ts";
import { Drawer } from "../src/drawer.ts";
import { close, type Handler, listenTcp, sendJson } from "../src/http.ts";
import { GitHubLogin, type GitHubSettings } from "../src/login/github.ts";
import { LoginSessions } from "../src/login/sessions.ts";
import { MemoryView } from "../src/memory-view.ts";
import { Memory } from "../src/memory.ts";
import { ModelSettings } from "../src/model-settings.ts";
import { Queue } from "../src/queue.ts";
import { ActivityRecord } from "../src/record.ts";
import { Schedules } from "../src/schedules.ts";
import { Sleep } from "../src/sleep.ts";
import { Sleepiness } from "../src/sleepiness.ts";
import { Sources } from "../src/sources.ts";
import { uiHandler } from "../src/ui-api.ts";
import { Usage } from "../src/usage.ts";
import type { WardrobePorts } from "../src/wardrobe-api.ts";
import { WardrobeStore } from "../src/wardrobe-store.ts";
import { Wardrobe } from "../src/wardrobe.ts";
import { ask, type Ask, FakeClock, tempDir } from "./support.ts";

const OWNER = 4242;

/** A stand-in for GitHub's token exchange and user API. */
async function fakeGitHub(t: { after: (fn: () => Promise<void>) => void }) {
  const state = { userId: OWNER, down: false, challenges: new Map<string, string>(), exchanged: 0 };
  const server = http.createServer((request, response) => {
    if (state.down) {
      response.writeHead(503).end();
      return;
    }
    const chunks: Buffer[] = [];
    request.on("data", (chunk: Buffer) => chunks.push(chunk));
    request.on("end", () => {
      if (request.url === "/login/oauth/access_token") {
        state.exchanged += 1;
        const form = new URLSearchParams(Buffer.concat(chunks).toString());
        const challenge = state.challenges.get(form.get("code") ?? "");
        const verifier = form.get("code_verifier") ?? "";
        const ok = challenge === createHash("sha256").update(verifier).digest("base64url") && form.get("client_secret") === "secret";
        response.writeHead(200, { "content-type": "application/json" });
        response.end(JSON.stringify(ok ? { access_token: "gho_x" } : { error: "bad_verification_code" }));
        return;
      }
      if (request.url === "/user" && request.headers.authorization === "Bearer gho_x") {
        response.writeHead(200, { "content-type": "application/json" });
        response.end(JSON.stringify({ id: state.userId, login: "someone" }));
        return;
      }
      response.writeHead(401).end();
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => close(server));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  return {
    state,
    endpoints: { authorizeUrl: `${base}/login/oauth/authorize`, tokenUrl: `${base}/login/oauth/access_token`, userUrl: `${base}/user` },
  };
}

async function setup(
  t: { after: (fn: () => void | Promise<void>) => void },
  {
    configured = true,
    publicUrl = "http://penelope.example.com",
    link = undefined as string | undefined,
    agent = { name: "Iris", dir: "/nowhere", icons: {} } as AgentSettings,
    a2a = undefined as Handler | undefined,
    web = undefined as Handler | undefined,
    memoryOwner = undefined as { ownerEmail: string; ownerName?: string; fileLimitBytes?: number } | undefined,
    withWardrobe = false,
  } = {},
) {
  const dir = tempDir(t);
  const clock = new FakeClock("2026-11-14T09:00:00Z");
  const now = clock.now;
  const db = openDatabase(path.join(dir, "backend.sqlite"));
  const schedules = new Schedules(db, { now, timeZone: "UTC" });
  const subAgents = new SubAgents(db, { now });
  const conversation = new Conversation(db);
  const sleepiness = new Sleepiness(db, now, "UTC");
  const queue = new Queue(db, new Sources(path.join(dir, "sources"), "UTC"), {
    now, inline: new Set(["control"]), builtinDelivery: {}, timeZone: "UTC",
    batch: { quietMs: 60_000, maxMs: 60_000 }, redeliverMs: 60_000,
  });
  const sleep = new Sleep(db, queue, sleepiness, {
    now, timeZone: "UTC", limits: { threshold: 90, defaultMs: 3_600_000, maxMs: 3_600_000 }, notes: () => ({}), log: assert.fail,
  });
  const record = new ActivityRecord(db, { now, timeZone: "UTC", sleepReportTimeoutMs: 60 * 60_000 });
  const github = await fakeGitHub(t);
  const sessions = new LoginSessions(db, { now });
  const modelSettings = new ModelSettings(db, now);
  const settings: GitHubSettings | undefined = configured
    ? { clientId: "client", clientSecret: "secret", ownerId: OWNER, callbackUrl: `${publicUrl}/auth/github/callback` }
    : undefined;
  const login = new GitHubLogin({ settings, endpoints: github.endpoints, sessions, now, log: () => {} });
  const memoryDir = path.join(dir, "memory");
  const memory = new Memory(memoryDir, { name: "Backend", email: "backend@example.com" });
  let wardrobePorts: WardrobePorts | undefined;
  if (withWardrobe) {
    const avatar = path.join(memoryDir, "avatar");
    mkdirSync(avatar, { recursive: true });
    writeFileSync(path.join(avatar, "appearance.yaml"), "body: example\n");
    await memory.commit({ agent: "main", turnId: "initial" });
    const assets = path.join(dir, "assets");
    const wardrobe = new Wardrobe(memory, memoryDir, new WardrobeStore(db, assets, now, assert.fail), [], assert.fail);
    await wardrobe.start();
    const drawer = new Drawer(assets, wardrobe, () => null, now);
    t.after(() => drawer.close());
    wardrobePorts = { wardrobe, drawer };
  }
  const { memoryView, conversationUrl } = loadConfig({
    PENELOPE_CONVERSATION_URL: link,
    PENELOPE_MEMORY_OWNER_EMAIL: memoryOwner?.ownerEmail,
    PENELOPE_MEMORY_OWNER_NAME: memoryOwner?.ownerName,
    PENELOPE_PROMPT_FILE_MAX_BYTES: memoryOwner?.fileLimitBytes?.toString(),
  }, assert.fail);
  const server = await listenTcp(
    uiHandler({
      record,
      usage: new Usage(db, now, "UTC"),
      memory,
      memoryView: new MemoryView(memoryDir, db, { now, timeZone: "UTC", backendEmail: "backend@example.com", ...memoryView }),
      login,
      sessions,
      modelSettings,
      schedules,
      sleep,
      readStatus: () => sleepiness.status(),
      listAgents: () => subAgents.list(conversation),
      ownerId: settings?.ownerId,
      publicUrl,
      conversationUrl,
      agent: () => agent,
      now,
      ...(a2a ? { a2a } : {}),
      ...(web ? { web } : {}),
      wardrobePorts,
    }),
    "127.0.0.1",
    0,
  );
  t.after(async () => {
    await close(server);
    db.close();
  });
  const target = { port: (server.address() as AddressInfo).port };
  const cookieOf = (token: string) => `penelope_session=${token}`;
  /** A session as a finished login leaves it. */
  const signIn = () => cookieOf(sessions.create(OWNER).token);
  const call = (pathname: string, cookie: string | undefined, options: Ask = {}) =>
    ask(target, pathname, { ...options, headers: { ...(cookie ? { cookie } : {}), ...options.headers } });
  return { record, schedules, subAgents, conversation, sleepiness, sleep, queue, sessions, modelSettings, github, target, signIn, call, clock, memoryDir, memory };
}

it("usage accepts only a single supported range", async (t) => {
  const { call, signIn } = await setup(t);
  const cookie = signIn();
  assert.equal((await call("/api/usage", cookie)).json().days.length, 30);
  assert.equal((await call("/api/usage?days=7", cookie)).json().days.length, 7);
  for (const query of ["days=07", "days=90&days=90", "tz=UTC", "days=7&other"]) {
    assert.equal((await call(`/api/usage?${query}`, cookie)).status, 400);
  }
});

it("only gives the conversation URL including its fragment to a signed-in owner", async (t) => {
  const url = "https://chat.example.com/#/dm/ivy";
  const { call, signIn } = await setup(t, { link: url });
  assert.equal((await call("/api/conversation", undefined)).status, 401);
  assert.deepEqual((await call("/api/conversation", signIn())).json(), { url });
});

it("withholds an unset, malformed, insecure or credentialed conversation URL", async (t) => {
  for (const link of [undefined, "https://", "http://chat.example.com", "https://owner@chat.example.com/"]) {
    const { call, signIn } = await setup(t, { link });
    assert.deepEqual((await call("/api/conversation", signIn())).json(), { url: null });
  }
});

it("requires the owner's session for status, sub-agents and schedule management", async (t) => {
  const { call } = await setup(t);
  for (const path of ["/api/status", "/api/agents", "/api/schedules"]) {
    assert.equal((await call(path, undefined)).status, 401, path);
  }
  assert.equal((await call("/api/schedules/example", undefined, { method: "DELETE" })).status, 401);
});

it("routes the outfit and trial APIs only for a signed-in owner", async (t) => {
  const { call, signIn } = await setup(t, { withWardrobe: true });
  const cookie = signIn();
  const outfit = { json: { outfit: { prompt: "yellow raincoat" } } };
  assert.equal((await call("/api/wardrobe/outfits", undefined)).status, 401);
  assert.equal((await call("/api/trials", undefined, outfit)).status, 401);
  assert.equal((await call("/api/wardrobe/outfits", cookie)).status, 200);
  const unavailable = await call("/api/trials", cookie, outfit);
  assert.equal(unavailable.status, 503);
  assert.deepEqual(unavailable.json(), { error: "drawer-unavailable" });
});

describe("waking the main agent", () => {
  it("rejects a valid session that belongs to someone other than the owner", async (t) => {
    const { call, sessions, sleep, queue, clock } = await setup(t);
    const { wake_at } = sleep.request(clock.now() + 60_000);
    sleep.completed(queue.take({ after: 0 })[0]!.seq);

    const cookie = `penelope_session=${sessions.create(OWNER + 1).token}`;
    assert.equal((await call("/api/wake", cookie, { json: { wake_at } })).status, 401);
  });

  it("rejects a form post even if the browser sends the owner's cookie", async (t) => {
    const { call, signIn, sleep, queue, clock } = await setup(t);
    sleep.request(clock.now() + 60_000);
    sleep.completed(queue.take({ after: 0 })[0]!.seq);

    assert.equal((await call("/api/wake", signIn(), {
      method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" }, body: "",
    })).status, 415);
  });

  it("names the missing wake time for a JSON array", async (t) => {
    const { call, signIn } = await setup(t);
    const answer = await call("/api/wake", signIn(), { json: [] });
    assert.equal(answer.status, 400);
    assert.deepEqual(answer.json(), { error: "wake_at must be an RFC 3339 time" });
  });

  it("leaves the nightly switch pending when a wake request conflicts with it", async (t) => {
    const { call, signIn, sleep, queue, clock } = await setup(t);
    const { wake_at } = sleep.request(clock.now() + 60_000);
    assert.equal((await call("/api/wake", signIn(), { json: { wake_at } })).status, 409);
    assert.deepEqual(queue.take({ after: 0 }).map(({ source }) => source), ["control"]);
  });

  it("returns a conflict if the agent is already awake", async (t) => {
    const { call, signIn, clock } = await setup(t);
    const wake_at = new Date(clock.now()).toISOString();
    assert.equal((await call("/api/wake", signIn(), { json: { wake_at } })).status, 409);
  });

  it("does not wake the next sleep when the owner acts on an old status", async (t) => {
    const { call, signIn, sleep, queue, clock } = await setup(t);
    sleep.request(clock.now() + 60_000);
    sleep.completed(queue.take({ after: 0 })[0]!.seq);
    const cookie = signIn();
    const { sleep: old } = (await call("/api/status", cookie)).json();

    clock.advance(1);
    sleep.tick();
    const next = sleep.request(clock.now() + 60_000);
    const control = queue.take({ after: 0 }).find(({ source }) => source === "control")!;
    sleep.completed(control.seq);

    assert.equal((await call("/api/wake", cookie, { json: { wake_at: old.wake_at } })).status, 409);
    assert.deepEqual((await call("/api/status", cookie)).json().sleep, { state: "asleep", wake_at: next.wake_at });
  });

  it("keeps the owner wake in the activity record even after a full list of held events", async (t) => {
    const { call, signIn, sleep, queue, record, clock } = await setup(t);
    const { wake_at } = sleep.request(clock.now() + 60_000);
    const [control] = queue.take({ after: 0 });
    sleep.completed(control!.seq);
    const occurred_at = new Date(clock.now()).toISOString();
    for (let i = 0; i < 20; i++) {
      queue.accept({ source: "news", id: String(i), occurred_at, summary: "News", payload: null });
    }
    const cookie = signIn();
    await call("/api/wake", cookie, { json: { wake_at } });
    record.turnEnded("main", { turn_id: "morning", seqs: queue.take({ after: control!.seq }).map(({ seq }) => seq) });

    const { turn } = (await call("/api/record/turns/morning", cookie)).json();
    assert.equal(turn.triggers.find((trigger: { source: string }) => trigger.source === "wake")?.woken_by, "owner");
  });

  it("returns the new awake status with sleepiness reset", async (t) => {
    const { call, signIn, sleep, queue, sleepiness, clock } = await setup(t);
    sleepiness.turnEnded({ tokens: 450, context_window: 500 });
    const { wake_at } = sleep.request(clock.now() + 60_000);
    sleep.completed(queue.take({ after: 0 })[0]!.seq);

    const answer = await call("/api/wake", signIn(), { json: { wake_at } });
    assert.equal(answer.status, 200);
    assert.deepEqual(answer.json(), { sleep: { state: "awake" }, sleepiness: 0, awake_seconds: 0, mood: null, mood_face: null, outfit: null, avatar_revision: null, paused: false });
  });
});

it("reads the main agent's current mood on the personal page", async (t) => {
  const { call, signIn, sleepiness } = await setup(t);
  sleepiness.setMood("ひと休み", "neutral");
  const answer = await call("/api/status", signIn());
  assert.equal(answer.status, 200);
  assert.equal(answer.json().mood, "ひと休み");
});

it("lists the open sub-agents with their recorded turn state", async (t) => {
  const { call, signIn, subAgents, conversation, clock } = await setup(t);
  subAgents.record({ agent: "reviewer", purpose: "記事を読む", closed: false });
  subAgents.record({ agent: "done", purpose: "確認した", closed: true });
  const at = new Date(clock.now()).toISOString();
  conversation.activities("reviewer", [{ kind: "turn_start", at, turn_id: "t-1" }]);
  const answer = await call("/api/agents", signIn());
  assert.equal(answer.status, 200);
  assert.deepEqual(answer.json(), {
    agents: [{ agent: "reviewer", purpose: "記事を読む", state: "thinking", started_at: at, state_since: at }],
  });
});

it("shows the runner's schedules with their next due time", async (t) => {
  const { call, signIn, schedules } = await setup(t);
  const made = schedules.create({ agent: "main", reason: "日次確認", cron: "0 10 * * *" });
  const answer = await call("/api/schedules", signIn());
  assert.equal(answer.status, 200);
  assert.deepEqual(answer.json(), {
    schedules: [{ id: made.id, reason: "日次確認", cron: "0 10 * * *", next_at: "2026-11-14T10:00:00.000Z" }],
  });
});

it("removes a schedule from the same list the runner uses", async (t) => {
  const { call, signIn, schedules } = await setup(t);
  const made = schedules.create({ agent: "main", reason: "日次確認", cron: "0 10 * * *" });
  const answer = await call(`/api/schedules/${made.id}`, signIn(), { method: "DELETE" });
  assert.equal(answer.status, 204);
  assert.deepEqual(schedules.list("main"), []);
});

it("does not expose the retired conversation and notification routes to the owner", async (t) => {
  const { call, signIn } = await setup(t);
  const cookie = signIn();
  for (const [method, pathname] of [
    ["POST", "/api/messages"], ["GET", "/api/history"], ["POST", "/api/history/read"],
    ["GET", "/api/stream"], ["GET", "/api/summary/stream"], ["GET", "/api/assets/example"],
    ["GET", "/api/push"], ["POST", "/api/push/subscriptions"], ["POST", "/api/push/subscriptions/delete"],
    ["GET", "/auth/app/start"], ["POST", "/auth/app/token"], ["GET", "/api/app/devices"],
    ["DELETE", "/api/app/devices/current"], ["PUT", "/api/app/push"],
  ] as const) {
    assert.equal((await call(pathname, cookie, { method })).status, 404, `${method} ${pathname}`);
  }
});

it("requires an owner session even on the committed memory image endpoint", async (t) => {
  const { call } = await setup(t);
  assert.equal((await call("/api/memory/image?path=avatar%2Fsample.png", undefined)).status, 401);
});

it("links the activity turn to its committed memory change", async (t) => {
  const { call, signIn, record, memoryDir } = await setup(t);
  mkdirSync(memoryDir);
  writeFileSync(path.join(memoryDir, "guide.md"), "Guide\n");
  const writer = new Memory(memoryDir, { name: "Example", email: "example@example.com" });
  record.turnEnded("main", { turn_id: "turn-1" });
  await writer.commit({ agent: "main", turnId: "turn-1" });
  const cookie = signIn();
  const turn = await call("/api/record/turns/turn-1", cookie);
  const id = turn.json().memory_change.id;
  const detail = await call(`/api/memory/changes/${id}`, cookie);
  assert.deepEqual(detail.json().change.writer, { kind: "daytime", agent: "main", turn_id: "turn-1" });
});

const memoryOwner = { ownerEmail: "owner@example.com" };

describe("saving memory", () => {
  it("requires an owner session to write", async (t) => {
    const { call } = await setup(t, { memoryOwner });
    assert.equal((await call("/api/memory/save", undefined, { json: {} })).status, 401);
  });

  it("commits only the edited path as the owner even with other changes staged", async (t) => {
    const { call, signIn, memoryDir, memory } = await setup(t, { memoryOwner });
    mkdirSync(memoryDir);
    const file = path.join(memoryDir, "[note].md");
    writeFileSync(file, "original\n");
    await memory.commit({ agent: "main", turnId: "turn-1" });
    const git = (...args: string[]) => execFileSync("git", args, { cwd: memoryDir, encoding: "utf8" });
    writeFileSync(path.join(memoryDir, "draft.md"), "unfinished\n");
    git("add", "draft.md");
    const cookie = signIn();
    const { head } = (await call("/api/memory/file?path=%5Bnote%5D.md", cookie)).json();
    const saved = await call("/api/memory/save", cookie, { json: { path: "[note].md", base_head: head, text: "corrected\n" } });
    assert.equal(saved.status, 200);
    const result = saved.json();
    assert.equal(result.kind, "saved");
    assert.equal(result.head, git("rev-parse", "HEAD").trim());
    const change = (await call(`/api/memory/changes/${result.id}`, cookie)).json().change;
    assert.deepEqual(change.paths, ["[note].md"]);
    assert.deepEqual(change.writer, { kind: "owner" });
    assert.equal(git("log", "-1", "--format=format:%an <%ae>"), "Owner <owner@example.com>");
    assert.equal(git("log", "-1", "--format=format:%B"), "Owner: save memory file\n");
    assert.equal(git("show", "HEAD:[note].md"), "corrected\n");
    assert.equal(git("diff", "--cached", "--name-only"), "draft.md\n");
    assert.equal(readFileSync(file, "utf8"), "corrected\n");
    assert.equal(statSync(file).mode & 0o777, 0o660);
  });

  it("reports the committed difference when a queued turn removes the path before a restore", async (t) => {
    const { call, signIn, memoryDir, memory } = await setup(t, { memoryOwner });
    mkdirSync(memoryDir);
    const file = path.join(memoryDir, "note.md");
    writeFileSync(file, "original\n");
    await memory.commit({ agent: "main", turnId: "turn-1" });
    const cookie = signIn();
    const { head } = (await call("/api/memory/file?path=note.md", cookie)).json();
    renameSync(file, path.join(memoryDir, "moved.md"));
    const turn = memory.commit({ agent: "main", turnId: "turn-2" });
    const refused = await call("/api/memory/save", cookie, { json: { path: "note.md", base_head: head, text: "previous version\n" } });
    await turn;
    assert.equal(refused.status, 409);
    const result = refused.json();
    assert.equal(result.kind, "head_conflict");
    assert.equal(result.exists, false);
    assert.equal(result.last_change.writer.kind, "daytime");
    assert.deepEqual(result.diff.hunks[0].lines, [{ kind: "removed", old_line: 1, text: "original" }]);
  });

  it("does not overwrite a work-tree draft even when the requested text matches HEAD", async (t) => {
    const { call, signIn, memoryDir, memory } = await setup(t, { memoryOwner });
    mkdirSync(memoryDir);
    const file = path.join(memoryDir, "note.md");
    writeFileSync(file, "original\n");
    await memory.commit({ agent: "main", turnId: "turn-1" });
    const cookie = signIn();
    const { head } = (await call("/api/memory/file?path=note.md", cookie)).json();
    writeFileSync(file, "draft\n");
    const refused = await call("/api/memory/save", cookie, { json: { path: "note.md", base_head: head, text: "original\n" } });
    assert.equal(refused.status, 409);
    assert.deepEqual(refused.json(), { kind: "worktree_conflict", head });
    assert.equal(readFileSync(file, "utf8"), "draft\n");
  });

  it("does not follow a work-tree directory replaced with a symlink", async (t) => {
    const { call, signIn, memoryDir, memory } = await setup(t, { memoryOwner });
    const dir = path.join(memoryDir, "topics");
    mkdirSync(dir, { recursive: true });
    writeFileSync(path.join(dir, "note.md"), "original\n");
    await memory.commit({ agent: "main", turnId: "turn-1" });
    const cookie = signIn();
    const { head } = (await call("/api/memory/file?path=topics%2Fnote.md", cookie)).json();
    const outside = tempDir(t);
    const outsideFile = path.join(outside, "note.md");
    writeFileSync(outsideFile, "original\n");
    renameSync(dir, path.join(memoryDir, "moved"));
    symlinkSync(outside, dir);
    const refused = await call("/api/memory/save", cookie, { json: { path: "topics/note.md", base_head: head, text: "corrected\n" } });
    assert.deepEqual(refused.json(), { kind: "worktree_conflict", head });
    assert.equal(readFileSync(outsideFile, "utf8"), "original\n");
  });

  it("refuses an always-read file over the configured UTF-8 byte limit", async (t) => {
    const { call, signIn, memoryDir, memory } = await setup(t, { memoryOwner: { ...memoryOwner, fileLimitBytes: 4 } });
    mkdirSync(memoryDir);
    writeFileSync(path.join(memoryDir, "always.md"), "yes\n");
    await memory.commit({ agent: "main", turnId: "turn-1" });
    const cookie = signIn();
    const { head, edit } = (await call("/api/memory/file?path=always.md", cookie)).json();
    assert.deepEqual(edit, { max_bytes: 4 });
    const refused = await call("/api/memory/save", cookie, { json: { path: "always.md", base_head: head, text: "日本" } });
    assert.equal(refused.status, 422);
    assert.deepEqual(refused.json(), { kind: "prompt_file_limit", max_bytes: 4 });
  });

  it("restores an older body when HEAD advanced only on another path", async (t) => {
    const { call, signIn, memoryDir, memory } = await setup(t, { memoryOwner });
    mkdirSync(memoryDir);
    const file = path.join(memoryDir, "note.md");
    writeFileSync(file, "older\n");
    await memory.commit({ agent: "main", turnId: "turn-1" });
    const cookie = signIn();
    const old = (await call("/api/memory/file?path=note.md", cookie)).json();
    writeFileSync(file, "current\n");
    await memory.commit({ agent: "main", turnId: "turn-2" });
    const { head } = (await call("/api/memory/file?path=note.md", cookie)).json();
    writeFileSync(path.join(memoryDir, "other.md"), "other\n");
    await memory.commit({ agent: "main", turnId: "turn-3" });
    const saved = await call("/api/memory/save", cookie, { json: { path: "note.md", base_head: head, text: old.text } });
    assert.equal(saved.status, 200);
    assert.equal((await call("/api/memory/file?path=note.md", cookie)).json().text, "older\n");
  });

  it("does not add a commit for unchanged text", async (t) => {
    const { call, signIn, memoryDir, memory } = await setup(t, { memoryOwner });
    mkdirSync(memoryDir);
    writeFileSync(path.join(memoryDir, "note.md"), "original\n");
    await memory.commit({ agent: "main", turnId: "turn-1" });
    const cookie = signIn();
    const { head, text } = (await call("/api/memory/file?path=note.md", cookie)).json();
    const saved = await call("/api/memory/save", cookie, { json: { path: "note.md", base_head: head, text } });
    assert.equal(saved.status, 200);
    assert.deepEqual(saved.json(), { kind: "unchanged", head });
    assert.equal((await call("/api/memory", cookie)).json().head, head);
  });

  it("does not create a path absent from the base and HEAD", async (t) => {
    const { call, signIn, memoryDir, memory } = await setup(t, { memoryOwner });
    mkdirSync(memoryDir);
    writeFileSync(path.join(memoryDir, "note.md"), "original\n");
    await memory.commit({ agent: "main", turnId: "turn-1" });
    const cookie = signIn();
    const { head } = (await call("/api/memory/file?path=note.md", cookie)).json();
    const refused = await call("/api/memory/save", cookie, { json: { path: "missing.md", base_head: head, text: "new\n" } });
    assert.equal(refused.status, 422);
    assert.deepEqual(refused.json(), { kind: "file_not_editable" });
  });

  it("disables editing when the deployment has no owner email", async (t) => {
    const { call, signIn } = await setup(t);
    const cookie = signIn();
    assert.equal((await call("/api/memory", cookie)).json().can_edit, false);
    const refused = await call("/api/memory/save", cookie, { json: { path: "note.md", base_head: "0".repeat(40), text: "new\n" } });
    assert.equal(refused.status, 403);
    assert.deepEqual(refused.json(), { kind: "editing_disabled" });
  });
});

const modelChoice = { model: "example/org/chat", thinking: "low" } as const;

it("keeps the owner's selection of a model the runner offers, including a slash in the model ID", async (t) => {
  const { call, signIn, modelSettings } = await setup(t);
  const cookie = signIn();
  modelSettings.report({ models: [{ provider: "example", id: "org/chat", name: "Chat", context_window: 32000, thinking_levels: ["off", "low"] }], default: null, night_default: null });
  assert.equal((await call("/api/settings", cookie, { method: "PUT", json: modelChoice })).status, 200);
  assert.deepEqual((await call("/api/settings", cookie)).json().selection, modelChoice);
});

it("refuses a model that the runner has not offered", async (t) => {
  const { call, signIn } = await setup(t);
  assert.equal((await call("/api/settings", signIn(), { method: "PUT", json: modelChoice })).status, 400);
});

it("refuses a thinking level that the selected model does not support", async (t) => {
  const { call, signIn, modelSettings } = await setup(t);
  modelSettings.report({ models: [{ provider: "example", id: "org/chat", name: "Chat", context_window: 32000, thinking_levels: ["off"] }], default: null, night_default: null });
  assert.equal((await call("/api/settings", signIn(), { method: "PUT", json: modelChoice })).status, 400);
});

it("does not accept model settings from a bearer token without the owner's session", async (t) => {
  const { call } = await setup(t);
  assert.equal((await call("/api/settings", undefined, { method: "PUT", json: modelChoice, headers: { authorization: "Bearer example" } })).status, 401);
});

it("keeps the owner's night selection apart from the daytime one", async (t) => {
  const { call, signIn, modelSettings } = await setup(t);
  const cookie = signIn();
  modelSettings.report({ models: [{ provider: "example", id: "org/chat", name: "Chat", context_window: 32000, thinking_levels: ["off", "low"] }], default: null, night_default: null });
  const saved = await call("/api/settings/night", cookie, { method: "PUT", json: modelChoice });
  assert.equal(saved.status, 200);
  assert.deepEqual(saved.json().night_selection, modelChoice);
  const read = (await call("/api/settings", cookie)).json();
  assert.deepEqual([read.selection, read.night_selection], [null, modelChoice]);
});

it("lets the owner clear only the sub-agent selection even after the catalog expires", async (t) => {
  const { call, signIn, modelSettings, clock } = await setup(t);
  const cookie = signIn();
  modelSettings.report({ models: [{ provider: "example", id: "org/chat", name: "Chat", context_window: 32000, thinking_levels: ["off", "low"] }], default: null, night_default: null });
  const night = { ...modelChoice, thinking: "off" };
  modelSettings.save(modelChoice);
  modelSettings.saveNight(night);
  const saved = await call("/api/settings/sub-agent", cookie, { method: "PUT", json: modelChoice });
  assert.equal(saved.status, 200);
  assert.deepEqual(saved.json().sub_agent_selection, modelChoice);
  clock.advance(3);
  const cleared = await call("/api/settings/sub-agent", cookie, { method: "PUT", json: null });
  assert.equal(cleared.status, 200);
  assert.equal(cleared.json().sub_agent_selection, null);
  const read = (await call("/api/settings", cookie)).json();
  assert.deepEqual([read.selection, read.night_selection, read.sub_agent_selection], [modelChoice, night, null]);
});

it("does not treat an empty body or partial selection as a request to clear the sub-agent model", async (t) => {
  const { call, signIn } = await setup(t);
  const cookie = signIn();
  assert.equal((await call("/api/settings/sub-agent", cookie, { method: "PUT" })).status, 400);
  assert.equal((await call("/api/settings/sub-agent", cookie, { method: "PUT", json: { model: modelChoice.model } })).status, 400);
});

it("refuses a night model that the runner has not offered", async (t) => {
  const { call, signIn } = await setup(t);
  assert.equal((await call("/api/settings/night", signIn(), { method: "PUT", json: modelChoice })).status, 400);
});

it("does not accept a night model setting from a bearer token without the owner's session", async (t) => {
  const { call } = await setup(t);
  assert.equal((await call("/api/settings/night", undefined, { method: "PUT", json: modelChoice, headers: { authorization: "Bearer example" } })).status, 401);
});

/** A Set-Cookie line as its value and its attributes, in whatever order they came. */
function parseCookie(line: string | undefined): { name: string; value: string; attributes: Map<string, string> } {
  assert.ok(line, "a Set-Cookie line");
  const [pair, ...rest] = line.split(";").map((part) => part.trim());
  const [name, value] = pair!.split("=") as [string, string];
  const attributes = new Map(
    rest.map((part) => {
      const [key, ...v] = part.split("=");
      return [key!.toLowerCase(), v.join("=")] as [string, string];
    }),
  );
  return { name, value, attributes };
}

/** Follows a login through GitHub as a browser would, and answers the callback's response. */
async function logIn(env: Awaited<ReturnType<typeof setup>>, { tamperState = false } = {}) {
  const start = await env.call("/auth/github/start", undefined);
  assert.equal(start.status, 302);
  const authorize = new URL(String(start.headers.location));
  const code = `code-${Math.random()}`;
  env.github.state.challenges.set(code, authorize.searchParams.get("code_challenge") ?? "");
  const state = tamperState ? "forged" : authorize.searchParams.get("state");
  return env.call(`/auth/github/callback?code=${code}&state=${state}`, undefined);
}

describe("the login", () => {
  it("sends the browser to GitHub with a state and a PKCE challenge", async (t) => {
    const env = await setup(t);
    const start = await env.call("/auth/github/start", undefined);
    assert.equal(start.status, 302);
    const location = new URL(String(start.headers.location));
    assert.equal(`${location.origin}${location.pathname}`, env.github.endpoints.authorizeUrl);
    assert.equal(location.searchParams.get("client_id"), "client");
    assert.equal(location.searchParams.get("redirect_uri"), "http://penelope.example.com/auth/github/callback");
    assert.equal(location.searchParams.get("code_challenge_method"), "S256");
    // An S256 challenge is the 43 base64url characters of a SHA-256 (RFC 7636).
    assert.match(location.searchParams.get("code_challenge") ?? "", /^[A-Za-z0-9_-]{43}$/);
    assert.ok((location.searchParams.get("state") ?? "").length > 0);
  });

  it("lets the owner in with a session cookie and goes back to the top", async (t) => {
    const env = await setup(t);
    const callback = await logIn(env);
    assert.equal(callback.status, 302);
    assert.equal(callback.headers.location, "/");
    const [cookie] = callback.headers["set-cookie"] ?? [];
    // The cookie of docs/backend.md: one, HttpOnly, SameSite=Strict, for the whole site, for 30 days.
    const { name, value, attributes } = parseCookie(cookie);
    assert.equal(name, "penelope_session");
    assert.ok(value.length > 0);
    assert.equal(attributes.get("path"), "/");
    assert.ok(attributes.has("httponly"));
    assert.equal(attributes.get("samesite")?.toLowerCase(), "strict");
    assert.equal(attributes.get("max-age"), String(30 * 24 * 60 * 60));
    assert.ok(!attributes.has("secure"), "not Secure over http");
    const session = `${name}=${value}`;
    assert.equal((await env.call("/api/record/unseen", session)).status, 200);
  });

  it("marks the cookie Secure when the backend is served over https", async (t) => {
    const env = await setup(t, { publicUrl: "https://penelope.example.com" });
    const [cookie] = (await logIn(env)).headers["set-cookie"] ?? [];
    assert.ok(parseCookie(cookie).attributes.has("secure"));
  });

  it("does not let in a GitHub account that is not the owner's", async (t) => {
    const env = await setup(t);
    env.github.state.userId = 7;
    const callback = await logIn(env);
    assert.equal(callback.status, 403);
    assert.equal(callback.json().error, "account-not-allowed");
    assert.equal(callback.headers["set-cookie"], undefined);
  });

  it("refuses a callback whose state it did not give, without asking GitHub", async (t) => {
    const env = await setup(t);
    const callback = await logIn(env, { tamperState: true });
    assert.equal(callback.status, 400);
    assert.equal(callback.json().error, "invalid-state");
    assert.equal(env.github.state.exchanged, 0);
  });

  it("takes each state once", async (t) => {
    const env = await setup(t);
    const start = await env.call("/auth/github/start", undefined);
    const authorize = new URL(String(start.headers.location));
    env.github.state.challenges.set("c", authorize.searchParams.get("code_challenge") ?? "");
    const url = `/auth/github/callback?code=c&state=${authorize.searchParams.get("state")}`;
    assert.equal((await env.call(url, undefined)).status, 302);
    assert.equal((await env.call(url, undefined)).status, 400);
  });

  it("refuses a login that took longer than its 10 minutes", async (t) => {
    const env = await setup(t);
    const start = await env.call("/auth/github/start", undefined);
    const authorize = new URL(String(start.headers.location));
    env.github.state.challenges.set("c", authorize.searchParams.get("code_challenge") ?? "");
    env.clock.advance(10);
    const callback = await env.call(`/auth/github/callback?code=c&state=${authorize.searchParams.get("state")}`, undefined);
    assert.equal(callback.status, 400);
    assert.equal(callback.json().error, "login-expired");
  });

  it("answers 403 when the owner declined at GitHub", async (t) => {
    const env = await setup(t);
    const start = await env.call("/auth/github/start", undefined);
    const state = new URL(String(start.headers.location)).searchParams.get("state");
    const callback = await env.call(`/auth/github/callback?error=access_denied&state=${state}`, undefined);
    assert.equal(callback.status, 403);
    assert.equal(callback.json().error, "github-denied");
  });

  it("answers 502 when GitHub does not take the code", async (t) => {
    // Guards against: a login that goes on, or is taken as GitHub being down, when the exchange is refused.
    const env = await setup(t);
    const start = await env.call("/auth/github/start", undefined);
    const state = new URL(String(start.headers.location)).searchParams.get("state");
    // GitHub never gave this code: its exchange is refused.
    const callback = await env.call(`/auth/github/callback?code=unknown&state=${state}`, undefined);
    assert.equal(callback.status, 502);
    assert.equal(callback.json().error, "github-exchange-failed");
    assert.equal(callback.headers["set-cookie"], undefined);
  });

  it("answers 429 while too many logins are under way, until they expire", async (t) => {
    // Guards against: logins started without end filling the backend's memory (docs/backend.md: they live 10 minutes).
    const env = await setup(t);
    let refused: Awaited<ReturnType<typeof env.call>> | undefined;
    for (let i = 0; i < 1000 && !refused; i++) {
      const start = await env.call("/auth/github/start", undefined);
      if (start.status !== 302) refused = start;
    }
    assert.ok(refused, "some number of logins under way is too many");
    assert.equal(refused.status, 429);
    assert.equal(refused.json().error, "too-many-logins");
    env.clock.advance(10);
    assert.equal((await env.call("/auth/github/start", undefined)).status, 302, "the expired ones make room");
  });

  it("answers 502 when GitHub cannot be reached", async (t) => {
    const env = await setup(t);
    env.github.state.down = true;
    const callback = await logIn(env);
    assert.equal(callback.status, 502);
    assert.equal(callback.json().error, "github-unavailable");
  });

  it("lets no one in when it is not configured", async (t) => {
    const env = await setup(t, { configured: false });
    const start = await env.call("/auth/github/start", undefined);
    assert.equal(start.status, 503);
    assert.equal(start.json().error, "login-not-configured");
    const forged = env.sessions.create(OWNER).token;
    assert.equal((await env.call("/api/record/unseen", `penelope_session=${forged}`)).status, 401);
  });

  it("logs out: the cookie is cleared and the session no longer works", async (t) => {
    const env = await setup(t);
    const session = env.signIn();
    const out = await env.call("/auth/logout", session, { method: "POST" });
    assert.equal(out.status, 204);
    const cleared = parseCookie(out.headers["set-cookie"]?.[0]);
    assert.equal(cleared.name, "penelope_session");
    assert.equal(cleared.value, "");
    assert.equal(cleared.attributes.get("max-age"), "0");
    assert.equal((await env.call("/api/record/unseen", session)).status, 401);
  });
});

describe("the UI's API", () => {
  it("answers 401 to a request without a session", async (t) => {
    const env = await setup(t);
    for (const [pathname, options] of [
      ["/api/record", {}],
      ["/api/record/live", {}],
      ["/api/record/stream", { headers: { accept: "text/event-stream" } }],
      ["/api/record/seen", { method: "POST" }],
    ] as const) {
      const answer = await env.call(pathname, undefined, options);
      assert.equal(answer.status, 401, pathname);
      assert.equal(typeof answer.json().error, "string");
    }
    assert.equal((await env.call("/api/record/unseen", "penelope_session=not-a-token")).status, 401);
  });

  describe("the agent", () => {
    it("is named from the settings, without a session", async (t) => {
      const env = await setup(t, { agent: { name: "Iris", dir: "/nowhere", icons: {} } });
      const answer = await env.call("/api/agent", undefined);
      assert.equal(answer.status, 200);
      assert.deepEqual(answer.json(), { name: "Iris" });
      assert.equal((await env.call("/api/agent/icons/neutral", undefined)).status, 404);
    });

    // The avatar changes its face with the expression of her replies (ADR-0016).
    it("serves each face of the avatar the settings chose, without a session", async (t) => {
      const dir = tempDir(t);
      const faces = { neutral: Buffer.from("RIFF-neutral"), happy: Buffer.from("RIFF-happy") };
      for (const [name, body] of Object.entries(faces)) writeFileSync(path.join(dir, `${name}.webp`), body);
      const env = await setup(t, { agent: { name: "Iris", dir, icons: { neutral: "neutral.webp", happy: "happy.webp" } } });
      const agent = (await env.call("/api/agent", undefined)).json();
      assert.deepEqual(Object.keys(agent.icons).sort(), ["happy", "neutral"]);
      const happy = await env.call(agent.icons.happy, undefined);
      assert.equal(happy.status, 200);
      assert.equal(happy.headers["content-type"], "image/webp");
      assert.equal(happy.text, "RIFF-happy");
      assert.equal((await env.call("/api/agent/icons/angry", undefined)).status, 404);
    });

    // Slack takes the face as an icon_url, and an image's URL there ends in
    // its extension (docs/ui-api.md, "エージェント").
    it("gives each face's way with the extension of its image, and still serves it without one", async (t) => {
      const dir = tempDir(t);
      writeFileSync(path.join(dir, "happy.PNG"), "PNG-happy");
      writeFileSync(path.join(dir, "odd.name.webp"), "RIFF-odd");
      const env = await setup(t, { agent: { name: "Iris", dir, icons: { happy: "happy.PNG", "odd.name": "odd.name.webp" } } });
      const agent = (await env.call("/api/agent", undefined)).json();
      assert.deepEqual(agent.icons, { happy: "/api/agent/icons/happy.png", "odd.name": "/api/agent/icons/odd.name.webp" });
      for (const way of ["/api/agent/icons/happy.png", "/api/agent/icons/happy"]) {
        const answer = await env.call(way, undefined);
        assert.equal(answer.status, 200, way);
        assert.equal(answer.headers["content-type"], "image/png");
        assert.equal(answer.text, "PNG-happy");
      }
      assert.equal((await env.call("/api/agent/icons/odd.name.webp", undefined)).text, "RIFF-odd");
      assert.equal((await env.call("/api/agent/icons/odd.name", undefined)).text, "RIFF-odd");
      assert.equal((await env.call("/api/agent/icons/happy.webp", undefined)).status, 404);
    });

    // Slack may not take a WebP as an icon, so a face's PNG has a way of its
    // own, while the Web UI keeps the WebP (docs/ui-api.md, "エージェント").
    it("serves the PNG of a face beside its image, at the way ending in .png", async (t) => {
      const dir = tempDir(t);
      writeFileSync(path.join(dir, "happy.webp"), "RIFF-happy");
      writeFileSync(path.join(dir, "happy.png"), "PNG-happy");
      writeFileSync(path.join(dir, "neutral.webp"), "RIFF-neutral");
      const env = await setup(t, {
        agent: { name: "Iris", dir, icons: { happy: "happy.webp", neutral: "neutral.webp" }, pngIcons: { happy: "happy.png" } },
      });
      const agent = (await env.call("/api/agent", undefined)).json();
      assert.deepEqual(agent.icons, { happy: "/api/agent/icons/happy.webp", neutral: "/api/agent/icons/neutral.webp" });
      assert.deepEqual(agent.png_icons, { happy: "/api/agent/icons/happy.png" });
      const png = await env.call(agent.png_icons.happy, undefined);
      assert.equal(png.status, 200);
      assert.equal(png.headers["content-type"], "image/png");
      assert.equal(png.text, "PNG-happy");
      for (const way of ["/api/agent/icons/happy.webp", "/api/agent/icons/happy"]) {
        const answer = await env.call(way, undefined);
        assert.equal(answer.headers["content-type"], "image/webp", way);
        assert.equal(answer.text, "RIFF-happy", way);
      }
      assert.equal((await env.call("/api/agent/icons/neutral.png", undefined)).status, 404);
    });

    it("gives nothing else away without a session", async (t) => {
      const env = await setup(t);
      assert.equal((await env.call("/api/agent/other", undefined)).status, 401);
      assert.equal((await env.call("/api/agent/icons/../../history", undefined)).status, 401);
    });
  });

  describe("the activity record", () => {
    it("streams a newly recorded block to the owner", async (t) => {
      const env = await setup(t);
      const response = await fetch(`http://127.0.0.1:${env.target.port}/api/record/stream?after=0`, {
        headers: { cookie: env.signIn(), accept: "text/event-stream" }, signal: AbortSignal.timeout(2000),
      });
      assert.equal(response.status, 200);
      assert.match(response.headers.get("content-type") ?? "", /^text\/event-stream/);
      const activity = { kind: "tool_result", turn_id: "t-1", at: "2026-11-14T01:00:00.000Z", call_id: "c-1", output: "line 1\nline 2", is_error: false } as const;
      env.conversation.activities("main", [activity]);
      env.record.activities("main", [activity]);
      const reader = response.body!.pipeThrough(new TextDecoderStream()).getReader();
      t.after(() => reader.cancel().catch(() => {}));
      let text = "";
      while (!/data: [^\n]+\n\n/.test(text)) {
        const next = await reader.read();
        assert.equal(next.done, false);
        text += next.value;
      }
      const data = /^data: (.+)$/m.exec(text)?.[1];
      assert.ok(data);
      assert.deepEqual(JSON.parse(data), { id: 1, agent: "main", activity });
      assert.match(text, /^id: 1$/m);
      await reader.cancel();
    });

    it("stops an open stream before delivering new activity after logout", async (t) => {
      const env = await setup(t);
      const cookie = env.signIn();
      const response = await fetch(`http://127.0.0.1:${env.target.port}/api/record/stream?after=0`, {
        headers: { cookie, accept: "text/event-stream" }, signal: AbortSignal.timeout(2000),
      });
      assert.equal(response.status, 200);
      assert.equal((await env.call("/auth/logout", cookie, { method: "POST" })).status, 204);
      const activity = { kind: "thinking", turn_id: "t-1", at: "2026-11-14T01:00:00.000Z", text: "private" } as const;
      env.conversation.activities("main", [activity]);
      env.record.activities("main", [activity]);
      assert.equal(await response.text(), "");
    });

    it("resumes from the last delivered block instead of replaying the start", async (t) => {
      const env = await setup(t);
      const at = "2026-11-14T01:00:00.000Z";
      const start = { kind: "turn_start", turn_id: "t-1", at } as const;
      const thought = { kind: "thinking", turn_id: "t-1", at, text: "during the gap" } as const;
      env.conversation.activities("main", [start]);
      env.record.activities("main", [start]);
      const cookie = env.signIn();
      const snapshot = await env.call("/api/record/live", cookie);
      assert.deepEqual(snapshot.json(), { cursor: 1, activities: [{ id: 1, agent: "main", activity: start }] });
      env.conversation.activities("main", [thought]);
      env.record.activities("main", [thought]);
      const response = await fetch(`http://127.0.0.1:${env.target.port}/api/record/stream?after=0`, {
        headers: { cookie, accept: "text/event-stream", "last-event-id": "1" }, signal: AbortSignal.timeout(2000),
      });
      assert.equal(response.status, 200);
      const reader = response.body!.pipeThrough(new TextDecoderStream()).getReader();
      t.after(() => reader.cancel().catch(() => {}));
      let text = "";
      while (!/data: [^\n]+\n\n/.test(text)) {
        const next = await reader.read();
        assert.equal(next.done, false);
        text += next.value;
      }
      assert.match(text, /^id: 2$/m);
      assert.doesNotMatch(text, /^id: 1$/m);
      await reader.cancel();
    });
    it("gives a day of it, narrowed as asked", async (t) => {
      const env = await setup(t);
      env.record.activities("main", [{ kind: "turn_start", at: "2026-11-14T01:00:00.000Z", turn_id: "t-1" }]);
      const answer = await env.call("/api/record?day=2026-11-14&tz=Asia%2FTokyo&kind=turn&failed=0", env.signIn());
      assert.equal(answer.status, 200);
      assert.deepEqual(answer.json().rows.map((row: { id: string }) => row.id), ["t-1"]);
    });

    it("refuses a day, a time zone or a kind it does not know", async (t) => {
      const env = await setup(t);
      for (const query of ["day=yesterday", "tz=Mars%2FOlympus", "kind=turns", "failed=yes"]) {
        assert.equal((await env.call(`/api/record?${query}`, env.signIn())).status, 400, query);
      }
    });

    it("answers 404 for a turn, a night or a sub-agent it does not have", async (t) => {
      const env = await setup(t);
      for (const pathname of ["/api/record/turns/t-0", "/api/record/turns/t-0/results/c-0", "/api/record/nights/1", "/api/record/sub-agents/helper"]) {
        assert.equal((await env.call(pathname, env.signIn())).status, 404, pathname);
      }
    });

    it("keeps when the owner opened it, which leaves no failure unseen", async (t) => {
      const env = await setup(t);
      env.clock.advance(1);
      env.record.activities("main", [{ kind: "turn_start", at: "2026-11-14T01:00:00.000Z", turn_id: "t-1" }]);
      env.record.turnEnded("main", { turn_id: "t-1", result: "failed" });
      assert.deepEqual((await env.call("/api/record/unseen", env.signIn())).json(), { unseen: 1 });
      assert.equal((await env.call("/api/record/seen", env.signIn(), { method: "POST" })).json().unseen, 1);
      assert.deepEqual((await env.call("/api/record/unseen", env.signIn())).json(), { unseen: 0 });
    });
  });

  it("answers the health check without a session", async (t) => {
    const env = await setup(t);
    assert.equal((await env.call("/healthz", undefined)).status, 200);
  });

  // What is not under /api/ is the Web UI's (web.test.ts); an API path it does not have is 404, not a page.
  it("answers 404 to an API path it does not have", async (t) => {
    const env = await setup(t);
    assert.equal((await env.call("/api/nothing", env.signIn())).status, 404);
  });

  describe("the A2A way in", () => {
    const web: Handler = async (_request, response) => sendJson(response, 200, { page: true });

    it("is handed the A2A paths, including root discovery, without a login", async (t) => {
      // Guards against: the senders' calls going to the Web UI, or asked for the owner's cookie.
      const a2a: Handler = async (request, response) => sendJson(response, 200, { a2a: request.url });
      const { call } = await setup(t, { a2a, web });
      for (const pathname of ["/a2a", "/a2a/", "/a2a/unknown", "/.well-known/agent-card.json"]) {
        const answer = await call(pathname, undefined);
        assert.deepEqual(answer.json(), { a2a: pathname });
      }
      for (const pathname of ["/", "/a2another", "/.well-known/other.json"]) {
        assert.deepEqual((await call(pathname, undefined)).json(), { page: true });
      }
    });

    it("is not found while it is closed, rather than the Web UI's page", async (t) => {
      // Guards against: a sender reading the page as an Agent Card, or taking a closed way in for an open one.
      const { call } = await setup(t, { web });
      const answer = await call("/.well-known/agent-card.json", undefined);
      assert.equal(answer.status, 404);
      assert.equal(typeof answer.json().error, "string");
    });
  });

});
