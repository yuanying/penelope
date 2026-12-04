import assert from "node:assert/strict";
import { afterEach, it } from "node:test";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";

import type { HouseReactionGroup } from "@penelope/contract";

import { App } from "../src/ui/App.tsx";
import { FakeHouse, IVY, LEE, LIVING, speech } from "./fake-house.ts";

const utterance = () => ({ ...speech(LIVING, IVY, "コーヒーはいかが?"), reactions: [], reaction_version: 0 });
const coffee = { emoji: "coffee", count: 1, actors: [IVY], mine: false };
const change = (event: ReturnType<typeof utterance>, version: number, reactions: HouseReactionGroup[]) => ({
  kind: "reaction" as const, id: event.id, seq: event.seq,
  conversation: { kind: "room" as const, room_id: LIVING.id }, reaction_version: version, reactions,
});

afterEach(() => {
  cleanup();
  window.localStorage.clear();
});

it("shows room reactions without editing controls until entry is confirmed", async () => {
  const house = new FakeHouse();
  house.house = house.withLeeIn(undefined);
  house.happen({ ...utterance(), reactions: [coffee] }, { heard: false });
  const requests: string[] = [];
  render(<App open={house.open} fetch={(url, init) => {
    if (!String(url).includes("/reactions/")) return house.fetch(url, init);
    requests.push(String(url));
    return Promise.resolve(new Response(null, { status: 204 }));
  }} />);
  await act(async () => { house.ready(); });
  fireEvent.click(screen.getByRole("button", { name: "Livingを覗く" }));
  const peek = within(screen.getByRole("region", { name: "覗いている部屋" }));
  const chip = await peek.findByRole("button", { name: /coffee、1 人: Ivy/ });
  assert.equal(chip.getAttribute("aria-disabled"), "true");
  assert.equal(chip.getAttribute("aria-label"), "coffee、1 人: Ivy（閲覧のみ）");
  fireEvent.click(chip);
  assert.deepEqual(requests, []);
  assert.equal(peek.queryByRole("toolbar", { name: "リアクションを付ける" }), null);
  assert.equal(peek.queryByRole("button", { name: "リアクションを付ける" }), null);

  const entry = house.hold("enter");
  fireEvent.click(peek.getByRole("button", { name: "ここに入る" }));
  assert.equal((await screen.findByRole("button", { name: "coffee、1 人: Ivy（閲覧のみ）" })).getAttribute("aria-disabled"), "true");
  await act(async () => { entry.give(); });
  assert.equal((await screen.findByRole("button", { name: "coffee、1 人: Ivy" })).getAttribute("aria-disabled"), null);
});

it("sends an encoded PUT and then DELETE when the same emoji is toggled before the first answer", async () => {
  const house = new FakeHouse();
  const event = utterance();
  house.happen(event, { heard: false });
  const requests: string[] = [];
  let finishPut!: (value: Response) => void;
  const put = new Promise<Response>((resolve) => { finishPut = resolve; });
  render(<App open={house.open} fetch={async (url, init) => {
    if (!String(url).includes("/reactions/")) return house.fetch(url, init);
    requests.push(`${init?.method} ${url}`);
    return init?.method === "PUT" ? put : new Response(null, { status: 204 });
  }} />);
  await act(async () => { house.ready(); });
  fireEvent.click(screen.getByRole("button", { name: "+1 を付ける" }));
  const chip = screen.getByRole("button", { name: /\+1、1 人: Lee/ });
  assert.equal(chip.getAttribute("aria-pressed"), "true");
  fireEvent.click(chip);
  assert.equal(requests.length, 1);
  await act(async () => {
    finishPut(new Response(null, { status: 204 }));
  });
  assert.deepEqual(requests, ["PUT", "DELETE"].map((method) => `${method} /api/rooms/living/messages/${event.id}/reactions/%2B1`));
  await act(async () => { house.reaction(change(event, 1, [{ emoji: "+1", count: 1, actors: [LEE], mine: true }])); });
  assert.ok(!screen.queryByRole("button", { name: /\+1、/ }), "the first echo must not restore a removed reaction");
  await act(async () => { house.reaction(change(event, 2, [])); });
  assert.equal(screen.queryByRole("button", { name: /\+1、/ }), null);
});

it("does not keep masking later reactions when a rapid toggle's no-op PUT has no stream echo", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const house = new FakeHouse();
  const event = utterance();
  house.happen(event, { heard: false });
  let finishPut!: (value: Response) => void;
  const put = new Promise<Response>((resolve) => { finishPut = resolve; });
  render(<App open={house.open} fetch={async (url, init) => {
    if (!String(url).includes("/reactions/")) return house.fetch(url, init);
    return init?.method === "PUT" ? put : new Response(null, { status: 204 });
  }} />);
  await act(async () => { house.ready(); });
  fireEvent.click(screen.getByRole("button", { name: "+1 を付ける" }));
  fireEvent.click(screen.getByRole("button", { name: /\+1、1 人: Lee/ }));
  await act(async () => { finishPut(new Response(null, { status: 204 })); });
  await act(async () => { house.reaction(change(event, 2, [])); });
  await act(async () => { t.mock.timers.tick(10_000); });
  await act(async () => { house.reaction(change(event, 3, [{ emoji: "+1", count: 1, actors: [LEE], mine: true }])); });
  assert.ok(screen.getByRole("button", { name: /\+1、1 人: Lee/ }));
});

it("rolls back an optimistic reaction and shows a notice when the house refuses the write", async () => {
  const house = new FakeHouse();
  house.happen(utterance(), { heard: false });
  let respond!: (value: Response) => void;
  const response = new Promise<Response>((resolve) => { respond = resolve; });
  render(<App open={house.open} fetch={(url, init) => String(url).includes("/reactions/") ? response : house.fetch(url, init)} />);
  await act(async () => { house.ready(); });
  fireEvent.click(screen.getByRole("button", { name: "+1 を付ける" }));
  assert.ok(screen.getByRole("button", { name: /\+1、1 人: Lee/ }));
  await act(async () => { respond(Response.json({ error: "unavailable" }, { status: 503 })); });
  assert.equal(screen.queryByRole("button", { name: /\+1、/ }), null);
  assert.ok(screen.getByText("👍 を付けられませんでした。"));
});

it("closes the reaction picker on disconnection and leaves it closed after reconnecting", async () => {
  const house = new FakeHouse();
  house.happen(utterance(), { heard: false });
  render(<App fetch={house.fetch} open={house.open} />);
  await act(async () => { house.ready(); });
  fireEvent.click(screen.getByRole("button", { name: "絵文字を探して付ける" }));
  const label = { name: "リアクションを選ぶ" };
  assert.ok(screen.getByRole("dialog", label));
  await act(async () => { house.drop(); });
  assert.equal(screen.queryByRole("dialog", label), null);
  await act(async () => { house.ready(); });
  assert.ok(screen.getByRole("button", { name: "絵文字を探して付ける" }));
  assert.equal(screen.queryByRole("dialog", label), null);
});

it("uses the newest SSE state even if it reaches the client before the speech", async () => {
  const house = new FakeHouse();
  const event = utterance();
  render(<App fetch={house.fetch} open={house.open} />);
  await act(async () => { house.ready(); });
  await act(async () => {
    house.reaction(change(event, 2, [coffee]));
    house.happen(event);
    house.reaction(change(event, 1, []));
  });
  assert.ok(screen.getByRole("button", { name: "coffee、1 人: Ivy" }));
});

it("keeps showing older reactions until refreshed history replaces them with the restored version", async () => {
  const house = new FakeHouse();
  house.pageSize = 1;
  const event = utterance();
  house.happen({ ...event, reactions: [coffee], reaction_version: 2 }, { heard: false });
  house.happen(speech(LIVING, IVY, "新しい発言"), { heard: false });
  render(<App fetch={house.fetch} open={house.open} />);
  await act(async () => { house.ready(); });
  await act(async () => { fireEvent.click(screen.getByRole("button", { name: "前の会話を読む" })); });
  assert.ok(screen.getByRole("button", { name: "coffee、1 人: Ivy" }));
  const history = house.hold("history");
  await act(async () => { house.drop(); });
  house.records.get(LIVING.id)![0] = event;
  await act(async () => { house.ready(); });
  assert.ok(screen.getByRole("button", { name: "coffee、1 人: Ivy" }));
  await act(async () => { history.give(); });
  assert.ok(screen.getByText(event.text));
  assert.equal(screen.queryByRole("button", { name: "coffee、1 人: Ivy" }), null);
});

it("shows the limit and prevents adding another emoji without preventing removal", async () => {
  const house = new FakeHouse();
  const event = utterance();
  house.happen({ ...event, reactions: ["+1", "heart", "joy", "pray", "eyes", "tada", "sob", "clap", "ok_hand", "raised_hands"].map((emoji) => ({ emoji, count: 1, actors: [LEE], mine: true })), reaction_version: 10 }, { heard: false });
  render(<App fetch={house.fetch} open={house.open} />);
  await act(async () => { house.ready(); });
  fireEvent.click(screen.getByRole("button", { name: "絵文字を探して付ける" }));
  const search = await screen.findByRole("searchbox", { name: "絵文字を名前で探す" });
  fireEvent.change(search, { target: { value: "coffee" } });
  assert.ok(screen.getByText("1 つの発言に付けられるのは 1 人 10 個までです。どれかを外すと付けられます。"));
  assert.equal(screen.getByRole("button", { name: "coffee" }).getAttribute("aria-disabled"), "true");
  assert.notEqual(screen.getByRole("button", { name: /heart、1 人/ }).getAttribute("aria-disabled"), "true");
});
