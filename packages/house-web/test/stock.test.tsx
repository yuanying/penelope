import assert from "node:assert/strict";
import { afterEach, beforeEach, it } from "node:test";

import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import type { HouseOwnerStock, HouseOwnerStockPicture } from "@penelope/contract";

import { App } from "../src/ui/App.tsx";
import { FakeHouse, IVY, LIVING, speech } from "./fake-house.ts";

const revision = "a".repeat(40);
const peace = { id: "peace", name: "ピース" };
const image = { id: "image", width: 90, height: 140 };
const picture: HouseOwnerStockPicture = {
  id: "picture", outfit_id: "knit", face: "sad", pose: peace, slot: "named", used: false,
  created_at: "2026-12-01T00:00:00Z", size: 80,
  full_only: false, images: { full: image, knee: { ...image, id: "knee" }, bust: { ...image, id: "bust" } },
};
const stock: HouseOwnerStock = {
  status: { avatar_revision: revision, outfit_id: "knit", mood_face: "happy" },
  catalog: {
    avatar_revision: revision, outfits: [{ id: "knit", name: "白いニット" }, { id: "coat", name: "明日のコート" }],
    poses: [{ ...peace, named: true, full_only: false }, { id: "wave", name: "手を振る", named: false, full_only: false }],
  },
  pictures: [picture], orders: [], ordering: "ready", stock_full: false, size: 80, max_size: 800,
  drawer: { state: "idle", avatar_revision: revision, mood_face: "happy", targets: { current_mood: 1, other_moods: 0, named: 1 }, items: [] },
};

const viewport = (width: number, height: number) => {
  (window as unknown as { happyDOM: { setViewport: (size: { width: number; height: number }) => void } }).happyDOM.setViewport({ width, height });
};
beforeEach(() => viewport(1400, 900));
afterEach(() => { cleanup(); window.location.hash = ""; });

async function profile(answer: typeof fetch, owner = true) {
  const house = new FakeHouse();
  if (owner) house.house.direct = [{ agent_id: "ivy", resident: true, paused: false, send: "in-room", sleeping: false, connected: true }];
  render(<App open={house.open} fetch={(path, init) => String(path).includes("/stock") || String(path).startsWith("/api/camera/") ? answer(path, init) : house.fetch(path, init)} />);
  await act(async () => { house.ready(); });
  fireEvent.click(within(screen.getByRole("article", { name: "Living" })).getByRole("button", { name: "Ivy のプロフィールを開く" }));
  return within(screen.getByRole("complementary", { name: "Ivy のプロフィール" }));
}

async function openStock(answer: typeof fetch = async () => Response.json(stock)) {
  const view = await profile(answer);
  fireEvent.click(view.getByRole("button", { name: "立ち絵の在庫" }));
  await screen.findByRole("heading", { name: "白いニット" });
}

it("offers standing stock only on the owner's profile view", async () => {
  const view = await profile(async () => Response.json(stock), false);
  assert.equal(view.queryByRole("button", { name: "立ち絵の在庫" }), null);
});

it("returns to sign-in when a stock read rejects the owner's session", async () => {
  const view = await profile(async () => new Response(null, { status: 401 }));
  fireEvent.click(view.getByRole("button", { name: "立ち絵の在庫" }));
  await screen.findByRole("link", { name: "GitHub でログイン" });
});

it("does not mark a reply read until the stock sheet no longer covers the conversation", async (t) => {
  viewport(390, 844);
  t.mock.method(document, "hasFocus", () => true);
  window.location.hash = "#/talk/living";
  const house = new FakeHouse();
  house.house.direct = [{ agent_id: IVY.id, resident: true, paused: false, send: "in-room", sleeping: false, connected: true }];
  render(<App open={house.open} fetch={(path, init) => String(path).endsWith("/stock") ? Promise.resolve(Response.json(stock)) : house.fetch(path, init)} />);
  await act(async () => { house.ready(); });
  const room = within(screen.getByRole("region", { name: "自分のいる部屋" }));
  fireEvent.click(room.getByRole("button", { name: "Ivy のプロフィールを開く" }));
  fireEvent.click(screen.getByRole("button", { name: "立ち絵の在庫" }));
  await screen.findByRole("dialog", { name: "立ち絵の在庫" });
  const reply = speech(LIVING, IVY, "Do not read through the sheet");
  await act(async () => house.happen(reply));
  assert.deepEqual(house.reads, []);

  await act(async () => fireEvent.click(screen.getByRole("button", { name: "在庫を閉じる" })));
  assert.deepEqual(house.reads, [{ path: "/api/rooms/living/read", through: reply.id }]);
});

it("shows a named pose as missing when its only picture has another face", async () => {
  await openStock();
  const missing = within(screen.getByRole("region", { name: "足りない枠" }));
  assert.ok(missing.getByRole("button", { name: "ピース・うれしいを注文" }));
});

it("keeps the outfit and the order form open after an order for tomorrow's clothes", async () => {
  await openStock(async (_url, init) => {
    if (init?.method === "POST") {
      assert.deepEqual(JSON.parse(String(init.body)), { outfit_id: "coat", face: "happy", count: 1 });
      return Response.json({}, { status: 201 });
    }
    return Response.json(stock);
  });
  fireEvent.click(screen.getByRole("button", { name: /明日のコート/ }));
  fireEvent.click(screen.getByRole("button", { name: "うれしいを注文" }));
  fireEvent.click(screen.getByRole("button", { name: "1 枚を注文する" }));
  await screen.findByText("1 枚の注文を受け付けました。");
  assert.ok(screen.getByRole("heading", { name: "明日のコート" }));
  assert.equal((screen.getByLabelText("注文する服") as HTMLSelectElement).value, "coat");
});

it("polls for updated pictures only while the panel is open", async (t) => {
  t.mock.timers.enable({ apis: ["setInterval"] });
  let read = 0;
  await openStock(async () => Response.json({ ...stock, pictures: ++read === 1 ? [] : [picture] }));
  assert.ok(screen.getByText("この服の絵はまだありません。"));
  await act(async () => { t.mock.timers.tick(5_000); });
  assert.equal(screen.queryByText("この服の絵はまだありません。"), null);
  fireEvent.click(screen.getByRole("button", { name: "在庫を閉じる" }));
  await act(async () => { t.mock.timers.tick(5_000); });
  assert.equal(read, 2);
});

it("reads the order list again rather than resending when the order response is lost", async () => {
  const writes: string[] = [];
  await openStock(async (_path, init) => {
    if (init?.method === "POST") {
      writes.push(String(init.body));
      throw new TypeError("network");
    }
    const orders = writes.length ? [{ id: "order", outfit_id: "knit", face: "happy", count: 1, remaining: 1, created_at: "2026-12-01T00:00:00Z" }] : [];
    return Response.json({ ...stock, orders });
  });
  fireEvent.click(screen.getByRole("button", { name: "＋ 注文する" }));
  fireEvent.click(screen.getByRole("button", { name: "1 枚を注文する" }));
  await screen.findByText("注文 1 件 ・ 残り 1 枚");
  assert.equal(writes.length, 1);
});

it("discards all framings, recording the framing selected at confirmation", async () => {
  let discarded = false;
  await openStock(async (url, init) => {
    if (init?.method === "DELETE") {
      assert.equal(url, "/api/camera/pictures/picture?framing=bust");
      discarded = true;
      return new Response(null, { status: 204 });
    }
    return Response.json({ ...stock, pictures: discarded ? [] : stock.pictures });
  });
  fireEvent.click(screen.getByRole("button", { name: "絵一覧" }));
  fireEvent.click(screen.getByRole("button", { name: "ピース・悲しいの絵を見る（未使用）" }));
  fireEvent.click(screen.getByRole("button", { name: "膝から上" }));
  fireEvent.click(screen.getByRole("button", { name: "この絵を捨てる" }));
  fireEvent.click(screen.getByRole("button", { name: "バストアップ" }));
  fireEvent.click(screen.getByRole("button", { name: "バストアップを見て捨てる" }));
  await screen.findByText("この服の絵はまだありません。");
});
