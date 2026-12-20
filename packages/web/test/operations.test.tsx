import assert from "node:assert/strict";
import { afterEach, it } from "node:test";

import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import type { AgentStatus } from "@penelope/contract";

import { App } from "../src/ui/App.tsx";
import { words } from "../src/ui/words.ts";
import { FakeBackend } from "./fake-backend.ts";

const at = "2026-11-18T10:00:00.000Z";

afterEach(() => {
  cleanup();
  window.history.replaceState(null, "", "/");
});

it("refreshes the main status and the list of open sub-agents without a stream", async () => {
  window.history.replaceState(null, "", "/#/status");
  const backend = new FakeBackend();
  let mood = "ひと休み";
  let agents = [{ agent: "reviewer", purpose: "記事を読む", state: "thinking", started_at: at, state_since: at }];
  render(<App fetch={async (input, init) => {
    if (input === "/api/status") return Response.json({ sleep: { state: "awake" }, sleepiness: 42, awake_seconds: 900, mood } satisfies AgentStatus);
    if (input === "/api/agents") return Response.json({ agents });
    return backend.fetch(input, init);
  }} />);
  assert.ok(await screen.findByText("ひと休み"));
  assert.ok(await screen.findByText("記事を読む"));
  mood = "次の仕事へ";
  agents = [];
  const refresh = screen.getByRole("button", { name: "読み直す" });
  await act(async () => fireEvent.click(refresh));
  assert.ok(await screen.findByText("次の仕事へ"));
  assert.equal(screen.queryByText("記事を読む"), null);
});

it("returns to login when a page request gets 401 after sign-in", async () => {
  window.history.replaceState(null, "", "/#/status");
  const backend = new FakeBackend();
  let expired = false;
  render(<App fetch={async (input, init) => {
    if (input === "/api/status") {
      if (expired) return new Response(null, { status: 401 });
      return Response.json({ sleep: { state: "awake" }, sleepiness: 42, awake_seconds: 900, mood: null } satisfies AgentStatus);
    }
    if (input === "/api/agents") return Response.json({ agents: [] });
    return backend.fetch(input, init);
  }} />);
  assert.ok(await screen.findByText("起きている"));
  expired = true;
  await act(async () => fireEvent.click(screen.getByRole("button", { name: "読み直す" })));
  assert.ok(await screen.findByRole("link", { name: words.login }));
});

it("shows when the owner paused the agent and links to the conversation instead of offering to wake it", async () => {
  window.history.replaceState(null, "", "/#/status");
  const backend = new FakeBackend();
  const url = "https://chat.example.com/#/dm/ivy";
  render(<App fetch={async (input, init) => {
    if (input === "/api/conversation") return Response.json({ url });
    if (input === "/api/status") return Response.json({
      paused: true, paused_at: at, sleep: { state: "asleep", wake_at: "2026-11-20T09:00:00Z" },
      sleepiness: 42, awake_seconds: 900, mood: null,
    } satisfies AgentStatus);
    if (input === "/api/agents") return Response.json({ agents: [] });
    return backend.fetch(input, init);
  }} />);
  const link = await screen.findByRole("link", { name: /会話を開く/ });
  assert.equal(link.getAttribute("href"), url);
  assert.equal(link.getAttribute("target"), "_blank");
  assert.match(link.getAttribute("rel")!, /\bnoreferrer\b/);
  assert.ok(screen.getByText(/停止中/));
  assert.equal(screen.getByRole("region", { name: "本体の状態" }).querySelector("time")?.dateTime, at);
  assert.equal(screen.queryByRole("button", { name: "起こす" }), null);
});

it("wakes the agent only after the owner confirms, then shows the returned awake status", async () => {
  window.history.replaceState(null, "", "/#/status");
  const backend = new FakeBackend();
  const wakeRequests: string[] = [];
  render(<App fetch={async (input, init) => {
    if (input === "/api/status") return Response.json({ sleep: { state: "asleep", wake_at: at }, sleepiness: 42, awake_seconds: 900, mood: null } satisfies AgentStatus);
    if (input === "/api/agents") return Response.json({ agents: [] });
    if (input === "/api/wake" && init?.method === "POST") {
      wakeRequests.push(JSON.parse(String(init.body)).wake_at);
      return Response.json({ sleep: { state: "awake" }, sleepiness: 0, awake_seconds: 0, mood: null } satisfies AgentStatus);
    }
    return backend.fetch(input, init);
  }} />);
  const button = await screen.findByRole("button", { name: "起こす" });
  await act(async () => fireEvent.click(button));
  const dialog = await screen.findByRole("alertdialog", { name: "Irisを起こしますか？" });
  assert.deepEqual(wakeRequests, []);
  await act(async () => fireEvent.click(within(dialog).getByRole("button", { name: "起こす" })));
  assert.ok(await screen.findByText("起きている"));
  assert.deepEqual(wakeRequests, [at]);
});

it("reports that the agent is already awake when it wakes before the owner's request", async () => {
  window.history.replaceState(null, "", "/#/status");
  const backend = new FakeBackend();
  let sleep: AgentStatus["sleep"] = { state: "asleep", wake_at: at };
  render(<App fetch={async (input, init) => {
    if (input === "/api/status") return Response.json({ sleep, sleepiness: 0, awake_seconds: 0, mood: null } satisfies AgentStatus);
    if (input === "/api/agents") return Response.json({ agents: [] });
    if (input === "/api/wake") {
      sleep = { state: "awake" };
      return Response.json({ error: "the agent is not asleep" }, { status: 409 });
    }
    return backend.fetch(input, init);
  }} />);
  const button = await screen.findByRole("button", { name: "起こす" });
  await act(async () => fireEvent.click(button));
  const dialog = await screen.findByRole("alertdialog");
  await act(async () => fireEvent.click(within(dialog).getByRole("button", { name: "起こす" })));
  assert.ok(await screen.findByText("もう起きています。"));
});

it("explains why the owner cannot wake the agent during memory organization", async () => {
  window.history.replaceState(null, "", "/#/status");
  const backend = new FakeBackend();
  render(<App fetch={async (input, init) => {
    if (input === "/api/status") return Response.json({ sleep: { state: "falling_asleep", wake_at: at }, sleepiness: 42, awake_seconds: 900, mood: null } satisfies AgentStatus);
    if (input === "/api/agents") return Response.json({ agents: [] });
    return backend.fetch(input, init);
  }} />);
  const button = await screen.findByRole<HTMLButtonElement>("button", { name: "起こす", description: "記憶を整理しています" });
  assert.equal(button.getAttribute("aria-disabled"), "true");
});

it("cancels a schedule in the personal page only after the owner confirms", async () => {
  const backend = new FakeBackend();
  const schedules = [{ id: "s-1", reason: "日次確認", cron: "0 10 * * *", next_at: at }];
  render(<App fetch={async (input, init) => {
    if (input === "/api/schedules") return Response.json({ schedules });
    if (input === "/api/schedules/s-1" && init?.method === "DELETE") {
      schedules.pop();
      return new Response(null, { status: 204 });
    }
    return backend.fetch(input, init);
  }} />);
  const page = await screen.findByRole("button", { name: "出来事と予約" });
  await act(async () => fireEvent.click(page));
  const cancel = await screen.findByRole("button", { name: "「日次確認」を取り消す" });
  await act(async () => fireEvent.click(cancel));
  const dialog = await screen.findByRole("alertdialog");
  assert.equal(schedules.length, 1);
  const confirm = within(dialog).getByRole("button", { name: "取り消す" });
  await act(async () => fireEvent.click(confirm));
  await waitFor(() => assert.equal(screen.queryByText("日次確認"), null));
  assert.deepEqual(schedules, []);
});
