import assert from "node:assert/strict";
import { afterEach, test } from "node:test";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";

import type { HousePersonWidget } from "@penelope/contract";

import { App } from "../src/ui/App.tsx";
import { BATH, FakeHouse, FERN, IVY, LIVING, speech } from "./fake-house.ts";

const board: HousePersonWidget = {
  id: "a", name: "board", title: "Board", author: IVY, can_remove: true, changed: true,
  created_at: "2026-12-25T10:00:00Z", updated_at: "2026-12-25T10:00:00Z", rev: 3,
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
