import assert from "node:assert/strict";
import { afterEach, test } from "node:test";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";

import type { HousePersonWidget } from "@penelope/contract";

import { App } from "../src/ui/App.tsx";
import { BATH, FakeHouse, FERN, IVY, LIVING, speech } from "./fake-house.ts";

const board: HousePersonWidget = {
  id: "a", name: "board", title: "Board", author: IVY, can_remove: true, changed: true,
  created_at: "2026-12-25T10:00:00Z", updated_at: "2026-12-25T10:00:00Z", rev: 3, appearance_rev: 3,
  components: [{ id: "root", component: "Text", text: "Water the plants" }], data: {},
};
const clock = { ...board, id: "b", name: "clock", title: "Clock", can_remove: false };

async function open(items: HousePersonWidget[], room = LIVING) {
  const house = new FakeHouse();
  house.widgets.set(room.id, items);
  render(<App fetch={house.fetch} open={house.open} />);
  await act(async () => { house.ready(); });
  return house;
}

const show = () => fireEvent.click(screen.getByRole("button", { name: /置きもの/ }));
afterEach(() => {
  cleanup();
  window.location.hash = "";
});

const bell: HousePersonWidget = {
  ...board, actions: { ring: { kind: "notify" } },
  components: [
    { id: "root", component: "Button", child: "label", action: { event: { name: "ring" } } },
    { id: "label", component: "Text", text: "Ring" },
  ],
};

const form: HousePersonWidget = {
  ...bell, actions: { ring: { kind: "notify", inputs: ["note", "urgent"] } },
  components: [
    { id: "root", component: "Column", children: ["note", "urgent", "other", "ring"] },
    { id: "note", component: "TextField", label: "Note", required: true },
    { id: "urgent", component: "CheckBox", label: "Urgent" },
    { id: "other", component: "TextField", label: "Other", required: true },
    { ...bell.components[0]!, id: "ring" }, bell.components[1]!,
  ],
};
const note = () => screen.getByRole<HTMLInputElement>("textbox", { name: /Note/ });
const ring = () => screen.getByRole("button", { name: "Ring" });

test("the button sends only its declared fields, including empty optional fields", async () => {
  const house = await open([form]);
  show();
  await screen.findByRole("button", { name: "Ring" });
  fireEvent.change(note(), { target: { value: "Hi" } });
  await act(async () => fireEvent.click(ring()));
  assert.deepEqual(house.presses[0]?.inputs, { note: "Hi", urgent: false });
  assert.equal(note().value, "");
});

test("only the sent fields not edited during the request are cleared", async () => {
  const house = await open([form]);
  const reply = house.hold("widget-action");
  show();
  await screen.findByRole("button", { name: "Ring" });
  fireEvent.change(note(), { target: { value: "A" } });
  fireEvent.click(screen.getByRole("checkbox"));
  const other = screen.getByRole<HTMLInputElement>("textbox", { name: /Other/ });
  fireEvent.change(other, { target: { value: "private" } });
  await act(async () => fireEvent.click(ring()));
  fireEvent.change(note(), { target: { value: "AB" } });
  await act(async () => reply.give());
  assert.equal(note().value, "AB");
  assert.equal(screen.getByRole<HTMLInputElement>("checkbox").checked, false);
  assert.equal(other.value, "private");
});

test("a changed form does not offer an accepted submission for copying", async () => {
  const house = await open([form]);
  const reply = house.hold("widget-action");
  show();
  await screen.findByRole("button", { name: "Ring" });
  fireEvent.change(note(), { target: { value: "Sent once" } });
  await act(async () => fireEvent.click(ring()));
  house.widgets.set(LIVING.id, [{ ...form, rev: 4, appearance_rev: 4, title: "New form" }]);
  await act(async () => house.sources.at(-1)!.emit("widgets", { room_id: LIVING.id }));
  fireEvent.change(note(), { target: { value: "A later edit" } });
  await act(async () => reply.give());
  assert.ok(!screen.queryByText("Sent once"));
  assert.equal(note().value, "A later edit");
});

test("a draft survives closing and a data refresh, but a changed form cannot submit it", async () => {
  const house = await open([form]);
  show();
  await screen.findByRole("button", { name: "Ring" });
  fireEvent.change(note(), { target: { value: "private" } });
  fireEvent.click(screen.getByLabelText("置きものを閉じる"));
  house.widgets.set(LIVING.id, [{ ...form, rev: 4, data: { count: 1 } }]);
  await act(async () => house.sources.at(-1)!.emit("widgets", { room_id: LIVING.id }));
  show();
  await screen.findByRole("button", { name: "Ring" });
  assert.equal(note().value, "private");
  house.widgets.set(LIVING.id, [{ ...form, rev: 5, appearance_rev: 5, title: "Another purpose" }]);
  await act(async () => house.sources.at(-1)!.emit("widgets", { room_id: LIVING.id }));
  assert.equal(note().value, "");
  await act(async () => fireEvent.click(ring()));
  assert.equal(note().getAttribute("aria-invalid"), "true");
  assert.equal(house.presses.length, 0);
  assert.ok(screen.getByText("private"));
  fireEvent.click(screen.getByRole("button", { name: /破棄/ }));
  assert.equal(screen.queryByText("private"), null);
});

test("closing and reopening the drawer keeps one in-flight widget press and its result", async () => {
  const house = await open([bell]);
  const reply = house.hold("widget-action");
  show();
  const original = await screen.findByRole("button", { name: "Ring" });
  await act(async () => fireEvent.click(original));
  fireEvent.click(screen.getByLabelText("置きものを閉じる"));
  show();
  const button = await screen.findByRole("button", { name: "Ring" });
  assert.ok(button.hasAttribute("disabled"));
  fireEvent.click(button);
  await act(async () => reply.give());
  assert.ok(screen.getByText(/連絡を受け付けました/));
  assert.deepEqual(house.writes, ["POST /api/rooms/living/widgets/board/actions"]);
});

test("a lost widget response is not retried on reopen or reconnect", async () => {
  const house = await open([bell]);
  const reply = house.hold("widget-action");
  show();
  const button = await screen.findByRole("button", { name: "Ring" });
  await act(async () => fireEvent.click(button));
  await act(async () => reply.lose());
  fireEvent.click(screen.getByLabelText("置きものを閉じる"));
  await act(async () => house.drop());
  await act(async () => { house.ready(); });
  show();
  assert.ok(await screen.findByText(/結果を確認できません/));
  assert.deepEqual(house.writes, ["POST /api/rooms/living/widgets/board/actions"]);
});

test("a stale widget button reports the conflict and loads the new version", async () => {
  const house = await open([bell]);
  house.refusals["widget-action"] = "widget-changed";
  show();
  const button = await screen.findByRole("button", { name: "Ring" });
  house.widgets.set(LIVING.id, [{ ...board, rev: 4, appearance_rev: 4 }]);
  await act(async () => fireEvent.click(button));
  assert.ok(await screen.findByText("Water the plants"));
  assert.ok(screen.getByText(/先に変更/));
});

test("a replacement widget does not inherit the old press, but the room still reports the conflict", async () => {
  const house = await open([bell]);
  house.refusals["widget-action"] = "widget-changed";
  show();
  const button = await screen.findByRole("button", { name: "Ring" });
  house.widgets.set(LIVING.id, [{ ...board, id: "new" }]);
  await act(async () => fireEvent.click(button));
  const replacement = await screen.findByText("Water the plants");
  assert.ok(screen.getByText(/先に変更/));
  assert.equal(within(replacement.closest("article")!).queryByText(/先に変更/), null);
});

test("a peek identifies the recipient but disables the button", async () => {
  await open([bell], BATH);
  await act(async () => fireEvent.click(screen.getByRole("button", { name: "Bathを覗く" })));
  show();
  assert.ok((await screen.findByRole("button", { name: "Ring" })).hasAttribute("disabled"));
  assert.ok(screen.getByText("Ivyに連絡"));
});

test("a failed order save survives the refresh but not reopening the drawer", async () => {
  const house = await open([board, clock]);
  house.failures["widget-order"] = 1;
  show();
  fireEvent.click(screen.getByLabelText("Boardの操作"));
  const menu = screen.getByRole("menu", { name: "Boardの操作" });
  await act(async () => fireEvent.click(within(menu).getByRole("menuitem", { name: "下へ" })));
  assert.ok(screen.getByText(/並び順を保存できません/));
  fireEvent.click(screen.getByLabelText("置きものを閉じる"));
  show();
  assert.equal(screen.queryByText(/並び順を保存できません/), null);
});

test("opening and closing widgets keeps the draft addressed to the same resident", async () => {
  const house = await open([board]);
  fireEvent.click(screen.getByRole("button", { name: "@ 宛先" }));
  fireEvent.click(await screen.findByRole("menuitem", { name: /Ivy/ }));
  const field = screen.getByLabelText("Livingで話す");
  field.textContent = "Good morning";
  fireEvent.input(field);
  show();
  fireEvent.click(screen.getByLabelText("置きものを閉じる"));
  await act(async () => fireEvent.keyDown(screen.getByLabelText("Livingで話す"), { key: "Enter", code: "Enter" }));
  assert.deepEqual(house.said[0]?.speech, { text: "Good morning", to: [IVY.id] });
});

test("a covered peek is neither foreground nor read until the widgets close", async (t) => {
  t.mock.method(document, "hasFocus", () => true);
  t.mock.getter(document, "visibilityState", () => "visible");
  const house = await open([board], BATH);
  await act(async () => fireEvent.click(screen.getByRole("button", { name: "Bathを覗く" })));
  await act(async () => { fireEvent.keyDown(window, { key: "Tab" }); });
  assert.deepEqual(house.views.at(-1)?.conversation, { kind: "room", room_id: BATH.id });
  await act(async () => { show(); });
  const event = speech(BATH, FERN, "Hello");
  await act(async () => house.happen(event));
  assert.equal(house.views.at(-1)?.conversation, null);
  assert.equal(house.reads.length, 0);
  await act(async () => fireEvent.click(screen.getByLabelText("置きものを閉じる")));
  assert.equal(house.reads.at(-1)?.through, event.id);
});

test("an unknown component leaves the neighboring widget usable", async () => {
  await open([board, { ...clock, components: [{ id: "root", component: "Future" }] }]);
  show();
  await screen.findByText(/表示できません/);
  assert.ok(screen.getByText("Water the plants"));
});

test("moving a widget down saves the new order for this connection", async () => {
  const house = await open([board, clock]);
  show();
  fireEvent.click(screen.getByLabelText("Boardの操作"));
  const down = within(screen.getByRole("menu", { name: "Boardの操作" })).getByRole("menuitem", { name: "下へ" });
  await act(async () => fireEvent.click(down));
  assert.deepEqual(house.orders, [{ ids: ["b", "a"], connection: "c-1" }]);
  assert.ok(screen.getAllByRole("button", { name: /の操作$/ })[0]?.getAttribute("aria-label") === "Clockの操作");
});

test("a guest may reorder but cannot remove a widget", async () => {
  await open([clock]);
  show();
  fireEvent.click(screen.getByLabelText("Clockの操作"));
  await screen.findByRole("menuitem", { name: "下へ" });
  assert.equal(screen.queryByText("片付ける…"), null);
});

test("even the owner cannot remove a widget while peeking", async () => {
  await open([board], BATH);
  await act(async () => fireEvent.click(screen.getByRole("button", { name: "Bathを覗く" })));
  show();
  fireEvent.click(screen.getByLabelText("Boardの操作"));
  await screen.findByRole("menuitem", { name: "下へ" });
  assert.equal(screen.queryByText("片付ける…"), null);
});

test("titles follow widgets events and catch up after a dropped connection without marking them seen", async () => {
  const house = await open([board]);
  house.widgets.set(LIVING.id, [clock]);
  await act(async () => house.sources.at(-1)!.emit("widgets", { room_id: LIVING.id }));
  assert.ok(screen.getByText("Clock"));
  await act(async () => house.drop());
  house.widgets.set(LIVING.id, [{ ...clock, title: "New title", rev: 4 }]);
  await act(async () => { house.ready(); });
  assert.ok(screen.getByText("New title"));
  assert.deepEqual(house.writes, []);
});
