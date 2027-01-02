import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, it, mock } from "node:test";

import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";

import type { HouseDirectAvailability, HousePersonStatus } from "@penelope/contract";

import { App } from "../src/ui/App.tsx";
import { asleep, awake, BATH, directSpeech, FakeHouse, FERN, IVY, LEE, LIVING, speech } from "./fake-house.ts";

/** Opens the screen on the house, signed in and connected. */
async function open(house = new FakeHouse(), fetch = house.fetch) {
  render(<App fetch={fetch} open={house.open} wait={async () => {}} />);
  await act(async () => {
    house.ready();
  });
  return house;
}

/** Writes in the field and sends it, as the person would with the keyboard. */
async function say(text: string, label = "Livingで話す") {
  const field = screen.getByLabelText(label);
  await act(async () => {
    field.textContent = text;
    fireEvent.input(field);
  });
  await act(async () => {
    fireEvent.keyDown(field, { key: "Enter", code: "Enter" });
  });
}

async function openOwnStatusProfile(status: HousePersonStatus, reply: typeof fetch, width = 1400) {
  viewport(width);
  const house = new FakeHouse();
  house.house.you = { ...LEE, person_status: status };
  await open(house, (input, init) => String(input).startsWith("/api/me/status/") ? reply(input, init) : house.fetch(input, init));
  const tile = within(screen.getByRole("article", { name: "Living" }));
  fireEvent.click(tile.getByRole("button", { name: "Lee のプロフィールを開く" }));
  return screen.getByRole(width >= 1200 ? "complementary" : "dialog", { name: "Lee のプロフィール" });
}

const myRoom = () => screen.getByRole("region", { name: "自分のいる部屋" });
const readOnlyRoom = () => screen.getByRole("region", { name: "読み取り専用の会話" });
const viewport = (width: number) => {
  (window as unknown as { happyDOM: { setViewport: (size: { width: number; height: number }) => void } }).happyDOM.setViewport({ width, height: 844 });
};

let focused: boolean;
beforeEach(() => {
  focused = false;
  mock.method(document, "hasFocus", () => focused);
});
afterEach(() => {
  cleanup();
  mock.restoreAll();
  viewport(1024);
  window.location.hash = "";
  window.localStorage.clear();
});

function withAwayIvy(house: FakeHouse, availability: Partial<Omit<HouseDirectAvailability, "agent_id">> = {}) {
  return {
    ...house.house,
    rooms: house.house.rooms.map((room) => ({ ...room, occupants: room.occupants.filter(({ id }) => id !== IVY.id) })),
    away: [IVY],
    direct: [{ agent_id: IVY.id, resident: true, paused: false, send: "ready" as const, sleeping: false, connected: true, ...availability }],
  };
}

const sleepingIvy: HouseDirectAvailability = {
  agent_id: IVY.id, resident: true, paused: false, send: "ready", sleeping: true, connected: true,
  sleep: { state: "asleep", wake_at: "2026-12-10T07:30:00+09:00" },
};
const detachedIvy: HouseDirectAvailability = { agent_id: IVY.id, send: "ready", connected: true, sleeping: false, resident: false, paused: false, agent: IVY };
const ivyDirect = () => screen.getByRole("link", { name: "Ivy との DM を開く" });

function outWithIvy(house: FakeHouse, place: string | null = null) {
  house.house = withAwayIvy(house, { outing: true });
  const away = house.withLeeIn(undefined);
  house.house = {
    ...away,
    away: [...away.away, IVY],
    location_sharing: { sender: null, outing: { location: place === null ? null : { place, measured_at: "2026-12-01T00:00:00Z" }, companions: [IVY.id] } },
    outing_chat: { owner_id: LEE.id, open: true },
  };
}

function pointerClick(target: HTMLElement) {
  fireEvent.pointerDown(target);
  fireEvent.click(target);
}

describe("the house's screen", () => {
  it("shows the outing instead of the empty conversation while out with a companion", async () => {
    const house = new FakeHouse();
    outWithIvy(house, "鎌倉");
    await open(house);
    await screen.findByRole("heading", { name: "外出先・鎌倉", level: 2 });
    assert.ok(screen.queryByLabelText("外出先・鎌倉で話す"));
  });

  it("keeps the empty conversation when there are no companions", async () => {
    const house = new FakeHouse();
    house.house = { ...house.withLeeIn(undefined), location_sharing: { sender: null, outing: { location: null, companions: [] } } };
    await open(house);
    assert.ok(screen.getByRole("heading", { name: "いまはどの部屋にもいません" }));
  });

  it("sends an unaddressed message to the outing without narrowing the audience", async () => {
    const house = new FakeHouse();
    outWithIvy(house);
    await open(house);
    await say("Which way to the sea?", "外出先で話す");
    assert.deepEqual(house.sentOuting, [{ speech: { text: "Which way to the sea?" }, connection: "c-1" }]);
  });

  it("shows the house's outing unread count on the phone's floor", async () => {
    viewport(390);
    const house = new FakeHouse();
    outWithIvy(house, "鎌倉");
    house.house.unread.outing = 2;
    await open(house);
    assert.ok(screen.getByRole("button", { name: "外出先・鎌倉の会話を開く（まだ読んでいない発言 2 件）" }));
  });

  it("marks a live outing reply read when the conversation is visible", async () => {
    focused = true;
    const house = new FakeHouse();
    outWithIvy(house);
    await open(house);
    const { room: _, ...event } = speech(LIVING, IVY, "I can see the sea!");
    await act(async () => house.outing({ ...event, outing: { owner_id: LEE.id } }));
    assert.deepEqual(house.reads.at(-1), { path: "/api/outing/read", through: event.id });
  });

  it("marks an outing reply read when the outing is visible beside a peeked room", async () => {
    viewport(1400);
    focused = true;
    const house = new FakeHouse();
    outWithIvy(house);
    await open(house);
    fireEvent.click(screen.getByRole("button", { name: "Bathを覗く" }));
    await screen.findByRole("region", { name: "覗いている部屋" });

    const { room: _, ...event } = speech(LIVING, IVY, "I can see the sea!");
    await act(async () => house.outing({ ...event, outing: { owner_id: LEE.id } }));
    assert.deepEqual(house.reads.at(-1), { path: "/api/outing/read", through: event.id });
  });

  it("keeps the visible outing readable on desktop when the last companion leaves", async () => {
    const house = new FakeHouse();
    outWithIvy(house, "鎌倉");
    await open(house);
    await screen.findByRole("heading", { name: "外出先・鎌倉", level: 2 });

    await act(async () => {
      house.outing({ id: "leave", occurred_at: "2026-12-01T12:00:00Z", seq: 1, kind: "leave", actor: IVY, outing: { owner_id: LEE.id } });
      house.floor({
        ...withAwayIvy(house),
        location_sharing: { sender: null, outing: { location: null, companions: [] } },
        outing_chat: { owner_id: LEE.id, open: false },
      });
    });
    const outing = screen.getByRole("region", { name: "外出先の会話" });
    assert.equal(window.location.hash, "#/outing");
    assert.ok(within(outing).getByText("Ivy が同行を終えました"));
    assert.equal(within(outing).queryByRole("button", { name: "送信" }), null);
  });

  it("lets the owner read the outing after coming home", async () => {
    window.location.hash = "#/outing";
    const house = new FakeHouse();
    house.house.outing_chat = { owner_id: LEE.id, open: false };
    house.outingRecord.push({ id: "return", occurred_at: "2026-12-01T12:00:00Z", seq: 1, kind: "return", actor: LEE, outing: { owner_id: LEE.id } });
    await open(house);
    await screen.findByText("Lee が家に帰りました");
    assert.equal(screen.queryByLabelText("外出先で話す"), null);
  });

  // ADR-0090: only the owner reads an outing. Signing in as someone else in another tab replaces the cookie,
  // and this tab connects again as that person.
  it("shows no outing of the person the tab was connected as before", async () => {
    window.location.hash = "#/outing";
    const house = new FakeHouse();
    house.house.outing_chat = { owner_id: LEE.id, open: false };
    house.outingRecord.push({ id: "lee-back", occurred_at: "2026-12-01T12:00:00Z", seq: 1, kind: "return", actor: LEE, outing: { owner_id: LEE.id } });
    await open(house);
    await screen.findByText("Lee が家に帰りました");

    const sam = { id: "sam", name: "Sam", kind: "person" } as const;
    house.house = { ...house.house, you: { ...sam, person_status: { sleep: null, note: null } }, outing_chat: { owner_id: sam.id, open: false } };
    house.outingRecord.splice(0, 1, { id: "sam-back", occurred_at: "2026-12-01T13:00:00Z", seq: 2, kind: "return", actor: sam, outing: { owner_id: sam.id } });
    await act(async () => { house.drop(); house.ready(); });
    await screen.findByText("Sam が家に帰りました");
    assert.equal(screen.queryByText("Lee が家に帰りました"), null);
  });

  it("explains why you cannot go out together while you are in a room", async () => {
    viewport(1400);
    const house = new FakeHouse();
    house.house = { ...withAwayIvy(house), location_sharing: { sender: null, outing: null } };
    await open(house);
    fireEvent.click(screen.getByRole("button", { name: "Ivy のプロフィールを開く" }));
    const profile = within(screen.getByRole("complementary", { name: "Ivy のプロフィール" }));
    const button = profile.getByRole("button", { name: "一緒に出かける" });
    assert.equal(button.getAttribute("aria-disabled"), "true");
    assert.equal(profile.getByText("自分が「Living」にいる間は、一緒に出かけられません。").id, button.getAttribute("aria-describedby"));
    fireEvent.click(button);
    assert.deepEqual(house.writes, []);
  });

  it("replaces the go-together invitation with the reason a deployment refuses it", async () => {
    viewport(1400);
    const house = new FakeHouse();
    house.house = withAwayIvy(house);
    const away = house.withLeeIn(undefined);
    house.house = { ...away, away: [...away.away, IVY], location_sharing: { sender: null, outing: { location: null, companions: [] } } };
    house.refusals.companion = "deployment-unsupported";
    await open(house);
    fireEvent.click(screen.getByRole("button", { name: "Ivy のプロフィールを開く" }));
    const profile = within(screen.getByRole("complementary", { name: "Ivy のプロフィール" }));
    fireEvent.click(profile.getByRole("button", { name: "一緒に出かける" }));
    await profile.findByText("このエージェントの配置は一緒に出かける機能に対応していません。");
    assert.ok(!profile.queryByText(/空きがあれば同じ部屋に入ります/));
  });

  it("does not show another person's location on their profile", async () => {
    viewport(1400);
    const house = new FakeHouse();
    house.house = {
      ...withAwayIvy(house),
      away: [IVY, { id: "sam", name: "Sam", kind: "person", connected: true, person_status: { sleep: null, note: null } }],
      location_sharing: { sender: null, outing: null },
    };
    await open(house);
    fireEvent.click(screen.getByRole("button", { name: "Sam のプロフィールを開く" }));
    const profile = within(screen.getByRole("complementary", { name: "Sam のプロフィール" }));
    assert.equal(profile.queryByRole("heading", { name: "居場所" }), null);
  });

  it("distinguishes no sending iPhone from a missing measurement", async () => {
    viewport(1400);
    const house = new FakeHouse();
    house.house = {
      ...house.withLeeIn(undefined),
      direct: [{ agent_id: IVY.id, resident: true, paused: false, send: "ready", sleeping: false, connected: true }],
      location_sharing: { sender: null, outing: { location: null, companions: [] } },
    };
    await open(house);
    fireEvent.click(screen.getByRole("button", { name: "Lee のプロフィールを開く" }));
    const profile = within(screen.getByRole("complementary", { name: "Lee のプロフィール" }));
    assert.ok(profile.getByText(/居場所を送る iPhone がありません/));
    await act(async () => {
      house.floor({ ...house.house, location_sharing: { sender: { id: "phone", name: "iPhone" }, outing: { location: null, companions: [] } } });
    });
    assert.ok(profile.getByText(/まだ届いていないか、24 時間以上測っていません/));
  });
  it("returns focus to the resident's face when Escape closes the profile", async () => {
    viewport(1400);
    await open();
    const face = within(screen.getByRole("article", { name: "Living" })).getByRole("button", { name: "Ivy のプロフィールを開く" });
    fireEvent.click(face);
    const profile = screen.getByRole("complementary", { name: "Ivy のプロフィール" });
    assert.equal(document.activeElement, within(profile).getByRole("heading", { name: "Ivy" }));
    fireEvent.keyDown(document.activeElement!, { key: "Escape" });
    assert.equal(screen.queryByRole("complementary", { name: "Ivy のプロフィール" }), null);
    assert.equal(document.activeElement, face);
  });

  it("leaves the profile open and focus in the composer when Escape is pressed there", async () => {
    viewport(1400);
    await open();
    const tile = screen.getByRole("article", { name: "Living" });
    fireEvent.click(within(tile).getByRole("button", { name: "Ivy のプロフィールを開く" }));
    const field = screen.getByLabelText("Livingで話す");
    field.focus();
    fireEvent.keyDown(field, { key: "Escape", code: "Escape" });
    screen.getByRole("complementary", { name: "Ivy のプロフィール" });
    assert.equal(document.activeElement, field);
  });

  it("focuses the floor heading when the resident and the opening face disappear", async () => {
    viewport(1400);
    const house = await open();
    const tile = screen.getByRole("article", { name: "Living" });
    fireEvent.click(within(tile).getByRole("button", { name: "Ivy のプロフィールを開く" }));
    const living = house.house.rooms[0]!;
    await act(async () => house.floor({ ...house.house, rooms: [{ ...living, occupants: living.occupants.filter(({ id }) => id !== IVY.id) }, house.house.rooms[1]!] }));
    assert.equal(screen.queryByRole("complementary", { name: "Ivy のプロフィール" }), null);
    assert.equal(document.activeElement, screen.getByRole("heading", { name: house.house.name }));
  });

  it("sets own sleep with the local wake time and displays the confirmed floor", async () => {
    viewport(1400);
    const house = new FakeHouse();
    house.house.you = { ...LEE, person_status: { sleep: null, note: null } };
    const wakeAt = new Date(2099, 0, 2, 8);
    const requests: unknown[] = [];
    await open(house, async (input, init) => {
      if (String(input) !== "/api/me/status/sleep") return house.fetch(input, init);
      requests.push([init?.method, JSON.parse(String(init?.body)), new Headers(init?.headers).get("x-house-connection")]);
      const person_status = { sleep: { state: "asleep" as const, since: new Date().toISOString(), wake_at: wakeAt.toISOString() }, note: null };
      const living = house.house.rooms[0]!;
      house.floor({ ...house.house, you: { ...LEE, person_status }, rooms: [
        { ...living, occupants: living.occupants.map((resident) => resident.kind === "person" ? { ...resident, person_status } : resident) }, house.house.rooms[1]!,
      ] });
      return Response.json(person_status);
    });

    const tile = within(screen.getByRole("article", { name: "Living" }));
    fireEvent.click(tile.getByRole("button", { name: "Lee のプロフィールを開く" }));
    const profile = within(screen.getByRole("complementary", { name: "Lee のプロフィール" }));
    fireEvent.click(profile.getByRole("button", { name: "寝る" }));
    fireEvent.change(profile.getByLabelText("起きる予定（任意）"), { target: { value: "2099-01-02T08:00" } });
    await act(async () => fireEvent.click(profile.getByRole("button", { name: "寝る" })));
    assert.deepEqual(requests, [["PUT", { state: "asleep", wake_at: wakeAt.toISOString() }, null]]);
    assert.ok(tile.getByText("寝ている・8:00 に起きる予定"));
  });

  it("shows presence on the signed-in person's profile", async () => {
    viewport(1400);
    await open();
    const tile = within(screen.getByRole("article", { name: "Living" }));
    fireEvent.click(tile.getByRole("button", { name: "Lee のプロフィールを開く" }));
    const profile = within(screen.getByRole("complementary", { name: "Lee のプロフィール" }));
    assert.ok(profile.getByText("この画面を開いている"));
  });

  it("marks an away person's wake plan overdue without a new floor", async (t) => {
    viewport(1400);
    const wakeAt = new Date(2026, 11, 5, 8);
    t.mock.timers.enable({ apis: ["Date", "setTimeout"], now: wakeAt.getTime() - 1000 });
    const house = new FakeHouse();
    house.house.away = [{ ...LEE, id: "sam", name: "Sam", connected: false, person_status: {
      sleep: { state: "asleep", since: "2026-12-04T10:00:00Z", wake_at: wakeAt.toISOString() }, note: null,
    } }];
    await open(house);
    assert.ok(screen.getByText("寝ている・8:00 に起きる予定"));
    await act(async () => t.mock.timers.tick(1000));
    assert.ok(screen.getByText("起きる予定（8:00）を過ぎています"));
  });

  it("does not send an invisible or overlong note and accepts 100 Unicode code points", async () => {
    viewport(1400);
    const house = new FakeHouse();
    house.house.you = { ...LEE, person_status: { sleep: null, note: null } };
    const requests: unknown[] = [];
    await open(house, async (input, init) => {
      if (String(input) !== "/api/me/status/note") return house.fetch(input, init);
      requests.push([init?.method, JSON.parse(String(init?.body))]);
      return Response.json({ sleep: null, note: null });
    });
    const tile = within(screen.getByRole("article", { name: "Living" }));
    fireEvent.click(tile.getByRole("button", { name: "Lee のプロフィールを開く" }));
    const profile = within(screen.getByRole("complementary", { name: "Lee のプロフィール" }));
    fireEvent.click(profile.getByRole("button", { name: "一言を書く" }));
    const field = profile.getByRole("textbox", { name: "一言" });
    const save = profile.getByRole("button", { name: "保存" });
    for (const invalid of ["　\u200d", "🌱".repeat(101)]) {
      fireEvent.change(field, { target: { value: invalid } });
      fireEvent.click(save);
    }
    assert.deepEqual(requests, []);
    const note = ` ${"🌱".repeat(98)} `;
    fireEvent.change(field, { target: { value: note } });
    await act(async () => fireEvent.click(save));
    assert.deepEqual(requests, [["PUT", { text: note }]]);
  });

  it("keeps a note draft when the house refuses the update", async () => {
    viewport(1400);
    const house = new FakeHouse();
    house.house.you = { ...LEE, person_status: { sleep: null, note: null } };
    await open(house, async (input, init) => String(input) === "/api/me/status/note" ?
      Response.json({ error: "wrong-origin" }, { status: 403 }) : house.fetch(input, init));

    const tile = within(screen.getByRole("article", { name: "Living" }));
    fireEvent.click(tile.getByRole("button", { name: "Lee のプロフィールを開く" }));
    const profile = within(screen.getByRole("complementary", { name: "Lee のプロフィール" }));
    fireEvent.click(profile.getByRole("button", { name: "一言を書く" }));
    const field = profile.getByRole<HTMLInputElement>("textbox", { name: "一言" });
    fireEvent.change(field, { target: { value: "読書中" } });
    await act(async () => fireEvent.click(profile.getByRole("button", { name: "保存" })));
    assert.ok(profile.getByText("更新が拒否されました。画面を開き直してください。"));
    assert.equal(field.value, "読書中");
  });

  it("can go to sleep without setting a wake plan", async () => {
    const requests: unknown[] = [];
    const profile = within(await openOwnStatusProfile({ sleep: null, note: null }, async (input, init) => {
      requests.push([input, init?.method, JSON.parse(String(init?.body))]);
      return Response.json({ sleep: null, note: null });
    }));
    fireEvent.click(profile.getByRole("button", { name: "寝る" }));
    await act(async () => fireEvent.click(profile.getByRole("button", { name: "寝る" })));
    assert.deepEqual(requests, [["/api/me/status/sleep", "PUT", { state: "asleep" }]]);
  });

  it("wakes up without including the previous wake plan in the request", async () => {
    const requests: unknown[] = [];
    const profile = within(await openOwnStatusProfile({
      sleep: { state: "asleep", since: "2026-12-04T12:00:00Z", wake_at: "2099-01-02T08:00:00Z" }, note: null,
    }, async (input, init) => {
      requests.push([input, init?.method, JSON.parse(String(init?.body))]);
      return Response.json({ sleep: null, note: null });
    }));
    await act(async () => fireEvent.click(profile.getByRole("button", { name: "起きた" })));
    assert.deepEqual(requests, [["/api/me/status/sleep", "PUT", { state: "awake" }]]);
  });

  it("clears a wake plan without waking up or replacing the sleep start time", async () => {
    const requests: unknown[] = [];
    const profile = within(await openOwnStatusProfile({
      sleep: { state: "asleep", since: "2026-12-04T12:00:00Z", wake_at: "2099-01-02T08:00:00Z" }, note: null,
    }, async (input, init) => {
      requests.push([input, init?.method, JSON.parse(String(init?.body))]);
      return Response.json({ sleep: null, note: null });
    }));
    fireEvent.click(profile.getByRole("button", { name: "予定を変える" }));
    fireEvent.click(profile.getByRole("button", { name: "予定を消す" }));
    await act(async () => fireEvent.click(profile.getByRole("button", { name: "保存" })));
    assert.deepEqual(requests, [["/api/me/status/sleep", "PUT", { state: "asleep" }]]);
  });

  it("can change an existing wake plan to a local time with seconds", async () => {
    const requests: unknown[] = [];
    const profile = within(await openOwnStatusProfile({
      sleep: { state: "asleep", since: "2026-12-04T12:00:00Z", wake_at: "2099-01-02T08:00:00Z" }, note: null,
    }, async (input, init) => {
      requests.push([input, init?.method, JSON.parse(String(init?.body))]);
      return Response.json({ sleep: null, note: null });
    }));
    fireEvent.click(profile.getByRole("button", { name: "予定を変える" }));
    fireEvent.change(profile.getByLabelText("起きる予定（任意）"), { target: { value: "2099-01-02T09:00:27" } });
    await act(async () => fireEvent.click(profile.getByRole("button", { name: "保存" })));
    assert.deepEqual(requests, [["/api/me/status/sleep", "PUT", { state: "asleep", wake_at: new Date(2099, 0, 2, 9, 0, 27).toISOString() }]]);
  });

  it("deletes the note with a null text instead of saving the edited draft", async () => {
    const requests: unknown[] = [];
    const profile = within(await openOwnStatusProfile({ sleep: null, note: { text: "読書中", written_at: "2026-12-04T12:00:00Z" } }, async (input, init) => {
      requests.push([input, init?.method, JSON.parse(String(init?.body))]);
      return Response.json({ sleep: null, note: null });
    }));
    fireEvent.click(profile.getByRole("button", { name: "一言を編集" }));
    fireEvent.change(profile.getByRole("textbox", { name: "一言" }), { target: { value: "別の文" } });
    await act(async () => fireEvent.click(profile.getByRole("button", { name: "一言を削除" })));
    assert.deepEqual(requests, [["/api/me/status/note", "PUT", { text: null }]]);
  });

  it("sends only one note update when the form is submitted twice before the first answer", async () => {
    const requests: unknown[] = [];
    const profile = within(await openOwnStatusProfile({ sleep: null, note: null }, async (_input, init) => {
      requests.push(JSON.parse(String(init?.body)));
      return Response.json({ sleep: null, note: null });
    }));
    fireEvent.click(profile.getByRole("button", { name: "一言を書く" }));
    const field = profile.getByRole("textbox", { name: "一言" });
    fireEvent.change(field, { target: { value: "読書中" } });
    const form = field.closest("form")!;
    await act(async () => {
      fireEvent.submit(form);
      fireEvent.submit(form);
    });
    assert.deepEqual(requests, [{ text: "読書中" }]);
  });

  for (const width of [1400, 390]) {
    it(`closes only the note editor on Escape at ${width}px`, async () => {
      const panel = await openOwnStatusProfile({ sleep: null, note: null }, () => assert.fail("Escape must not send a request"), width);
      const profile = within(panel);
      fireEvent.click(profile.getByRole("button", { name: "一言を書く" }));
      const field = profile.getByRole("textbox", { name: "一言" });
      fireEvent.change(field, { target: { value: "書きかけ" } });
      fireEvent.keyDown(field, { key: "Escape" });
      assert.ok(panel.isConnected);
      assert.ok(profile.getByRole("button", { name: "一言を書く" }));
    });
  }

  it("shows another person's status without offering edits", async () => {
    viewport(1400);
    const house = new FakeHouse();
    house.house.you = { ...LEE, person_status: { sleep: null, note: null } };
    house.house.away = [{ ...LEE, id: "sam", name: "Sam", connected: false, person_status: {
      sleep: { state: "asleep", since: "2026-12-04T12:00:00Z" }, note: { text: "読書中", written_at: "2026-12-04T12:00:00Z" },
    } }];
    await open(house);
    fireEvent.click(screen.getByRole("button", { name: "Sam のプロフィールを開く" }));
    const profile = within(screen.getByRole("complementary", { name: "Sam のプロフィール" }));
    assert.ok(profile.getByText("読書中"));
    assert.ok(profile.getByText("寝ている"));
    assert.equal(profile.queryByRole("button", { name: "起きた" }), null);
    assert.equal(profile.queryByRole("button", { name: "一言を編集" }), null);
  });

  it("uses the side slot for the profile instead of the peek, restoring the peek on close", async () => {
    viewport(1400);
    await open();
    fireEvent.click(screen.getByRole("button", { name: "Bathを覗く" }));
    const peek = await screen.findByRole("region", { name: "覗いている部屋" });
    const face = within(peek).getByRole("button", { name: "Fern のプロフィールを開く" });
    fireEvent.click(face);
    const profile = screen.getByRole("complementary", { name: "Fern のプロフィール" });
    assert.equal(screen.queryByRole("region", { name: "覗いている部屋" }), null);
    fireEvent.click(within(profile).getByRole("button", { name: "プロフィールを閉じる" }));
    assert.equal(screen.getByRole("region", { name: "覗いている部屋" }), peek);
  });

  it("keeps the current outfit's name if its sample cannot be loaded", async () => {
    viewport(1400);
    const house = new FakeHouse();
    house.house.rooms[0]!.occupants = [{
      ...awake(IVY),
      outfit: { id: "coat", name: "青いコート", changed_at: "2026-12-03T10:00:00Z", sample: "ab".repeat(32) },
    }];
    await open(house);

    fireEvent.click(within(screen.getByRole("article", { name: "Living" })).getByRole("button", { name: "Ivy のプロフィールを開く" }));
    const outfit = within(screen.getByRole("region", { name: "いまの服" }));
    fireEvent.error(outfit.getByRole("img", { name: "青いコートの見本" }));
    assert.equal(outfit.queryByRole("img", { name: "青いコートの見本" }), null);
    assert.ok(outfit.getByText("青いコート"));
  });

  it("shows the sleepy portrait instead of the last speech's expression while the resident sleeps", async () => {
    viewport(1400);
    const house = new FakeHouse();
    const sleepyPortrait = "https://example.com/sleepy.webp";
    const resident = {
      ...asleep(IVY, "2026-11-28T07:30:00+09:00"),
      expression: "happy" as const,
      avatar_urls: { sleepy: sleepyPortrait, happy: "https://example.com/happy.webp" },
    };
    house.house.rooms[0]!.occupants = [resident];
    await open(house);
    const face = within(screen.getByRole("article", { name: "Living" })).getByRole("button", { name: "Ivy のプロフィールを開く" });
    fireEvent.click(face);
    const profile = screen.getByRole("complementary", { name: "Ivy のプロフィール" });
    assert.equal(profile.querySelector("img")?.getAttribute("src"), sleepyPortrait);
  });

  it("closes the sleeping resident's profile with Escape when wake confirmation is closed", async () => {
    viewport(1400);
    const house = new FakeHouse();
    house.house.direct = [sleepingIvy];
    house.house.rooms[0]!.occupants = [asleep(IVY, "2026-12-10T07:30:00+09:00")];
    await open(house);
    fireEvent.click(screen.getByRole("button", { name: "Ivy のプロフィールを開く" }));
    const profile = within(screen.getByRole("complementary", { name: "Ivy のプロフィール" }));
    profile.getByRole("button", { name: "起こす" });
    fireEvent.keyDown(profile.getByRole("heading", { name: "Ivy" }), { key: "Escape" });
    assert.ok(!screen.queryByRole("complementary", { name: "Ivy のプロフィール" }));
  });

  it("offers only other rooms and sends the selected move after confirmation, even without agent sync", async () => {
    viewport(1400);
    const house = new FakeHouse();
    house.house.direct = [{ agent_id: IVY.id, resident: true, paused: false, send: "ready", sleeping: false, connected: false }];
    house.house.rooms[1]!.occupants = [];
    const moves: string[] = [];
    await open(house, async (input, init) => {
      if (!String(input).startsWith("/api/agents/ivy/rooms/")) return house.fetch(input, init);
      moves.push(`${init?.method} ${input}`);
      return Response.json({ error: "room access denied" }, { status: 403 });
    });
    const living = within(screen.getByRole("article", { name: "Living" }));
    fireEvent.click(living.getByRole("button", { name: "Ivy のプロフィールを開く" }));
    fireEvent.click(screen.getByRole("button", { name: "部屋へ移す" }));
    const bath = await screen.findByRole("menuitem", { name: "Bath" });
    assert.equal(screen.queryByRole("menuitem", { name: "Living" }), null);
    fireEvent.click(bath);
    const confirm = await screen.findByRole("alertdialog", { name: "Ivy を「Bath」へ移しますか？" });
    assert.deepEqual(moves, []);
    fireEvent.click(within(confirm).getByRole("button", { name: "移す" }));
    await screen.findByText("Ivy は「Bath」に入る許可がありません。");
    assert.deepEqual(moves, ["POST /api/agents/ivy/rooms/bath/enter"]);
  });

  it("reports a refused move as a rejection, not a lost answer", async () => {
    viewport(1400);
    const house = new FakeHouse();
    house.house = withAwayIvy(house);
    await open(house, async (input, init) => String(input) === "/api/agents/ivy/rooms/living/enter"
      ? Response.json({ error: "not-resident" }, { status: 409 }) : house.fetch(input, init));
    fireEvent.click(screen.getByRole("button", { name: "Ivy のプロフィールを開く" }));
    fireEvent.click(screen.getByRole("button", { name: "部屋へ移す" }));
    fireEvent.click(await screen.findByRole("menuitem", { name: "Living" }));
    const dialog = await screen.findByRole("alertdialog");
    fireEvent.click(within(dialog).getByRole("button", { name: "移す" }));
    await screen.findByText("Ivy を移せませんでした。");
  });

  it("explains why confirmation closes if the agent enters the selected room first", async () => {
    viewport(1400);
    const house = new FakeHouse();
    const atHome = house.house;
    house.house = withAwayIvy(house);
    await open(house);
    fireEvent.click(screen.getByRole("button", { name: "Ivy のプロフィールを開く" }));
    fireEvent.click(screen.getByRole("button", { name: "部屋へ移す" }));
    fireEvent.click(await screen.findByRole("menuitem", { name: "Living" }));
    await screen.findByRole("alertdialog");
    act(() => house.floor({ ...atHome, direct: house.house.direct }));
    assert.equal(screen.queryByRole("alertdialog"), null);
    assert.equal(screen.getByText("Ivy はもう「Living」にいます。").getAttribute("role"), "status");
  });

  it("sends owner sleep only after confirming a local time within twelve hours", async (t) => {
    viewport(1400);
    t.mock.timers.enable({ apis: ["Date"], now: new Date(2026, 11, 5, 22).getTime() });
    const house = new FakeHouse();
    house.house = withAwayIvy(house, { sleep: { state: "awake" } });
    const requests: unknown[] = [];
    await open(house, async (input, init) => {
      if (String(input) !== "/api/agents/ivy/sleep") return house.fetch(input, init);
      requests.push([init?.method, JSON.parse(String(init?.body))]);
      return Response.json({ expires_at: new Date(Date.now() + 30_000).toISOString() }, { status: 202 });
    });
    fireEvent.click(screen.getByRole("button", { name: "Ivy のプロフィールを開く" }));
    fireEvent.click(screen.getByRole("button", { name: "寝かせる" }));
    const confirm = within(screen.getByRole("dialog", { name: "Ivy を寝かせますか？" }));
    const input = confirm.getByLabelText("起きる時刻") as HTMLInputElement;
    assert.equal(input.value, "2026-12-06T06:00");
    const action = confirm.getByRole("button", { name: "寝かせる" });
    for (const value of ["2026-12-05T22:00", "2026-12-06T10:01"]) {
      fireEvent.change(input, { target: { value } });
      assert.equal(input.getAttribute("aria-invalid"), "true");
      fireEvent.click(action);
    }
    fireEvent.change(input, { target: { value: "2026-12-06T10:00" } });
    assert.deepEqual(requests, []);
    await act(async () => fireEvent.click(action));
    assert.deepEqual(requests, [["POST", { wake_at: new Date(2026, 11, 6, 10).toISOString() }]]);
  });

  it("shows the actual earlier wake time only after the detached agent's DM status changes", async () => {
    viewport(1400);
    const house = new FakeHouse();
    house.house = { ...withAwayIvy(house), away: [], direct: [{ ...detachedIvy, sleep: { state: "awake" } }] };
    window.location.hash = "#/dm/ivy";
    await open(house, async (input, init) => String(input) === "/api/agents/ivy/sleep"
      ? Response.json({ expires_at: new Date(Date.now() + 30_000).toISOString() }, { status: 202 }) : house.fetch(input, init));
    fireEvent.click(screen.getByRole("button", { name: "Ivy のプロフィールを開く" }));
    const profile = within(screen.getByRole("complementary", { name: "Ivy のプロフィール" }));
    assert.equal(profile.queryByRole("button", { name: "部屋へ移す" }), null);
    fireEvent.click(profile.getByRole("button", { name: "寝かせる" }));
    const confirm = within(screen.getByRole("dialog", { name: "Ivy を寝かせますか？" }));
    await act(async () => fireEvent.click(confirm.getByRole("button", { name: "寝かせる" })));
    assert.ok(profile.getByText("就寝を依頼中"));
    assert.ok(profile.getByText("起きている"));
    const wake_at = new Date(Date.now() + 60_000).toISOString();
    for (const state of ["falling_asleep", "asleep"] as const) {
      act(() => house.floor({ ...house.house, direct: [{ ...detachedIvy, sleeping: true, sleep: { state, wake_at } }] }));
      assert.ok(profile.getByText(state === "falling_asleep" ? /^寝つく間・/ : /^寝ている・/));
      assert.ok(profile.getByText(/指定より早い時刻です/));
      assert.equal(profile.queryByText("就寝を依頼中"), null);
    }
  });

  it("keeps focus on the sleep control as it changes to wake, but does not take it back from elsewhere", async () => {
    viewport(1400);
    const house = new FakeHouse();
    house.house = withAwayIvy(house, { sleep: { state: "awake" } });
    await open(house);
    fireEvent.click(screen.getByRole("button", { name: "Ivy のプロフィールを開く" }));
    const profile = within(screen.getByRole("complementary", { name: "Ivy のプロフィール" }));
    profile.getByRole("button", { name: "寝かせる" }).focus();
    const wake_at = "2026-12-10T07:30:00+09:00";
    act(() => house.floor(withAwayIvy(house, { sleeping: true, sleep: { state: "falling_asleep", wake_at } })));
    assert.ok(document.activeElement === profile.getByRole("button", { name: "起こす" }));
    const move = profile.getByRole("button", { name: "部屋へ移す" });
    move.focus();
    act(() => house.floor(withAwayIvy(house, { sleeping: true, sleep: { state: "asleep", wake_at } })));
    assert.ok(document.activeElement === move);
  });

  it("does not call a wake time earlier when both times show the same minute", async (t) => {
    t.mock.timers.enable({ apis: ["Date"], now: new Date(2026, 11, 5, 22).getTime() });
    const house = new FakeHouse();
    house.house = withAwayIvy(house, { sleep: { state: "awake" } });
    await open(house, async (input, init) => String(input) === "/api/agents/ivy/sleep"
      ? Response.json({ expires_at: new Date(Date.now() + 30_000).toISOString() }, { status: 202 }) : house.fetch(input, init));
    fireEvent.click(screen.getByRole("button", { name: "Ivy のプロフィールを開く" }));
    fireEvent.click(screen.getByRole("button", { name: "寝かせる" }));
    const confirm = within(screen.getByRole("dialog", { name: "Ivy を寝かせますか？" }));
    fireEvent.change(confirm.getByLabelText("起きる時刻"), { target: { value: "2026-12-06T06:00:30" } });
    await act(async () => fireEvent.click(confirm.getByRole("button", { name: "寝かせる" })));
    assert.ok(screen.getByText("就寝を依頼中"));
    const wake_at = new Date(2026, 11, 6, 6).toISOString();
    act(() => house.floor(withAwayIvy(house, { sleeping: true, sleep: { state: "asleep", wake_at } })));
    assert.ok(screen.getByText("寝ている・6:00 に起きる"));
    assert.ok(!screen.queryByText(/指定より早い/));
  });

  it("reports an unconfirmed sleep when the house deadline passes without a new state", async (t) => {
    t.mock.timers.enable({ apis: ["Date", "setTimeout"], now: Date.now() });
    const house = new FakeHouse();
    house.house = withAwayIvy(house, { sleep: { state: "awake" } });
    await open(house, async (input, init) => String(input) === "/api/agents/ivy/sleep"
      ? Response.json({ expires_at: new Date(Date.now() + 10_000).toISOString() }, { status: 202 }) : house.fetch(input, init));
    fireEvent.click(screen.getByRole("button", { name: "Ivy のプロフィールを開く" }));
    fireEvent.click(screen.getByRole("button", { name: "寝かせる" }));
    const confirm = within(screen.getByRole("dialog", { name: "Ivy を寝かせますか？" }));
    await act(async () => fireEvent.click(confirm.getByRole("button", { name: "寝かせる" })));
    await act(async () => t.mock.timers.tick(10_000));
    assert.ok(screen.getByText(/就寝を確認できませんでした/));
  });

  it("does not send the wake request until the owner confirms", async () => {
    viewport(1400);
    const house = new FakeHouse();
    const wake_at = "2026-12-10T07:30:00+09:00";
    house.house.direct = [sleepingIvy];
    house.house.rooms[0]!.occupants = [asleep(IVY, wake_at)];
    await open(house);
    fireEvent.click(within(screen.getByRole("article", { name: "Living" })).getByRole("button", { name: "Ivy のプロフィールを開く" }));
    const profile = within(screen.getByRole("complementary", { name: "Ivy のプロフィール" }));
    await act(async () => fireEvent.click(profile.getByRole("button", { name: "起こす" })));
    const confirm = await screen.findByRole("alertdialog", { name: "Ivyを起こしますか？" });
    assert.deepEqual(house.wakeRequests, []);
    await act(async () => fireEvent.click(within(confirm).getByRole("button", { name: "起こす" })));
    assert.deepEqual(house.wakeRequests, [{ id: IVY.id, wake_at }]);
  });

  it("waits for the awake status after the house accepts the owner's wake request", async () => {
    viewport(1400);
    const house = new FakeHouse();
    house.house.direct = [sleepingIvy];
    house.house.rooms[0]!.occupants = [asleep(IVY, "2026-12-10T07:30:00+09:00")];
    await open(house);
    fireEvent.click(screen.getByRole("button", { name: "Ivy のプロフィールを開く" }));
    const profile = within(screen.getByRole("complementary", { name: "Ivy のプロフィール" }));
    await act(async () => fireEvent.click(profile.getByRole("button", { name: "起こす" })));
    const confirm = await screen.findByRole("alertdialog", { name: "Ivyを起こしますか？" });
    await act(async () => fireEvent.click(within(confirm).getByRole("button", { name: "起こす" })));
    await profile.findByText("起床を待っています…");
    assert.equal(profile.queryByText("起きている"), null);

    act(() => {
      house.house.rooms[0]!.occupants = [awake(IVY)];
      house.house.direct = [{ ...sleepingIvy, sleeping: false, sleep: { state: "awake" } }];
      house.floor(house.house);
    });
    assert.ok(profile.getByText("起きている"));
    assert.equal(profile.queryByRole("button", { name: "起こす" }), null);
  });

  it("does not reopen wake confirmation after the house reconnects", async () => {
    viewport(1400);
    const house = new FakeHouse();
    house.house.direct = [sleepingIvy];
    house.house.rooms[0]!.occupants = [asleep(IVY, "2026-12-10T07:30:00+09:00")];
    await open(house);
    fireEvent.click(screen.getByRole("button", { name: "Ivy のプロフィールを開く" }));
    const profile = within(screen.getByRole("complementary", { name: "Ivy のプロフィール" }));
    await act(async () => fireEvent.click(profile.getByRole("button", { name: "起こす" })));
    await screen.findByRole("alertdialog", { name: "Ivyを起こしますか？" });
    await act(async () => house.drop());
    await act(async () => house.ready());
    assert.ok(!screen.queryByRole("alertdialog", { name: "Ivyを起こしますか？" }));
  });

  it("disables waking an owned agent that is still organizing memories", async () => {
    viewport(1400);
    const house = new FakeHouse();
    house.house.direct = [{ ...sleepingIvy, sleep: { state: "falling_asleep", wake_at: "2026-12-10T07:30:00+09:00" } }];
    house.house.rooms[0]!.occupants = [{
      ...IVY, connected: true, restarting: false, status: { mood: null, sleepiness: 80, sleep: { state: "falling_asleep", wake_at: "2026-12-10T07:30:00+09:00" } },
    }];
    await open(house);
    fireEvent.click(within(screen.getByRole("article", { name: "Living" })).getByRole("button", { name: "Ivy のプロフィールを開く" }));
    const profile = within(screen.getByRole("complementary", { name: "Ivy のプロフィール" }));
    assert.ok(profile.getByText("記憶を整理しています"));
    const wake = profile.getByRole("button", { name: "起こす" });
    assert.equal(wake.getAttribute("aria-disabled"), "true");
    fireEvent.click(wake);
    assert.deepEqual(house.wakeRequests, []);
  });

  it("does not offer to wake or move another person's sleeping resident", async () => {
    viewport(1400);
    const house = new FakeHouse();
    house.house.rooms[0]!.occupants = [asleep(IVY, "2026-12-10T07:30:00+09:00")];
    await open(house);
    fireEvent.click(within(screen.getByRole("article", { name: "Living" })).getByRole("button", { name: "Ivy のプロフィールを開く" }));
    const profile = within(screen.getByRole("complementary", { name: "Ivy のプロフィール" }));
    assert.equal(profile.queryByRole("button", { name: "起こす" }), null);
    assert.equal(profile.queryByRole("button", { name: "部屋へ移す" }), null);
  });

  it("keeps the room behind the peek drawer unread until the drawer closes", async () => {
    viewport(900);
    focused = true;
    mock.getter(document, "visibilityState", () => "visible");
    const house = await open();
    fireEvent.click(screen.getByRole("button", { name: "Bathを覗く" }));
    const drawer = await screen.findByRole("dialog", { name: "覗いている部屋" });
    const line = speech(LIVING, IVY, "Behind the peek");
    await act(async () => house.happen(line));
    assert.deepEqual(house.reads, []);
    await act(async () => fireEvent.click(within(drawer).getByRole("button", { name: "覗くのをやめる" })));
    assert.deepEqual(house.reads, [{ path: "/api/rooms/living/read", through: line.id }]);
  });

  it("shows a resident's words as plain text without offering a reset to a visitor without access", async () => {
    viewport(390);
    const house = new FakeHouse();
    const bath = house.house.rooms[1]!;
    bath.description = "<b>Tea</b>";
    bath.description_edit = { author: FERN, written_at: "2026-12-26T09:00:00Z" };
    await open(house);
    const tile = screen.getByRole("article", { name: "Bath" });
    within(tile).getByText("<b>Tea</b>");
    assert.match(tile.textContent!, /Fernが記入/);
    fireEvent.click(screen.getByRole("button", { name: "Bathを覗く" }));
    const peek = await screen.findByRole("region", { name: "覗いている部屋" });
    within(peek).getByText("<b>Tea</b>");
    assert.match(peek.textContent!, /Fernが記入/);
    assert.equal(screen.queryByRole("button", { name: "設定の説明に戻す" }), null);
  });

  it("keeps the edited description visible when resetting a peeked room fails", async () => {
    viewport(1400);
    const house = new FakeHouse();
    const bath = house.house.rooms[1]!;
    bath.description = "Tea";
    bath.description_edit = { author: FERN, written_at: "2026-12-26T09:00:00Z" };
    bath.can_reset_description = true;
    await open(house, (path, init) => String(path) === "/api/rooms/bath/description" && init?.method === "DELETE"
      ? Promise.resolve(new Response(null, { status: 503 })) : house.fetch(path, init));
    fireEvent.click(screen.getByRole("button", { name: "Bathを覗く" }));
    const peek = within(await screen.findByRole("region", { name: "覗いている部屋" }));
    await act(async () => fireEvent.click(peek.getByRole("button", { name: "設定の説明に戻す" })));
    const confirm = await screen.findByRole("alertdialog", { name: "「Bath」を設定の説明に戻しますか？" });
    assert.match(confirm.textContent!, /「Tea」/);
    await act(async () => fireEvent.click(within(confirm).getByRole("button", { name: "戻す" })));
    assert.match(peek.getByRole("alert").textContent!, /戻せませんでした/);
    peek.getByText("Tea");
  });

  it("announces occupancy and the full room on the wide floor's peek button", async () => {
    viewport(1200);
    await open();
    screen.getByRole("button", { name: "Bathを覗く", description: "1/1 満員" });
  });

  it("requires the separate entry button even after two presses on a wide floor", async () => {
    viewport(1200);
    const house = new FakeHouse();
    house.house = house.withLeeIn(undefined);
    await open(house);
    const living = within(screen.getByRole("article", { name: "Living" }));
    const peek = living.getByRole("button", { name: "Livingを覗く" });
    assert.ok(!living.queryByRole("button", { name: "Livingに入る" }));
    fireEvent.click(peek);
    fireEvent.click(peek);
    assert.deepEqual(house.writes, []);

    await act(async () => fireEvent.click(living.getByRole("button", { name: "Livingに入る" })));
    within(myRoom()).getByLabelText("Livingで話す");
  });

  it("lists the owner's devices and leaves the other device when one is revoked", async () => {
    const house = new FakeHouse();
    house.house = withAwayIvy(house, { send: "deployment-unsupported" });
    house.devices = [
      { id: "phone", name: "My iPhone", created_at: "2026-11-27T10:00:00Z", last_used_at: null },
      { id: "tablet", name: "My iPad", created_at: "2026-11-26T10:00:00Z", last_used_at: "2026-11-27T10:01:00Z" },
    ];
    await open(house);
    fireEvent.click(screen.getByRole("button", { name: "Lee（自分）のプロフィールを開く" }));
    fireEvent.click(await screen.findByRole("button", { name: "端末" }));
    const dialog = await screen.findByRole("dialog", { name: "端末" });
    const phone = await within(dialog).findByRole("listitem", { name: "My iPhone" });
    within(phone).getByText("未使用");
    assert.equal(phone.querySelector("time")?.dateTime, "2026-11-27T10:00:00Z");
    await act(async () => { fireEvent.click(within(phone).getByRole("button", { name: "My iPhone を失効" })); });
    assert.equal(within(dialog).queryByText("My iPhone") === null, true, "revoked device remains in the list");
    within(dialog).getByText("My iPad");
    assert.deepEqual(house.writes, ["DELETE /api/app/devices/phone"]);
  });

  it("hides the devices button from a resident who owns no agents", async () => {
    await open();
    fireEvent.click(screen.getByRole("button", { name: "Lee（自分）のプロフィールを開く" }));
    await screen.findByRole("button", { name: "ログアウト" });
    assert.equal(screen.queryByRole("button", { name: "端末" }) === null, true);
  });

  for (const operation of ["listing", "revoking"]) {
    it(`returns to login when the session expires before ${operation} a device`, async () => {
      const house = new FakeHouse();
      house.house = withAwayIvy(house);
      house.devices = [{ id: "phone", name: "My iPhone", created_at: "2026-11-27T10:00:00Z", last_used_at: null }];
      await open(house);
      fireEvent.click(screen.getByRole("button", { name: "Lee（自分）のプロフィールを開く" }));
      const item = await screen.findByRole("button", { name: "端末" });
      if (operation === "listing") house.signedIn = false;
      fireEvent.click(item);
      if (operation === "revoking") {
        const revoke = await screen.findByRole("button", { name: "My iPhone を失効" });
        house.signedIn = false;
        fireEvent.click(revoke);
      }
      await screen.findByRole("link", { name: "GitHub でログイン" });
    });
  }

  it("keeps detached contacts off the floor", async () => {
    const house = new FakeHouse();
    house.house = { ...withAwayIvy(house), away: [], direct: [detachedIvy] };
    await open(house);
    assert.equal(screen.queryByText("Ivy"), null);
    assert.equal(screen.queryByRole("link", { name: /Ivy との DM/ }), null);
  });

  it("includes detached contacts in the total unread count at the DM entrance", async () => {
    const house = new FakeHouse();
    const home: HouseDirectAvailability = { agent_id: FERN.id, send: "ready", connected: true, sleeping: false, resident: true, paused: false };
    house.house = { ...withAwayIvy(house), away: [], direct: [detachedIvy, home] };
    house.house.unread.dms = { ivy: 2, fern: 1 };
    await open(house);
    assert.ok(screen.getByRole("button", { name: "DM（まだ読んでいない発言 3 件）" }));
  });

  it("lists a detached contact under a separate heading in the DM directory", async () => {
    const house = new FakeHouse();
    house.house = { ...withAwayIvy(house), away: [], direct: [detachedIvy] };
    await open(house);
    fireEvent.click(screen.getByRole("button", { name: "DM" }));
    assert.ok(screen.getByRole("heading", { name: "家を離れている" }));
    assert.ok(ivyDirect());
  });

  it("replaces a wide peek with the DM and restores the peek without entering it", async () => {
    viewport(1400);
    const house = new FakeHouse();
    house.house = withAwayIvy(house);
    await open(house);
    fireEvent.click(screen.getByRole("button", { name: "Bathを覗く" }));
    await screen.findByRole("region", { name: "覗いている部屋" });
    fireEvent.click(ivyDirect());
    await screen.findByLabelText("Ivy への DM");
    assert.ok(within(myRoom()).getByLabelText("Livingで話す"));
    assert.equal(screen.queryByRole("region", { name: "覗いている部屋" }), null);
    fireEvent.click(screen.getByRole("button", { name: "DM を閉じる" }));
    assert.ok(screen.getByRole("region", { name: "覗いている部屋" }));
    assert.deepEqual(house.writes, []);
  });

  it("does not mark the covered room read while the DM drawer is open", async () => {
    focused = true;
    mock.getter(document, "visibilityState", () => "visible");
    const house = new FakeHouse();
    house.house = withAwayIvy(house);
    await open(house);
    fireEvent.click(ivyDirect());
    await screen.findByLabelText("Ivy への DM");
    const line = speech(LIVING, FERN, "Behind the drawer");
    await act(async () => house.happen(line));
    assert.deepEqual(house.reads, []);
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "DM を閉じる" })));
    assert.deepEqual(house.reads, [{ path: "/api/rooms/living/read", through: line.id }]);
  });

  it("sends a private message to a roommate only through their DM", async () => {
    const house = new FakeHouse();
    viewport(1400);
    house.house.direct = [{ agent_id: IVY.id, resident: true, paused: false, send: "ready", sleeping: false, connected: true }];
    await open(house);
    fireEvent.click(ivyDirect());
    await screen.findByText("Livingには出ません");
    await say("Just for Ivy", "Ivy への DM");
    assert.deepEqual(house.sentDirect.map(({ agent }) => agent), [IVY.id]);
    assert.deepEqual(house.said, []);
  });

  it("never sends a companion's private message to the shared outing", async () => {
    const house = new FakeHouse();
    outWithIvy(house);
    await open(house);
    fireEvent.click(ivyDirect());
    await screen.findByText("外出先の会話には出ません");
    await say("Not for the group", "Ivy への DM");
    assert.deepEqual(house.sentDirect.map(({ agent }) => agent), [IVY.id]);
    assert.deepEqual(house.sentOuting, []);
  });

  it("restores the room draft, not the private draft, when leaving a DM", async () => {
    const house = new FakeHouse();
    house.house = withAwayIvy(house);
    await open(house);
    const room = screen.getByLabelText("Livingで話す");
    room.textContent = "Everyone";
    fireEvent.input(room);
    fireEvent.click(ivyDirect());
    const dm = await screen.findByLabelText("Ivy への DM");
    assert.equal(dm.textContent, "");
    dm.textContent = "Just Ivy";
    fireEvent.input(dm);
    fireEvent.click(screen.getByRole("button", { name: "DM を閉じる" }));
    assert.equal((await screen.findByLabelText("Livingで話す")).textContent, "Everyone");
  });

  it("does not open DM history for a non-owner following a private link", async () => {
    window.location.hash = "#/dm/ivy";
    const house = new FakeHouse();
    house.direct(directSpeech(IVY, "Private reply"), { heard: false });
    await open(house);
    await screen.findByText("この DM は開けません。");
    assert.equal(screen.queryByText("Private reply"), null);
    assert.equal(screen.queryByLabelText("Ivy への DM"), null);
    assert.equal(screen.queryByRole("button", { name: "家から離す" }), null);
  });

  it("leaves an incoming DM unread without showing its text when dismissed", async () => {
    const house = new FakeHouse();
    house.house = withAwayIvy(house);
    await open(house);
    await act(async () => {
      house.direct(directSpeech(IVY, "Private reply"));
      house.floor({ ...house.house, unread: { ...house.house.unread, dms: { ivy: 1 } } });
    });
    assert.equal(screen.queryByText("Private reply"), null);
    fireEvent.click(screen.getByRole("button", { name: "あとで" }));
    assert.ok(screen.getByRole("link", { name: "Ivy との DM を開く（まだ読んでいない発言 1 件）" }));
    assert.deepEqual(house.reads, []);
  });

  it("does not mark replies read or report the DM in front behind a confirmation", async () => {
    focused = true;
    mock.getter(document, "visibilityState", () => "visible");
    const house = new FakeHouse();
    const contact: HouseDirectAvailability = { agent_id: IVY.id, send: "ready", connected: true, sleeping: false, resident: true, paused: false };
    house.house.direct = [contact];
    await open(house);
    await act(async () => pointerClick(ivyDirect()));
    await act(async () => pointerClick(screen.getByRole("button", { name: "家から離す" })));
    await screen.findByRole("alertdialog");
    await act(async () => house.direct(directSpeech(IVY, "While covered")));
    assert.deepEqual(house.views.at(-1)?.conversation, null);
    assert.deepEqual(house.reads, []);
  });

  it("withdraws the stop confirmation if another device brings the resident home", async () => {
    const house = new FakeHouse();
    house.house = { ...withAwayIvy(house), away: [], direct: [detachedIvy] };
    await open(house);
    fireEvent.click(screen.getByRole("button", { name: "DM" }));
    fireEvent.click(ivyDirect());
    fireEvent.click(await screen.findByRole("button", { name: "停止" }));
    await screen.findByRole("alertdialog");
    const returned: HouseDirectAvailability = { ...detachedIvy, resident: true };
    await act(async () => house.floor({ ...house.house, direct: [returned], away: [IVY] }));
    assert.equal(screen.queryByRole("alertdialog"), null);
    assert.ok(screen.getByRole("button", { name: "家から離す" }));
  });

  it("keeps an unconfirmed send visible across stop and never retries on resume", async () => {
    const house = new FakeHouse();
    house.house = { ...withAwayIvy(house), away: [], direct: [detachedIvy] };
    await open(house);
    fireEvent.click(screen.getByRole("button", { name: "DM" }));
    fireEvent.click(ivyDirect());
    await screen.findByLabelText("Ivy への DM");
    const delivery = house.hold("say");
    await say("Only once", "Ivy への DM");
    const stopped: HouseDirectAvailability = { ...detachedIvy, paused: true };
    await act(async () => {
      house.floor({ ...house.house, direct: [stopped] });
      delivery.lose();
    });
    const unsent = await screen.findByRole("group", { name: "送れたか確かめられなかった発言" });
    assert.ok(within(unsent).getByText("Only once"));
    assert.equal(screen.queryByLabelText("Ivy への DM"), null);
    await act(async () => house.floor({ ...house.house, direct: [detachedIvy] }));
    await screen.findByLabelText("Ivy への DM");
    assert.equal(house.sentDirect.length, 1);
  });

  it("opens an away resident's direct conversation without entering or reopening the stream", async () => {
    const house = new FakeHouse();
    house.house = withAwayIvy(house);
    house.direct(directSpeech(IVY, "I am out"), { heard: false });
    await open(house);
    fireEvent.click(ivyDirect());

    await screen.findByText("I am out");
    await say("Can you see this?", "Ivy への DM");
    assert.deepEqual(house.sentDirect, [{ agent: IVY.id, message: { text: "Can you see this?" }, connection: "c-1" }]);
    assert.deepEqual(house.writes, ["POST /api/dms/ivy/say"]);
    assert.equal(house.sources.length, 1);
  });

  it("replaces the direct badge only when the house sends a new count", async () => {
    const house = new FakeHouse();
    const floor = withAwayIvy(house);
    house.house = { ...floor, unread: { ...floor.unread, dms: { ivy: 2 }, badge: 2 } };
    await open(house);
    await act(async () => house.direct(directSpeech(IVY, "A reply")));

    const label = "Ivy との DM を開く（まだ読んでいない発言 2 件）";
    fireEvent.click(screen.getByRole("link", { name: label }));
    await screen.findByText("A reply");
    fireEvent.click(screen.getByRole("button", { name: "DM を閉じる" }));
    assert.ok(screen.getByRole("link", { name: label }));
    await act(async () => house.floor({ ...floor, unread: { ...floor.unread, dms: { ivy: 0 } } }));
    assert.ok(ivyDirect());
  });

  it("reports a displayed direct reply only when the document is both visible and focused", async () => {
    const house = new FakeHouse();
    house.house = withAwayIvy(house);
    const reply = directSpeech(IVY, "Read with focus");
    house.direct(reply, { heard: false });
    let visibility: DocumentVisibilityState = "visible";
    mock.getter(document, "visibilityState", () => visibility);
    await open(house);
    fireEvent.click(ivyDirect());
    await screen.findByText(reply.text);
    assert.deepEqual(house.reads, []);

    visibility = "hidden";
    focused = true;
    await act(async () => fireEvent.focus(window));
    assert.deepEqual(house.reads, []);

    visibility = "visible";
    await act(async () => fireEvent(document, new Event("visibilitychange")));
    assert.deepEqual(house.reads, [{ path: "/api/dms/ivy/read", through: reply.id }]);
  });

  it("reports a direct conversation only while visible and focused and clears it on blur", async () => {
    viewport(390);
    let visibility: DocumentVisibilityState = "hidden";
    mock.getter(document, "visibilityState", () => visibility);
    focused = true;
    const house = new FakeHouse();
    house.house = withAwayIvy(house);
    await open(house);
    await act(async () => pointerClick(ivyDirect()));
    assert.deepEqual(house.views, []);

    visibility = "visible";
    await act(async () => fireEvent(document, new Event("visibilitychange")));
    assert.deepEqual(house.views, [{ connection: "c-1", conversation: { kind: "dm", agent_id: "ivy" } }]);

    focused = false;
    await act(async () => fireEvent.blur(window));
    assert.deepEqual(house.views.at(-1), { connection: "c-1", conversation: null });
  });

  it("reports the outing while it is in front", async () => {
    focused = true;
    mock.getter(document, "visibilityState", () => "visible");
    const house = new FakeHouse();
    outWithIvy(house);
    await open(house);
    await act(async () => fireEvent.keyDown(window, { key: "Tab" }));
    assert.deepEqual(house.views.at(-1), { connection: "c-1", conversation: { kind: "outing" } });
  });

  it("clears an idle conversation after two minutes and reports it again on the next input", async (t) => {
    t.mock.timers.enable({ apis: ["Date", "setTimeout", "setInterval"] });
    viewport(390);
    focused = true;
    mock.getter(document, "visibilityState", () => "visible");
    const house = await open();
    await act(async () => pointerClick(screen.getByRole("button", { name: "Livingの会話を開く" })));
    const shown = { connection: "c-1", conversation: { kind: "room", room_id: "living" } };
    assert.deepEqual(house.views.at(-1), shown);

    await act(async () => t.mock.timers.tick(5_000));
    fireEvent.keyDown(window, { key: "Tab" });
    await act(async () => t.mock.timers.tick(119_999));
    assert.deepEqual(house.views.at(-1), shown);
    await act(async () => t.mock.timers.tick(1));
    assert.deepEqual(house.views.at(-1), { connection: "c-1", conversation: null });

    const reports = house.views.length;
    await act(async () => t.mock.timers.tick(15_000));
    assert.equal(house.views.length, reports);
    await act(async () => fireEvent.wheel(window));
    assert.deepEqual(house.views.at(-1), shown);
  });

  it("does not clear a conversation until the earlier foreground report has settled", async () => {
    viewport(390);
    focused = true;
    mock.getter(document, "visibilityState", () => "visible");
    const house = await open();
    const first = house.hold("view");
    await act(async () => pointerClick(screen.getByRole("button", { name: "Livingの会話を開く" })));
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "間取りに戻る" })));
    assert.deepEqual(house.views, [{ connection: "c-1", conversation: { kind: "room", room_id: "living" } }]);
    await act(async () => first.give());
    assert.deepEqual(house.views.at(-1), { connection: "c-1", conversation: null });
  });

  it("sends the current conversation again on a new connection and clears it when closed", async () => {
    viewport(390);
    focused = true;
    mock.getter(document, "visibilityState", () => "visible");
    const house = await open();
    await act(async () => pointerClick(screen.getByRole("button", { name: "Livingの会話を開く" })));
    await act(async () => { house.drop(); house.ready(); });
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "間取りに戻る" })));
    assert.deepEqual(house.views, [
      { connection: "c-1", conversation: { kind: "room", room_id: "living" } },
      { connection: "c-2", conversation: { kind: "room", room_id: "living" } },
      { connection: "c-2", conversation: null },
    ]);
  });

  it("does not mark a room through the newest page until the reconnect gap is filled", async () => {
    viewport(390);
    focused = true;
    const house = new FakeHouse();
    house.pageSize = 1;
    const first = speech(LIVING, IVY, "Before the gap");
    house.happen(first, { heard: false });
    render(<App fetch={house.fetch} open={house.open} wait={() => new Promise(() => {})} />);
    await act(async () => house.ready());
    assert.equal(house.reads.length, 0);
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Livingの会話を開く" })));
    assert.equal(house.reads.at(-1)?.through, first.id);

    const last = speech(LIVING, IVY, "After the gap");
    await act(async () => {
      house.drop();
      house.happen(last, { heard: false });
      house.olderPagesFail = true;
      house.ready();
    });
    assert.ok(screen.getByText("After the gap"));
    assert.equal(house.reads.at(-1)?.through, first.id);

    await act(async () => {
      house.drop();
      house.olderPagesFail = false;
      house.ready();
    });
    assert.equal(house.reads.at(-1)?.through, last.id);
  });

  it("submits only one stop request when confirmation is pressed twice before the dialog closes", async () => {
    const house = new FakeHouse();
    house.house = { ...withAwayIvy(house), away: [], direct: [detachedIvy] };
    window.location.hash = "#/dm/ivy";
    await open(house);
    fireEvent.click(screen.getByRole("button", { name: "停止" }));
    const confirm = screen.getByRole("button", { name: "Ivy を停止する" });
    await act(async () => {
      pointerClick(confirm);
      pointerClick(confirm);
    });
    assert.deepEqual(house.writes, ["PUT /api/agents/ivy/pause"]);
  });

  it("only reports a stop as complete when the house confirms it", async () => {
    const house = new FakeHouse();
    house.house = { ...withAwayIvy(house), away: [], direct: [detachedIvy] };
    window.location.hash = "#/dm/ivy";
    await open(house);
    fireEvent.click(screen.getByRole("button", { name: "停止" }));
    assert.deepEqual(house.writes, []);
    await act(async () => pointerClick(screen.getByRole("button", { name: "Ivy を停止する" })));
    assert.deepEqual(house.writes, ["PUT /api/agents/ivy/pause"]);
    assert.ok(screen.getByText("停止を依頼中"));
    assert.equal(screen.queryByText("止まっています"), null);
    fireEvent.click(screen.getByRole("button", { name: "DM 一覧に戻る" }));
    await act(async () => house.floor({ ...house.house, direct: [{ ...detachedIvy, paused: true }] }));
    fireEvent.click(ivyDirect());
    assert.ok(screen.getByText("止まっています"));
  });

  it("offers neither a return nor delivery on waking while a sleeping contact is stopped", async () => {
    const house = new FakeHouse();
    house.house = { ...withAwayIvy(house), away: [], direct: [{ ...detachedIvy, paused: true, sleeping: true }] };
    window.location.hash = "#/dm/ivy";
    await open(house);
    assert.equal(screen.queryByText(/起きたら届きます/), null);
    assert.equal(screen.queryByRole("button", { name: "家に戻す" }), null);
  });

  it("reports when a requested resume could not be confirmed by the deadline", async (t) => {
    t.mock.timers.enable({ apis: ["Date", "setTimeout"], now: Date.now() });
    const house = new FakeHouse();
    house.house = { ...withAwayIvy(house), away: [], direct: [{ ...detachedIvy, paused: true, sleeping: true }] };
    window.location.hash = "#/dm/ivy";
    await open(house);
    fireEvent.click(screen.getByRole("button", { name: "再開する" }));
    await act(async () => pointerClick(screen.getByRole("button", { name: "Ivy を再開する" })));
    assert.equal(house.writes.at(-1), "DELETE /api/agents/ivy/pause");
    assert.ok(screen.getByText("再開を依頼中"));
    await act(async () => t.mock.timers.tick(30_000));
    assert.ok(screen.getByText("再開したか確認できませんでした。"));
  });

  it("keeps the return guard for five seconds past the stop deadline even after a quick resume", async (t) => {
    t.mock.timers.enable({ apis: ["Date", "setTimeout"], now: Date.now() });
    const house = new FakeHouse();
    house.house = { ...withAwayIvy(house), away: [], direct: [detachedIvy] };
    window.location.hash = "#/dm/ivy";
    await open(house);
    fireEvent.click(screen.getByRole("button", { name: "停止" }));
    await act(async () => pointerClick(screen.getByRole("button", { name: "Ivy を停止する" })));
    await act(async () => house.floor({ ...house.house, direct: [{ ...detachedIvy, paused: true }] }));
    fireEvent.click(screen.getByRole("button", { name: "再開する" }));
    await act(async () => pointerClick(screen.getByRole("button", { name: "Ivy を再開する" })));
    await act(async () => house.floor({ ...house.house, direct: [detachedIvy] }));
    // The house holds the return for five more seconds after the request itself expires.
    await act(async () => t.mock.timers.tick(30_000));
    assert.ok(screen.getByText(/停止依頼の期限/));
    const back = screen.getByRole("button", { name: "家に戻す" });
    assert.equal(back.getAttribute("aria-disabled"), "true");
    await act(async () => t.mock.timers.tick(5_000));
    assert.notEqual(back.getAttribute("aria-disabled"), "true");
  });

  it("shows why the house refused to pause an agent falling asleep", async () => {
    const house = new FakeHouse();
    house.house = { ...withAwayIvy(house), away: [], direct: [{ ...detachedIvy, sleeping: true }] };
    window.location.hash = "#/dm/ivy";
    house.refusals.pause = "agent-falling-asleep";
    await open(house);
    fireEvent.click(screen.getByRole("button", { name: "停止" }));
    await act(async () => pointerClick(screen.getByRole("button", { name: "Ivy を停止する" })));
    assert.ok(screen.getByText("記憶を整理している間は停止できません。"));
    assert.ok(screen.getByLabelText("Ivy への DM"));
  });

  it("sets a refused direct message aside if the agent paused before it arrived", async () => {
    const house = new FakeHouse();
    house.house = withAwayIvy(house);
    await open(house);
    fireEvent.click(ivyDirect());
    house.refusals.say = "agent-paused";
    await say("Just missed you", "Ivy への DM");

    const unsent = await screen.findByRole("group", { name: "送れなかった発言" });
    within(unsent).getByText("Just missed you");
    within(unsent).getByText("相手が止まっています。");
    assert.deepEqual(house.sentDirect, []);
  });

  it("explains why an older deployment cannot receive a direct message", async () => {
    const house = new FakeHouse();
    house.house = withAwayIvy(house, { send: "deployment-unsupported" });
    await open(house);
    fireEvent.click(ivyDirect());

    await screen.findByText("相手の配置はまだ DM に対応していません。");
    const dm = within(screen.getByRole("region", { name: "Ivy との DM" }));
    assert.equal(dm.getByRole("button", { name: "送信" }).getAttribute("aria-disabled"), "true");
  });

  it("tells a resident restarting on purpose from one the house lost", async () => {
    const house = new FakeHouse();
    const down = { connected: false, status: null };
    house.house = {
      ...house.house,
      rooms: [
        { ...house.house.rooms[0]!, occupants: [{ ...IVY, ...down, restarting: true }, { ...LEE, connected: true, person_status: { sleep: null, note: null } }] },
        { ...house.house.rooms[1]!, occupants: [{ ...FERN, ...down, restarting: false }] },
      ],
    };
    await open(house);
    assert.ok(within(screen.getByRole("article", { name: "Living" })).getAllByText("再起動中").length > 0);
    assert.equal(within(screen.getByRole("article", { name: "Living" })).queryByText("つながっていない"), null);
    assert.ok(within(screen.getByRole("article", { name: "Bath" })).getAllByText("つながっていない").length > 0);
  });

  it("offers to queue direct messages while a supported resident is disconnected", async () => {
    const house = new FakeHouse();
    house.house = withAwayIvy(house, { connected: false });
    await open(house);
    fireEvent.click(ivyDirect());

    await screen.findByText("相手はつながっていません。発言は届け待ちになります。");
    await say("Read it later", "Ivy への DM");
    assert.deepEqual(house.sentDirect[0]?.message, { text: "Read it later" });
  });

  it("shows the sleeping notice only inside the direct conversation", async () => {
    const house = new FakeHouse();
    house.house = withAwayIvy(house, { sleeping: true });
    await open(house);
    assert.equal(screen.queryByText("寝ています。起きたら届きます"), null);
    fireEvent.click(ivyDirect());
    await screen.findByText("寝ています。起きたら届きます");
  });

  it("updates the original direct message when the house reports an expired delivery", async () => {
    const house = new FakeHouse();
    house.house = withAwayIvy(house);
    const pending = { ...directSpeech(IVY, "Did it reach you?", LEE), delivery_status: "pending" } as const;
    house.direct(pending, { heard: false });
    await open(house);
    fireEvent.click(ivyDirect());

    await screen.findByText("Did it reach you?");
    assert.equal(screen.queryByText("配信期限切れ"), null);
    await act(async () => house.direct({ ...pending, delivery_status: "expired" }));
    await screen.findByText("配信期限切れ");
    assert.equal(screen.getAllByText("Did it reach you?").length, 1);
  });

  it("catches up expired deliveries on older loaded pages after the stream reconnects", async () => {
    const house = new FakeHouse();
    house.pageSize = 1;
    house.house = withAwayIvy(house);
    const pending = { ...directSpeech(IVY, "Wait until morning", LEE), delivery_status: "pending" } as const;
    house.direct(pending, { heard: false });
    house.direct(directSpeech(IVY, "A newer reply"), { heard: false });
    await open(house);
    fireEvent.click(ivyDirect());
    fireEvent.click(await screen.findByRole("button", { name: "前の会話を読む" }));
    await screen.findByText("Wait until morning");

    await act(async () => {
      house.drop();
      house.direct({ ...pending, delivery_status: "expired" }, { heard: false });
      house.ready();
    });
    await screen.findByText("配信期限切れ");
  });

  it("links to personal pages only at valid HTTPS URLs", async () => {
    const house = new FakeHouse();
    house.house = { ...withAwayIvy(house), away: [{ ...IVY, personal_url: "https://ivy.example.com/" }, { ...FERN, personal_url: "http://fern.example.com/" }] };
    await open(house);
    assert.equal(screen.getByRole("link", { name: "Ivy の個人ページ（別のタブで開く）" }).getAttribute("href"), "https://ivy.example.com/");
    assert.equal(screen.queryByRole("link", { name: /Fern.*個人ページ/ }), null);
    assert.equal(screen.getByRole("link", { name: "Ivy の個人ページ（別のタブで開く）" }).getAttribute("rel"), "noreferrer");
    assert.equal(screen.queryByRole("link", { name: /活動の記録/ }), null);
  });

  it("still shows a former resident's picture in room history without offering a resident profile", async () => {
    const house = new FakeHouse();
    const agent = { ...IVY, avatar_url: "https://example.com/ivy.webp" };
    const contact: HouseDirectAvailability = { agent_id: IVY.id, agent, resident: false, paused: false, send: "ready", connected: true, sleeping: false };
    house.house = { ...withAwayIvy(house), away: [], direct: [contact] };
    house.happen(speech(LIVING, IVY, "See you later"), { heard: false });
    await open(house);
    await within(myRoom()).findByText("See you later");
    assert.ok(myRoom().querySelector('img[src="https://example.com/ivy.webp"]'));
    assert.equal(within(myRoom()).queryByRole("button", { name: "Ivy のプロフィールを開く" }), null);
  });

  it("repeats the speaker's name and time only after a gap of at least five minutes since the previous speech", async () => {
    const house = new FakeHouse();
    for (const time of ["12:00:01", "12:05:00", "12:09:00", "12:14:00"]) {
      const occurred_at = new Date(`2026-11-27T${time}`).toISOString();
      house.happen({ ...speech(LIVING, IVY, `Message at ${time}`), occurred_at }, { heard: false });
    }
    await open(house);
    const log = within(await within(myRoom()).findByRole("log"));
    const headers = log.getAllByText(/^(Ivy|\d{2}:\d{2})$/).map((node) => node.textContent);
    assert.deepEqual(headers, ["Ivy", "12:00", "Ivy", "12:14"]);
  });

  it("shows a different avatar when the speaker's expression changes and falls back to neutral", async () => {
    const house = new FakeHouse();
    const resident = { ...IVY, avatar_urls: { happy: "https://example.com/happy.webp", neutral: "https://example.com/neutral.webp" } };
    house.house = { ...withAwayIvy(house), away: [resident] };
    house.direct({ ...directSpeech(IVY, "Good news"), expression: "happy" }, { heard: false });
    house.direct({ ...directSpeech(IVY, "Let me think"), expression: "thinking" }, { heard: false });
    await open(house);
    fireEvent.click(ivyDirect());

    const log = await screen.findByRole("region", { name: "Ivy との DM" });
    await within(log).findByText("Let me think");
    const pictures = [...log.querySelectorAll(".speech-who img")].map((image) => image.getAttribute("src"));
    assert.deepEqual(pictures, ["https://example.com/happy.webp", "https://example.com/neutral.webp"]);
  });

  it("blocks a non-image attachment until removed, then lets the user send just the text", async () => {
    const house = await open();
    const picker = screen.getByLabelText("画像・PDF を添付する");
    await act(async () => fireEvent.change(picker, { target: { files: [new File(["not a picture"], "letter.png", { type: "image/png" })] } }));
    await screen.findByText(/PNG・JPEG・GIF・WebP の画像と PDF だけ/);
    await say("hello");
    assert.deepEqual(house.writes, []);

    fireEvent.click(screen.getByRole("button", { name: "letter.png を外す" }));
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "送信" })));
    assert.deepEqual(house.said[0]?.speech, { text: "hello" });
  });

  it("lets the owner send the remaining four valid images after removing an attachment", async () => {
    const house = await open();
    const png = Uint8Array.of(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a);
    const files = [new File(["not an image"], "broken.png"), ...[1, 2, 3, 4].map((n) => new File([png], `${n}.png`))];
    await act(async () => fireEvent.change(screen.getByLabelText("画像・PDF を添付する"), { target: { files } }));
    await screen.findByText("画像は 4 枚までです。");

    fireEvent.click(screen.getByRole("button", { name: "broken.png を外す" }));
    await say("Four photos");
    await waitFor(() => assert.deepEqual(house.said[0]?.speech.images?.map(({ name }) => name), ["1.png", "2.png", "3.png", "4.png"]));
  });

  // ADR-0101
  it("shows a PDF in speech as a download link, not a picture", async () => {
    const house = new FakeHouse();
    house.house = withAwayIvy(house);
    house.direct({ ...directSpeech(IVY, "The plan"), images: [{ id: "p-1", name: "plan.pdf", mime_type: "application/pdf", size: 9 }] }, { heard: false });
    await open(house);
    fireEvent.click(ivyDirect());
    const log = await screen.findByRole("region", { name: "Ivy との DM" });
    const link = await within(log).findByRole("link", { name: "plan.pdf をダウンロードする" });
    assert.equal(link.getAttribute("href"), "/api/images/p-1");
    assert.equal(link.getAttribute("download"), "plan.pdf");
    assert.equal(log.querySelector(".speech-image"), null);
  });

  // ADR-0101
  it("sends a PDF like an image, without a preview", async () => {
    const house = await open();
    const pdf = new File([new TextEncoder().encode("%PDF-1.7\n")], "plan.pdf");
    await act(async () => fireEvent.change(screen.getByLabelText("画像・PDF を添付する"), { target: { files: [pdf] } }));
    await screen.findByRole("button", { name: "plan.pdf を外す" });
    assert.equal(document.querySelector(".speak-attachment img"), null);
    await say("The plan");
    await waitFor(() => assert.deepEqual(house.said[0]?.speech.images?.map(({ name }) => name), ["plan.pdf"]));
  });

  it("blocks another send and shows progress until an image send finishes", async () => {
    const house = await open();
    const answer = house.hold("say");
    const png = Uint8Array.of(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a);
    await act(async () => fireEvent.change(screen.getByLabelText("画像・PDF を添付する"), { target: { files: [new File([png], "photo.png")] } }));
    await say("First message");
    await screen.findByText("送っています…（画像 1 枚）");
    await waitFor(() => assert.equal(house.said.length, 1));
    await say("Next message");
    const send = screen.getByRole("button", { name: "送信" });
    assert.equal(send.getAttribute("aria-disabled"), "true");
    assert.equal(screen.getByLabelText("Livingで話す").textContent, "Next message");
    assert.equal(house.said.length, 1);

    await act(async () => answer.give());
    assert.equal(screen.queryByText("送っています…（画像 1 枚）"), null);
    assert.notEqual(send.getAttribute("aria-disabled"), "true");
  });

  // ADR-0115, 10: looking in is not entering. No one is told, and no one's turn starts.
  it("shows a room's record when it is looked into, and enters nothing", async () => {
    const house = new FakeHouse();
    house.happen(speech(BATH, FERN, "warm in here"), { heard: false });
    await open(house);

    fireEvent.click(screen.getByRole("button", { name: "Bathを覗く" }));

    const peeked = screen.getByRole("region", { name: "覗いている部屋" });
    await within(peeked).findByText("warm in here");
    assert.equal(house.sources.length, 1);
    assert.deepEqual(house.writes, []);
  });

  // ADR-0115, 2: a full room is not entered; the screen does not offer what the house would refuse.
  it("offers no way into a room that is full", async () => {
    viewport(390);
    await open();
    assert.equal(screen.queryByRole("button", { name: "Bathに入る" }), null);
    assert.ok(screen.getByText("満員で入れません"));
  });

  it("names companions left out when your entry fills the room", async () => {
    const house = new FakeHouse();
    const away = house.withLeeIn(undefined);
    house.house = {
      ...away,
      rooms: away.rooms.map((room) => ({ ...room, occupants: [] })),
      away: [...away.away, IVY, FERN],
      direct: [{ agent_id: IVY.id, resident: true, paused: false, send: "ready", sleeping: false, connected: true, outing: true }],
      location_sharing: { sender: null, outing: { location: null, companions: [IVY.id] } },
    };
    house.enterResponse = {
      ...house.withLeeIn(BATH.id),
      away: [IVY, FERN],
      direct: [{ agent_id: IVY.id, resident: true, paused: false, send: "ready", sleeping: false, connected: true }],
      location_sharing: { sender: null, outing: null },
    };
    await open(house);
    fireEvent.click(screen.getByRole("button", { name: "Bathを覗く" }));
    fireEvent.click(screen.getByRole("button", { name: "ここに入る" }));
    await screen.findByText("Bathは満員だったので、Ivy は一緒に入れず、出かけたままです。");
  });

  it("says so when a room filled up before the person got in", async () => {
    const house = new FakeHouse();
    house.house = house.withLeeIn(undefined);
    house.filled.add("living");
    await open(house);

    fireEvent.click(screen.getByRole("button", { name: "Livingを覗く" }));
    fireEvent.click(screen.getByRole("button", { name: "ここに入る" }));

    const chosen = window.location.hash;
    await screen.findByText("Livingは満員で入れませんでした。");
    assert.equal(window.location.hash, chosen);

    fireEvent.click(screen.getByRole("button", { name: "間取りに戻る" }));

    assert.equal(window.location.hash, "#/");
  });

  // ADR-0115, 4: a sleeper is never reached, also not after waking, and the speaker is told so.
  it("says under a speech whom it did not reach", async () => {
    const house = new FakeHouse();
    house.notDelivered = [IVY];
    await open(house);

    await say("anyone awake?");

    await within(myRoom()).findByText("Ivy は寝ているので届いていません。起きた後にも届きません。");
  });

  it("sends a speech with the connection of the stream that is open", async () => {
    const house = new FakeHouse();
    render(<App fetch={house.fetch} open={house.open} wait={async () => {}} />);
    let connection!: string;
    await act(async () => {
      house.ready();
      house.drop();
      connection = house.ready();
    });

    await say("hello");

    assert.deepEqual(house.said, [{ room: "living", speech: { text: "hello" }, connection }]);
  });

  // docs/house/agents.md, 話す: a speech with no answer may be recorded, so it is never sent again by itself,
  // and never as part of what is written next.
  it("keeps a speech with no answer apart from what is written next, and sends it only once", async () => {
    const house = new FakeHouse();
    await open(house);
    const answer = house.hold("say");
    await say("did you hear?");

    const field = screen.getByLabelText("Livingで話す");
    await act(async () => {
      field.textContent = "and another thing";
      fireEvent.input(field);
    });
    await act(async () => {
      answer.lose();
    });

    const unsent = await within(myRoom()).findByRole("group", { name: "送れたか確かめられなかった発言" });
    assert.ok(within(unsent).getByText("did you hear?"));
    assert.equal(field.textContent, "and another thing");
    assert.equal(house.said.length, 1);
  });

  it("resends to the remaining addressee only after the person chooses to omit one who left", async () => {
    const house = new FakeHouse();
    const [living, bath] = house.house.rooms;
    const emptyBath = { ...bath!, occupants: [] };
    house.house = { ...house.house, rooms: [{ ...living!, occupants: [...living!.occupants, awake(FERN)] }, emptyBath] };
    await open(house);
    const address = screen.getByRole("button", { name: "@ 宛先" });
    for (const name of [/Ivy/, /Fern/]) {
      fireEvent.click(address);
      fireEvent.click(await screen.findByRole("menuitem", { name }));
    }
    const answer = house.hold("say");
    await say("did you hear?");
    await act(async () => answer.lose());
    assert.deepEqual(house.said[0]?.speech, { text: "did you hear?", to: [IVY.id, FERN.id] });

    const withoutIvy = { ...living!, occupants: [awake(FERN), { ...house.house.you, connected: true }] };
    await act(async () => house.floor({ ...house.house, rooms: [withoutIvy, emptyBath], away: [IVY] }));

    const unsent = within(myRoom()).getByRole("group", { name: "送れたか確かめられなかった発言" });
    assert.ok(within(unsent).getByText("@Ivy"));
    assert.equal(within(unsent).queryByRole("button", { name: "もう一度送る" }), null);
    assert.equal(house.said.length, 1);
    fireEvent.click(within(unsent).getByRole("button", { name: "Ivyを宛先から外して送る" }));
    assert.deepEqual(house.said[1]?.speech, { text: "did you hear?", to: [FERN.id] });
  });

  it("opens a speech with no answer only when it is asked to", async () => {
    const house = new FakeHouse();
    await open(house);
    for (const text of ["first", "second"]) {
      const answer = house.hold("say");
      await say(text);
      await act(async () => {
        answer.lose();
      });
    }
    const [first] = await within(myRoom()).findAllByRole("group", { name: "送れたか確かめられなかった発言" });

    fireEvent.click(within(first!).getByRole("button", { name: "全文を開く" }));
    fireEvent.click(within(first!).getByRole("button", { name: "捨てる" }));

    const second = within(myRoom()).getByRole("group", { name: "送れたか確かめられなかった発言" });
    assert.ok(within(second).getByText("second"));
    assert.ok(within(second).getByRole("button", { name: "全文を開く" }));
  });

  // Entering is asked for and comes true later. What the person chose to look at since is theirs.
  it("leaves a room that was looked into after entering another was asked for on the screen", async () => {
    const house = new FakeHouse();
    house.house = house.withLeeIn(undefined);
    await open(house);
    const answer = house.hold("enter");
    fireEvent.click(screen.getByRole("button", { name: "Livingを覗く" }));
    fireEvent.click(screen.getByRole("button", { name: "ここに入る" }));
    fireEvent.click(screen.getByRole("button", { name: "Bathを覗く" }));

    await act(async () => {
      house.floor(house.withLeeIn(LIVING.id));
      answer.give();
    });

    assert.ok(screen.getByRole("region", { name: "覗いている部屋" }));
    assert.equal(window.location.hash, "#/peek/bath");
  });

  it("stays where the browser's back button took the person while entering a room was on its way", async () => {
    const house = new FakeHouse();
    house.house = house.withLeeIn(undefined);
    await open(house);
    fireEvent.click(screen.getByRole("button", { name: "Livingを覗く" }));
    const answer = house.hold("enter");
    fireEvent.click(await screen.findByRole("button", { name: "ここに入る" }));

    await act(async () => {
      window.history.replaceState(null, "", "#/");
      window.dispatchEvent(new HashChangeEvent("hashchange"));
    });
    await act(async () => {
      answer.give();
    });
    await screen.findByLabelText("Livingで話す");

    assert.equal(window.location.hash, "#/");
  });

  it("keeps the selected conversation readable while the floor has not confirmed entry", async () => {
    viewport(390);
    const house = new FakeHouse();
    const beforeEntry = house.withLeeIn(undefined);
    house.house = beforeEntry;
    house.happen(speech(LIVING, IVY, "hello from the living room"), { heard: false });
    await open(house);
    const answer = house.hold("enter");

    fireEvent.click(screen.getByRole("button", { name: "Livingに入る" }));
    const heading = await within(readOnlyRoom()).findByRole("heading", { name: "Living" });
    assert.equal(document.activeElement, heading);
    await within(readOnlyRoom()).findByText("hello from the living room");
    await act(async () => {
      house.floor(beforeEntry);
      answer.give();
    });

    assert.equal(window.location.hash, "#/talk/living");
    assert.ok(within(readOnlyRoom()).getByText("hello from the living room"));
    assert.ok(within(readOnlyRoom()).getByText("入室を確認しています。"));
    assert.equal(screen.queryByLabelText("Livingで話す"), null);
    assert.equal(document.activeElement, heading);

    await act(async () => house.floor(house.withLeeIn(LIVING.id)));
    assert.ok(screen.getByLabelText("Livingで話す"));
    assert.equal(document.activeElement, heading);
    await act(async () => house.floor(beforeEntry));
    assert.ok(within(readOnlyRoom()).getByText("この部屋に入室すると発言できます。"));
  });

  it("keeps focus on the earlier history when entry fails", async () => {
    viewport(390);
    const house = new FakeHouse();
    house.house = house.withLeeIn(undefined);
    house.pageSize = 1;
    house.happen(speech(LIVING, IVY, "the first page"), { heard: false });
    house.happen(speech(LIVING, IVY, "the newest page"), { heard: false });
    await open(house);
    house.refusals.enter = "unavailable";
    const letEntryFail = house.stall("enter");
    fireEvent.click(screen.getByRole("button", { name: "Livingに入る" }));
    const older = await within(readOnlyRoom()).findByRole("button", { name: "前の会話を読む" });
    older.focus();

    await act(async () => letEntryFail());

    const conversation = within(readOnlyRoom());
    assert.ok(conversation.getByText("Livingに入れたか確かめられませんでした。"));
    assert.ok(conversation.getByText("the newest page"));
    assert.equal(document.activeElement, older);
  });

  it("announces an entry failure in the conversation's existing status region", async () => {
    const house = new FakeHouse();
    house.house = house.withLeeIn(undefined);
    await open(house);
    house.refusals.enter = "unavailable";
    const letEntryFail = house.stall("enter");
    fireEvent.click(screen.getByRole("button", { name: "Livingを覗く" }));
    fireEvent.click(screen.getByRole("button", { name: "ここに入る" }));
    const conversation = within(readOnlyRoom());
    const confirming = conversation.getByText("入室を確認しています。");
    const status = conversation.getAllByRole("status").find((region) => region.contains(confirming));
    assert.ok(status);

    await act(async () => letEntryFail());

    assert.ok(conversation.getAllByRole("status").includes(status));
    assert.ok(within(status).getByText("Livingに入れたか確かめられませんでした。"));
  });

  it("names the unread count in the current room's button while a PC shows another conversation", async () => {
    viewport(1400);
    window.location.hash = "#/talk/bath";
    const house = await open();
    assert.ok(within(readOnlyRoom()).getByRole("heading", { name: "Bath" }));

    await act(async () => house.floor({ ...house.house, unread: { rooms: { living: 1, bath: 0 }, dms: {}, badge: 0 } }));

    const tile = screen.getByRole("article", { name: "Living" });
    const button = within(tile).getByRole("button", { name: "Livingの会話を開く（まだ読んでいない発言 1 件）" });
    assert.ok(within(button).getByText("1"));
  });

  it("lets the skip link focus a peek instead of the current room on a phone", async () => {
    viewport(390);
    await open();
    fireEvent.click(screen.getByRole("button", { name: "Bathを覗く" }));
    const peeked = screen.getByRole("region", { name: "覗いている部屋" });

    fireEvent.click(screen.getByRole("link", { name: "会話へ移動" }));

    assert.equal(document.activeElement, within(peeked).getByRole("heading", { name: /^Bath/ }));
  });

  it("lets the skip link focus the strip that opens the conversation on a phone", async () => {
    viewport(390);
    await open();

    fireEvent.click(screen.getByRole("link", { name: "会話へ移動" }));

    assert.equal(document.activeElement, screen.getByRole("button", { name: "Livingの会話を開く" }));
  });

  it("names the unread count in the strip that opens the conversation on a phone", async () => {
    viewport(390);
    const house = await open();

    await act(async () => house.floor({ ...house.house, unread: { rooms: { living: 1, bath: 0 }, dms: {}, badge: 0 } }));

    assert.ok(screen.getByRole("button", { name: "Livingの会話を開く（まだ読んでいない発言 1 件）" }));
  });

  it("lets a PC switch from a selected read-only conversation to the current room", async () => {
    window.location.hash = "#/talk/bath";
    await open();
    const reading = screen.getByRole("region", { name: "読み取り専用の会話" });
    assert.ok(within(reading).getByRole("heading", { name: "Bath" }));

    const current = screen.getByRole("article", { name: "Living" });
    fireEvent.click(within(current).getByRole("button", { name: "Livingの会話を開く" }));

    assert.ok(await screen.findByLabelText("Livingで話す"));
  });

  // The decision of the review of 2026-11-27: what is written is the room's it was written in.
  it("leaves what was written in a room there when the person moves to another", async () => {
    const house = await open();
    const field = screen.getByLabelText("Livingで話す");
    await act(async () => {
      field.textContent = "only for the living room";
      fireEvent.input(field);
    });

    await act(async () => {
      house.floor(house.withLeeIn("bath"));
    });
    assert.equal((await screen.findByLabelText("Bathで話す")).textContent, "");

    await act(async () => {
      house.floor(house.withLeeIn("living"));
    });
    assert.equal((await screen.findByLabelText("Livingで話す")).textContent, "only for the living room");
  });

  // ADR-0115, 2: nothing is said while the line is down, and nothing is kept to send later.
  it("lets nothing be written while the line is down, and says why", async () => {
    const house = await open();

    await act(async () => {
      house.drop();
    });

    assert.equal(screen.getByLabelText("Livingで話す").getAttribute("contenteditable"), "false");
    assert.ok(within(myRoom()).getByText("接続が切れました。つなぎ直しています。"));
  });

  it("has no field to speak in for one who is in no room", async () => {
    const house = new FakeHouse();
    house.house = house.withLeeIn(undefined);
    await open(house);

    assert.ok(within(myRoom()).getByText("いまはどの部屋にもいません"));
    assert.equal(screen.queryByLabelText(/で話す$/), null);
  });

  // The decision of 2026-11-27: there is no picture of a sleeper; the same picture is marked, and words say so.
  it("draws a sleeping resident with their own picture and says until when they sleep", async () => {
    const house = new FakeHouse();
    const [living, bath] = house.house.rooms;
    const sleeper = { ...asleep(IVY, "2026-11-28T07:30:00+09:00"), avatar_url: "https://ivy.example.com/neutral.png" };
    house.house = { ...house.house, rooms: [{ ...living!, occupants: [sleeper, { ...house.house.you, connected: true }] }, bath!] };
    await open(house);

    const tile = screen.getByRole("article", { name: "Living" });
    assert.equal(tile.querySelector("img")?.getAttribute("src"), "https://ivy.example.com/neutral.png");
    assert.ok(within(tile).getByText(/^寝ている・\d{1,2}:30 に起きる$/));
  });
});
