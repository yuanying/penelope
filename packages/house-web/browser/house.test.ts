// What only a browser and the real house can tell: where the focus goes,
// how the rooms are laid out at each width, how a long record scrolls, and
// what the house makes of a screen that is closed and opened again. happy-dom
// (test/) lays nothing out and stands on a stand-in for the house.
//
// It opens the built screen (dist/) in Chromium over the made-up house
// (dev/house.ts), whose server is the real one. It needs a Chromium, so
// `make test` never runs it: `make test-browser CHROMIUM=<path to chrome>`.
import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";
import { after, before, describe, it, type TestContext } from "node:test";

import { type Browser, chromium, type Locator, type Page } from "playwright-core";

import type { HouseConversationDelivery, HouseConversationSyncResult, HousePersonView, HouseSync } from "@penelope/contract";

import { board, laundry } from "../dev/widgets.ts";
import { EVENING_BEHIND_MS, type FakeHouse, type FakeHouseOptions, playEvening, startFakeHouse } from "../dev/house.ts";

const executablePath = process.env.CHROMIUM;
if (!executablePath) throw new Error("set CHROMIUM to the path of a Chromium or Chrome");

const dist = path.join(import.meta.dirname, "../dist");
const PC = { width: 1400, height: 800 };
const PHONE = { width: 390, height: 844 };

let browser: Browser;
before(async () => {
  browser = await chromium.launch({ executablePath, args: ["--no-sandbox", "--disable-crash-reporter", "--no-zygote"] });
});
after(() => browser.close());

/** The evening of dev/house.ts: Penelope and sleeping Aki in the living room, Myao in the bath, which holds one. */
async function evening(t: TestContext, options: { long?: boolean } & Pick<FakeHouseOptions, "onDelivery"> = {}): Promise<FakeHouse> {
  const house = await startFakeHouse({ webDir: dist, behindMs: EVENING_BEHIND_MS, onDelivery: options.onDelivery });
  t.after(() => house.close());
  await playEvening(house, options);
  return house;
}

/** A browser of its own, signed in, with the floor on the screen. */
async function open(t: TestContext, house: FakeHouse, viewport: { width: number; height: number }, as = "lee", prepare?: (page: Page) => Promise<unknown>): Promise<Page> {
  const phone = viewport.width < 768;
  const context = await browser.newContext({ viewport, hasTouch: phone, isMobile: phone });
  // Before the house: a page left open would go on asking a house that is gone.
  t.after(() => context.close());
  const page = await context.newPage();
  await prepare?.(page);
  await page.goto(`${house.origin}/auth/github/start?as=${as}`);
  await page.getByRole("article", { name: "居間", exact: true }).waitFor();
  return page;
}

async function enterFromWideFloor(page: Page, room: string) {
  await page.getByRole("button", { name: `${room}を覗く` }).click();
  await page.getByRole("button", { name: `${room}に入る` }).click();
}

const field = (page: Page, room: string) => page.getByLabel(`${room}で話す`, { exact: true });
const focused = (page: Page) => page.evaluate(() => document.activeElement?.getAttribute("aria-label") ?? document.activeElement?.textContent ?? "");

const RED_PIXEL = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGP438AAAAQBAYDFKhhdAAAAAElFTkSuQmCC";

async function outfitHouse(t: TestContext) {
  const house = await startFakeHouse({ webDir: dist });
  t.after(() => house.close());
  await house.agent("penelope").enter("living");
  return house;
}

async function syncOutfit(house: FakeHouse, status: HouseSync["status"], outfit_changes?: HouseSync["outfit_changes"]) {
  const response = await fetch(`${house.origin}/v1/agent/sync`, {
    method: "POST",
    headers: { "x-dev-agent": "penelope", "content-type": "application/json" },
    body: JSON.stringify({ protocol: 5, status, outfit_changes } satisfies HouseSync),
  });
  assert.equal(response.status, 200);
  const result = await response.json() as HouseConversationSyncResult;
  assert.ok(result.outfit_context);
  return result.outfit_context;
}

const knit = { id: "knit", name: "白いニット" };
const suit = { id: "suit", name: "黒のパンツスーツ" };
const outfitStatus = {
  paused: false,
  mood: "今日は公園に行くのが楽しみ",
  mood_face: "happy",
  sleepiness: 20,
  sleep: { state: "awake" },
  outfit: knit,
  avatar_revision: "ab".repeat(20),
  wardrobe_view: null,
} as const;

async function readFromTop(record: Locator): Promise<void> {
  await record.evaluate((element) => new Promise<void>((resolve) => {
    element.addEventListener("scrollend", () => resolve(), { once: true });
    element.scrollTop = 0;
  }));
}

async function assertAtEnd(record: Locator): Promise<void> {
  const distance = await record.evaluate(async (element) => {
    await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    return element.scrollHeight - element.scrollTop - element.clientHeight;
  });
  assert.ok(distance < 2, `the record stopped ${distance}px from the end`);
}

describe("the house's screen in a browser", () => {
  it("docks widgets only on wide screens and returns drawer focus to the room entry", { timeout: 12_000 }, async t => {
    const house = await evening(t);
    await house.agent("penelope").putWidget("living", "board", {
      title: "Board", components: [{ id: "root", component: "Text", text: "Notes" }],
    });
    const page = await open(t, house, PC);
    await enterFromWideFloor(page, "居間");
    await page.getByRole("complementary", { name: "居間の置きもの" }).getByText("Notes").waitFor();
    for (const width of [1100, 390]) {
      await page.setViewportSize({ width, height: 800 });
      const entry = page.getByRole("button", { name: /^置きもの/ });
      await entry.click();
      const drawer = page.getByRole("dialog", { name: "居間の置きもの" });
      await drawer.getByText("Notes").waitFor();
      const box = (await drawer.boundingBox())!;
      assert.ok(Math.abs(box.width - (width === 390 ? width : 460)) < 1, `drawer width: ${box.width}px at ${width}px`);
      await page.keyboard.press("Escape");
      await drawer.waitFor({ state: "hidden" });
      await page.waitForFunction(() => document.activeElement?.textContent?.startsWith("置きもの"));
    }
  });

  it("keeps keyboard focus on the widget button after its patch redraws the board", { timeout: 12_000 }, async t => {
    const house = await evening(t);
    await house.agent("penelope").putWidget("living", "laundry", laundry);
    const page = await open(t, house, PC);
    await enterFromWideFloor(page, "居間");
    const board = page.getByRole("article", { name: laundry.title });
    await board.getByRole("button", { name: "手伝う" }).press("Enter");
    await board.getByText("Lee", { exact: true }).waitFor();
    await board.getByRole("button", { name: "手伝う" }).and(page.locator(":focus")).waitFor();
  });

  it("does not silently send an unfinished optional widget date as empty", { timeout: 12_000 }, async t => {
    const house = await evening(t);
    await house.agent("penelope").putWidget("living", "board", board);
    const page = await open(t, house, PC);
    await enterFromWideFloor(page, "居間");
    const requests: string[] = [];
    page.on("request", request => { if (request.url().endsWith("/board/actions")) requests.push(request.url()); });
    await page.getByRole("textbox", { name: /伝言/ }).fill("相談です");
    const day = page.getByLabel("希望日");
    await day.press("2");
    await page.getByRole("button", { name: "作者に送る" }).click();
    await page.getByText("日付を最後まで入れるか、消してください。").waitFor({ timeout: 2000 });
    assert.deepEqual(requests, []);
  });

  it("keeps the cursor in a widget draft while a data update redraws the list", { timeout: 12_000 }, async t => {
    const house = await evening(t);
    await house.agent("penelope").putWidget("living", "board", board);
    const page = await open(t, house, PC);
    await enterFromWideFloor(page, "居間");
    const note = page.getByRole("textbox", { name: /伝言/ });
    await note.fill("明日です");
    await note.press("ArrowLeft");
    await note.press("ArrowLeft");
    const response = await fetch(`${house.origin}/v1/agent/rooms/living/widgets/board/data`, {
      method: "POST", headers: { "x-dev-agent": "penelope", "content-type": "application/json" },
      body: JSON.stringify({ rev: 1, ops: [{ op: "append", path: "/notes", value: { from: "Ivy", text: "New note" } }] }),
    });
    assert.equal(response.status, 200);
    await page.getByText(/Ivy.*New note/).waitFor();
    await page.keyboard.insertText("の朝");
    assert.equal(await note.inputValue(), "明日の朝です");
  });

  it("keeps a long widget unseen when a neighbor changes mid-read", { timeout: 12_000 }, async t => {
    const house = await evening(t);
    await house.agent("penelope").putWidget("living", "board", {
      title: "Board", components: [{ id: "root", component: "Text", text: "Line\n".repeat(80) }],
    });
    const tea = (text: string) => house.agent("aki").putWidget("living", "tea", {
      title: "Tea", components: [{ id: "root", component: "Text", text }],
    });
    await tea("Green");
    const page = await open(t, house, PC);
    await enterFromWideFloor(page, "居間");
    const panel = page.getByRole("complementary", { name: "居間の置きもの" });
    await panel.getByText(/Line/).waitFor();
    await panel.locator(".widget-stack").evaluate(el => new Promise<void>(resolve => {
      el.addEventListener("scrollend", () => resolve(), { once: true });
      el.scrollTop = 600;
    }));
    for (const text of ["Oolong", "Black", "Mint"]) {
      await tea(text);
      await panel.getByText(text).waitFor();
    }
    const changed = await page.evaluate(async () => {
      await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
      return (await (await fetch("/api/rooms/living/widgets")).json()).widgets[0].changed;
    });
    assert.equal(changed, true);
  });

  it("waits for a widget image before marking the visible end seen", { timeout: 12_000 }, async t => {
    const house = await evening(t);
    await house.agent("penelope").putWidget("living", "map", {
      title: "Garden", components: [{ id: "root", component: "Image", asset: "plan", alt: "North" }],
      images: { plan: "R0lGODdhAwACAIEAAP8AAAAAAAAAAAAAACwAAAAAAwACAAAIBgABCBwYEAA7" },
    });
    const page = await open(t, house, PC);
    let release!: () => void;
    const gate = new Promise<void>(resolve => { release = resolve; });
    await page.route("**/api/widget-images/*", async route => { await gate; await route.continue(); });
    const seen = page.waitForResponse(response => response.url().endsWith("/map/seen"));
    await enterFromWideFloor(page, "居間");
    const map = page.getByRole("article", { name: "Garden" });
    await map.getByText("North").waitFor();
    const before = await map.boundingBox();
    const changed = await page.evaluate(async () => (await (await fetch("/api/rooms/living/widgets")).json()).widgets[0].changed);
    release();
    assert.equal(changed, true);
    assert.equal((await seen).status(), 204);
    assert.deepEqual(await map.boundingBox(), before);
  });

  it("clears the change mark on a seen widget when the list refreshes", { timeout: 12_000 }, async t => {
    const house = await evening(t);
    await house.agent("penelope").putWidget("living", "board", {
      title: "Board", components: [{ id: "root", component: "Text", text: "Notes" }],
    });
    const page = await open(t, house, PC);
    const seen = page.waitForResponse(response => response.url().endsWith("/board/seen"));
    await enterFromWideFloor(page, "居間");
    await seen;
    const board = page.getByRole("article", { name: "Board" });
    await board.getByText("前回から変更").waitFor();
    await house.agent("aki").putWidget("living", "tea", {
      title: "Tea", components: [{ id: "root", component: "Text", text: "Green" }],
    });
    await page.getByRole("article", { name: "Tea" }).waitFor();
    assert.equal(await board.getByText("前回から変更").count(), 0);
  });

  it("retries a failed widget renderer download without reloading the conversation", { timeout: 12_000 }, async t => {
    const house = await evening(t);
    const page = await open(t, house, PC);
    await enterFromWideFloor(page, "居間");
    await page.setViewportSize({ width: 1100, height: 800 });
    await page.route("**/WidgetContent-*.js", route => route.abort(), { times: 1 });
    await house.agent("penelope").putWidget("living", "board", {
      title: "Board", components: [{ id: "root", component: "Text", text: "Notes" }],
    });
    await page.getByRole("button", { name: /^置きもの/ }).click();
    const board = page.getByRole("article", { name: "Board" });
    await board.getByRole("button", { name: "再試行" }).click({ timeout: 3000 });
    await board.getByText("Notes").waitFor();
  });

  it("leaves a long widget changed until its rendered end enters the viewport", { timeout: 12_000 }, async t => {
    const house = await evening(t);
    await house.agent("penelope").putWidget("living", "board", {
      title: "Board", components: [{ id: "root", component: "Text", text: "Line\n".repeat(80) + "End" }],
    });
    const page = await open(t, house, PC);
    await enterFromWideFloor(page, "居間");
    const panel = page.getByRole("complementary", { name: "居間の置きもの" });
    await panel.getByText(/Line/).waitFor();
    const changed = () => page.evaluate(async () => (await (await fetch("/api/rooms/living/widgets")).json()).widgets[0].changed);
    assert.equal(await changed(), true);
    const seen = page.waitForResponse(response => response.url().endsWith("/board/seen"));
    await panel.getByRole("button", { name: /^Board / }).focus();
    await page.keyboard.press("End");
    assert.equal((await seen).status(), 204);
    assert.equal(await changed(), false);
  });

  it("returns from the desk to the same peek and addressed draft with the cursor in the conversation", { timeout: 12_000 }, async (t) => {
    const house = await evening(t);
    const page = await open(t, house, PC);
    await enterFromWideFloor(page, "居間");
    await page.getByRole("button", { name: "なつみの部屋を覗く" }).click();
    await field(page, "居間").click();
    await page.keyboard.type("@ぺね");
    await page.getByRole("option", { name: /ペネロペ/ }).waitFor();
    await page.keyboard.press("Enter");
    await page.keyboard.type("ただいま");
    await page.getByRole("button", { name: "承認の窓口" }).click();
    assert.equal(await page.locator(".room-peek").isVisible(), false);
    await page.getByRole("button", { name: "窓口を閉じる" }).click();
    assert.equal(await focused(page), "居間で話す");
    assert.equal(await page.locator(".room-peek").isVisible(), true);
    assert.match(page.url(), /#\/peek\/natsumi-room$/);
    await page.keyboard.press("Enter");
    await page.getByText("@ペネロペ ただいま", { exact: true }).waitFor();
  });

  it("returns focus to the profile when its last approval was answered in the drawer", { timeout: 10_000 }, async (t) => {
    const house = await evening(t);
    await house.agent("aki").ask("mail");
    const page = await open(t, house, { width: 1100, height: 800 });
    await page.getByRole("article", { name: "居間", exact: true }).getByRole("button", { name: "アキのプロフィールを開く" }).click();
    await page.getByRole("button", { name: /窓口で見る/ }).click();
    assert.equal(await page.locator("dialog[open]").count(), 1);
    await page.getByRole("button", { name: /週末のお知らせ/ }).click();
    await page.getByRole("radio", { name: "断る" }).check();
    await page.getByRole("button", { name: "アキの依頼を断る" }).click();
    await page.getByText("断りました", { exact: true }).waitFor();
    await page.keyboard.press("Escape");
    const profile = page.getByRole("dialog", { name: "アキのプロフィール" });
    await profile.waitFor();
    assert.equal(await profile.evaluate((element) => element.contains(document.activeElement)), true);
  });

  it("keeps Escape in the wide desk while an answer is in flight", { timeout: 10_000 }, async (t) => {
    const house = await evening(t);
    await house.agent("aki").ask("mail");
    const page = await open(t, house, PC);
    let release!: () => void;
    const hold = new Promise<void>((resolve) => (release = resolve));
    await page.route("**/approvals/*/answer", async (route) => {
      await hold;
      await route.continue();
    });
    await page.getByRole("article", { name: "居間", exact: true }).getByRole("button", { name: "アキのプロフィールを開く" }).click();
    await page.getByRole("button", { name: /窓口で見る/ }).click();
    await page.getByRole("button", { name: /週末のお知らせ/ }).click();
    await page.getByRole("radio", { name: "断る" }).check();
    try {
      await page.getByRole("button", { name: "アキの依頼を断る" }).click();
      await page.getByText("回答を送っています…").waitFor();
      await page.keyboard.press("Escape");
      assert.ok(await page.getByRole("complementary", { name: "アキのプロフィール" }).isVisible());
    } finally {
      release();
    }
  });

  it("separates approval and activity on a small peek face", { timeout: 10_000 }, async (t) => {
    const house = await evening(t);
    await house.agent("natsumi").sync({ mood: null, sleepiness: 10, sleep: { state: "awake" }, activity: "thinking" });
    await house.agent("natsumi").ask("calendar");
    const page = await open(t, house, PC);
    await page.getByRole("button", { name: "なつみの部屋を覗く" }).click();
    const strip = page.locator(".room-strip");
    const mark = await strip.getByText("承").boundingBox();
    const busy = await strip.locator(".resident-busy").boundingBox();
    assert.ok(mark && busy && mark.x + mark.width <= busy.x);
  });

  it("shows the relay result for the answered request, leaving the second request marked", { timeout: 12_000 }, async (t) => {
    const house = await evening(t);
    const page = await open(t, house, PHONE);
    await house.agent("natsumi").ask("calendar");
    await house.agent("natsumi").ask("failure");
    await page.getByRole("button", { name: /承認待ち 2 件/ }).click();
    await page.getByRole("button", { name: /星を見る会/ }).click();
    await page.getByRole("radio", { name: "いつも許す" }).check();
    await page.getByRole("checkbox").check();
    await page.getByRole("button", { name: /いつも許す.*ほかの住人/ }).click();
    await page.getByText("実行成功", { exact: true }).waitFor();
    await page.getByRole("button", { name: "窓口を閉じる" }).click();
    await page.getByRole("button", { name: /承認待ち 1 件/ }).waitFor();
    assert.ok(await page.getByRole("button", { name: "なつみのプロフィールを開く" }).getByText("承").first().isVisible());
  });

  it("places a companion below the owner in the phone's away group", { timeout: 10_000 }, async (t) => {
    const house = await startFakeHouse({ webDir: dist });
    t.after(() => house.close());
    await house.agent("sayaka").sync();
    const page = await open(t, house, PHONE);
    await page.getByRole("button", { name: "さやかのプロフィールを開く" }).click();
    await page.getByRole("button", { name: "一緒に出かける" }).click();
    await page.getByRole("button", { name: "さやかを一緒から外す" }).waitFor();
    await page.getByRole("button", { name: "プロフィールを閉じる" }).click();

    const away = page.getByRole("article", { name: "出かけている" });
    const owner = await away.getByRole("button", { name: "Lee のプロフィールを開く" }).boundingBox();
    const companion = await away.getByRole("list", { name: "Lee と一緒にいる" }).getByRole("button", { name: "さやかのプロフィールを開く" }).boundingBox();
    assert.ok(owner && companion);
    assert.ok(companion.y >= owner.y + owner.height && companion.x > owner.x);
  });
  it("docks the resident profile to the right on wide screens and overlays it on smaller screens", { timeout: 10_000 }, async (t) => {
    const house = await evening(t);
    const page = await open(t, house, PC);
    await page.getByRole("article", { name: "居間", exact: true }).getByRole("button", { name: "ペネロペのプロフィールを開く" }).click();
    const profile = page.getByRole("complementary", { name: "ペネロペのプロフィール" });
    const room = page.getByRole("region", { name: "自分のいる部屋" });
    const docked = (await profile.boundingBox())!;
    const conversation = (await room.boundingBox())!;
    assert.equal(docked.x + docked.width, PC.width);
    assert.equal(docked.width, 360);
    assert.equal(conversation.x + conversation.width, docked.x);

    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.setViewportSize({ width: 1024, height: PC.height });
    const drawer = page.getByRole("dialog", { name: "ペネロペのプロフィール" });
    await drawer.waitFor();
    const drawn = (await drawer.boundingBox())!;
    assert.equal(drawn.x + drawn.width, 1024);
    assert.equal(drawn.width, 360);
    assert.equal(drawn.height, PC.height);

    await page.setViewportSize(PHONE);
    assert.deepEqual(await drawer.boundingBox(), { x: 0, y: 0, ...PHONE });
  });

  async function openStock(t: TestContext, viewport: { width: number; height: number }, scene = "shortage") {
    const house = await startFakeHouse({ webDir: dist, withStockScenes: true });
    t.after(() => house.close());
    await house.agent("natsumi").enter("living");
    const page = await open(t, house, viewport);
    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.goto(`${house.origin}/__dev/stock/${scene}`);
    await page.getByRole("article", { name: "居間", exact: true })
      .getByRole("button", { name: "なつみのプロフィールを開く" }).click();
    await page.getByRole("button", { name: "立ち絵の在庫" }).click();
    return page;
  }

  it("does not reopen stock behind the desk when the window narrows", { timeout: 10_000 }, async (t) => {
    const page = await openStock(t, PC);
    await page.getByRole("button", { name: "承認の窓口" }).click();
    await page.setViewportSize({ width: 1100, height: 800 });
    await page.getByRole("dialog", { name: "承認の窓口" }).waitFor();
    await page.mouse.click(100, 300);
    await page.getByRole("dialog", { name: "承認の窓口" }).waitFor({ state: "hidden" });
    assert.equal(await page.locator("dialog[open]").count(), 0);
  });

  it("keeps at least 340px for the conversation beside the stock on a wide PC", async (t) => {
    const page = await openStock(t, { width: 1200, height: 800 });
    await page.getByRole("complementary", { name: "立ち絵の在庫" }).waitFor();
    const room = await page.getByRole("region", { name: "自分のいる部屋" }).boundingBox();
    assert.ok(room && room.width >= 340, `conversation width: ${room?.width}px`);
  });

  it("keeps the stock drawer open when Escape belongs to editing", { timeout: 10_000 }, async (t) => {
    const page = await openStock(t, PHONE);
    const drawer = page.getByRole("dialog", { name: "立ち絵の在庫" });
    const search = drawer.getByRole("searchbox", { name: "服を探す" });
    await search.fill("黒");
    await search.press("Escape");
    assert.ok(await drawer.isVisible());

    const heading = drawer.getByRole("heading", { name: "立ち絵の在庫" });
    await heading.focus();
    await heading.dispatchEvent("keydown", { key: "Escape", keyCode: 229, bubbles: true, cancelable: true });
    assert.ok(await drawer.isVisible());
  });

  it("dismisses only the cancellation confirmation on Escape", { timeout: 10_000 }, async (t) => {
    const page = await openStock(t, PC, "working");
    const panel = page.getByRole("complementary", { name: "立ち絵の在庫" });
    await panel.getByText(/^描く順/).click();
    const cancel = panel.getByRole("button", { name: /^黒のジャケット.*の残りを取り消す$/ });
    await cancel.click();
    await panel.getByRole("button", { name: "やめる" }).press("Escape");
    await cancel.waitFor();
  });

  it("returns focus to the picture after closing its comparison", { timeout: 10_000 }, async (t) => {
    const page = await openStock(t, PHONE);
    const drawer = page.getByRole("dialog", { name: "立ち絵の在庫" });
    await drawer.getByRole("button", { name: "絵一覧" }).click();
    const picture = drawer.getByRole("button", { name: "手を振る・うれしいの絵を見る（未使用）" });
    await picture.click();
    const comparison = page.getByRole("dialog", { name: "手を振る ・ うれしい" });
    await comparison.getByRole("button", { name: "閉じる" }).press("Escape");
    assert.equal(await focused(page), "手を振る・うれしいの絵を見る（未使用）");
  });

  it("shows an outfit change already in the room's history", { timeout: 10_000 }, async (t) => {
    const house = await outfitHouse(t);
    const context = await syncOutfit(house, outfitStatus);
    await syncOutfit(house, { ...outfitStatus, outfit: suit }, [{
      id: randomUUID(), occurred_at: new Date(house.now()).toISOString(), outfit: suit, context,
    }]);

    const page = await open(t, house, PC);
    await enterFromWideFloor(page, "居間");
    const conversation = page.getByRole("region", { name: "自分のいる部屋" });
    await conversation.getByText("ペネロペが「黒のパンツスーツ」に着替えました", { exact: true }).waitFor({ timeout: 3_000 });
  });

  it("opens the resident's current outfit from a live change on a phone", { timeout: 10_000 }, async (t) => {
    const house = await outfitHouse(t);
    const context = await syncOutfit(house, outfitStatus);
    await house.agent("penelope").reply({ text: "公園に行こう" });
    const page = await open(t, house, PHONE);
    await page.getByRole("button", { name: "居間に入る" }).click();
    await field(page, "居間").waitFor();
    await page.getByText("公園に行こう", { exact: true }).waitFor();
    await syncOutfit(house, { ...outfitStatus, outfit: suit }, [{
      id: randomUUID(), occurred_at: new Date(house.now()).toISOString(), outfit: suit, context,
    }]);

    const change = page.getByRole("button", { name: /^ペネロペが「黒のパンツスーツ」に着替えました/ });
    await change.click({ timeout: 3_000 });
    const profile = page.getByRole("dialog", { name: "ペネロペのプロフィール" });
    await profile.getByRole("region", { name: "いまの服" }).getByText(suit.name, { exact: true }).waitFor();

    await profile.getByRole("button", { name: "プロフィールを閉じる" }).click();
    await profile.waitFor({ state: "hidden" });
    assert.equal(await field(page, "居間").isVisible(), true);
    assert.equal(await change.evaluate((button) => document.activeElement === button), true);
  });

  it("loads the current outfit's sample in the docked profile", { timeout: 10_000 }, async (t) => {
    const house = await outfitHouse(t);
    const bytes = readFileSync(new URL("../../../assets/avatars/penelope/icons/happy.webp", import.meta.url));
    const sample = createHash("sha256").update(bytes).digest("hex");
    await syncOutfit(house, {
      ...outfitStatus,
      wardrobe_view: { outfit_sample: sample, named_poses: [], source: { figure: sample, outfits: { knit: sample }, poses: {} } },
    });
    const response = await fetch(`${house.origin}/v1/agent/wardrobe/samples/${sample}`, {
      method: "PUT",
      headers: { "x-dev-agent": "penelope", "content-type": "application/json" },
      body: JSON.stringify({ data: bytes.toString("base64") }),
    });
    assert.equal(response.status, 204);

    const page = await open(t, house, PC);
    await page.getByRole("article", { name: "居間", exact: true }).getByRole("button", { name: "ペネロペのプロフィールを開く" }).click();
    const profile = page.getByRole("complementary", { name: "ペネロペのプロフィール" });
    const image = profile.getByRole("img", { name: "白いニットの見本" });
    await image.waitFor({ timeout: 3_000 });
    await page.waitForFunction((alt) => [...document.images].some((img) => img.alt === alt && img.naturalWidth > 0), "白いニットの見本", { timeout: 3_000 });
    assert.equal(await image.isVisible(), true);
  });

  it("opens the devices dialog from the phone profile and returns focus on Escape", { timeout: 10_000 }, async (t) => {
    const house = await evening(t);
    const page = await open(t, house, PHONE);
    await page.getByRole("button", { name: /自分.*のプロフィールを開く/ }).click();
    const trigger = page.getByRole("button", { name: "端末", exact: true });
    await trigger.click();
    const devices = page.getByRole("dialog", { name: "端末" });
    await devices.getByText("登録された端末はありません。").waitFor();
    await page.keyboard.press("Escape");
    await devices.waitFor({ state: "hidden" });
    assert.equal(await trigger.evaluate((button) => document.activeElement === button), true);
  });

  it("attaches an image dropped on the room composer's attach button", { timeout: 10_000 }, async (t) => {
    const house = await evening(t);
    const page = await open(t, house, PC);
    await enterFromWideFloor(page, "居間");
    const attach = page.getByRole("button", { name: "画像・PDF を添付する" });
    await attach.drop({ files: { name: "落とした画像.png", mimeType: "image/png", buffer: Buffer.from(RED_PIXEL, "base64") } });

    await page.getByRole("button", { name: "落とした画像.png を外す" }).waitFor({ timeout: 2_000 });
  });

  it("marks the composer as the drop target only while a file is over it", { timeout: 10_000 }, async (t) => {
    const house = await evening(t);
    const page = await open(t, house, PC);
    await enterFromWideFloor(page, "居間");
    const input = field(page, "居間");
    await input.evaluate((element) => {
      const dataTransfer = new DataTransfer();
      dataTransfer.items.add(new File([""], "画像.png", { type: "image/png" }));
      element.dispatchEvent(new DragEvent("dragover", { bubbles: true, cancelable: true, dataTransfer }));
    });
    const hint = page.getByText("ここに画像・PDF をドロップ", { exact: true });
    await hint.waitFor({ timeout: 2_000 });

    await input.dispatchEvent("dragleave");
    await hint.waitFor({ state: "hidden", timeout: 2_000 });
  });

  it("attaches an image pasted into a direct conversation", { timeout: 10_000 }, async (t) => {
    const house = await evening(t);
    const page = await open(t, house, PC);
    await page.getByRole("link", { name: "さやかとの DM を開く" }).click();
    const input = page.getByLabel("さやかへの DM");
    await input.focus();
    await input.evaluate((element, png) => {
      const clipboardData = new DataTransfer();
      clipboardData.items.add(new File([Uint8Array.from(atob(png), (byte) => byte.charCodeAt(0))], "貼った画像.png", { type: "image/png" }));
      element.dispatchEvent(new ClipboardEvent("paste", { bubbles: true, cancelable: true, clipboardData }));
    }, RED_PIXEL);

    await page.getByRole("button", { name: "貼った画像.png を外す" }).waitFor({ timeout: 2_000 });
  });

  it("explains why a non-image file dropped on a composer cannot be sent", { timeout: 10_000 }, async (t) => {
    const house = await evening(t);
    const page = await open(t, house, PC);
    await page.getByRole("link", { name: "さやかとの DM を開く" }).click();
    await page.getByRole("button", { name: "画像・PDF を添付する" }).drop({
      files: { name: "メモ.txt", mimeType: "text/plain", buffer: Buffer.from("hello") },
    });

    await page.getByText("PNG・JPEG・GIF・WebP の画像と PDF だけ添付できます。", { exact: true }).waitFor({ timeout: 2_000 });
  });

  it("cancels a file drop outside the composer so the browser does not open it", { timeout: 10_000 }, async (t) => {
    const house = await evening(t);
    const page = await open(t, house, PC);
    const cancelled = await page.getByRole("button", { name: "居間を覗く" }).evaluate((element) => {
      const dataTransfer = new DataTransfer();
      dataTransfer.items.add(new File(["hello"], "メモ.txt", { type: "text/plain" }));
      return !element.dispatchEvent(new DragEvent("drop", { bubbles: true, cancelable: true, dataTransfer }));
    });

    assert.ok(cancelled, "the browser's default drop action was not cancelled");
  });

  it("updates a room resident's activity in place", { timeout: 15_000 }, async (t) => {
    const house = await evening(t);
    const penelope = house.agent("penelope");
    const status = house.statusOf("penelope")!;
    const page = await open(t, house, PC);

    await penelope.sync({ ...status, activity: "thinking" });
    await page.getByText("考えています…", { exact: true }).first().waitFor();
    await penelope.sync({ ...status, activity: "idle" });
    await page.getByText("考えています…", { exact: true }).first().waitFor({ state: "hidden" });
  });

  it("shows an away resident's tool activity only in the owner's direct conversation", { timeout: 15_000 }, async (t) => {
    const house = await evening(t);
    const page = await open(t, house, PHONE);
    await house.agent("sayaka").sync({ mood: null, sleepiness: 0, sleep: { state: "awake" }, activity: "tool" });
    assert.equal(await page.getByText(/^調べています…?$/).count(), 0);
    await page.getByRole("link", { name: "さやかとの DM を開く" }).click();
    await page.getByText("調べています", { exact: true }).waitFor();
  });

  it("keeps current thinkers above the composer while reading older room messages", async (t) => {
    const house = await evening(t, { long: true });
    const page = await open(t, house, PC);
    await enterFromWideFloor(page, "居間");
    const composer = field(page, "居間");
    await composer.waitFor();
    const room = page.getByRole("region", { name: "自分のいる部屋" });
    const record = room.locator(".astryx-chat-layout");
    await record.getByText("そのまま寝ちゃいそうだね", { exact: true }).waitFor();
    await assertAtEnd(record);
    await readFromTop(record);

    const awake = { mood: null, sleepiness: 0, sleep: { state: "awake" as const } };
    const penelope = house.agent("penelope");
    await penelope.sync({ ...awake, activity: "thinking" });
    await house.agent("aki").sync({ ...awake, activity: "tool" });
    const thinking = room.getByText("考えています", { exact: true });
    const tool = room.getByText("調べています", { exact: true });
    await thinking.waitFor();
    await tool.waitFor();
    const fieldBox = await composer.boundingBox();
    for (const indicator of [thinking, tool]) {
      const box = await indicator.boundingBox();
      assert.ok(box && fieldBox && box.y >= 0 && box.y + box.height <= fieldBox.y);
    }
    assert.equal(await record.evaluate((node) => node.scrollTop), 0);

    await penelope.sync({ ...awake, activity: "idle" });
    await thinking.waitFor({ state: "hidden" });
    assert.ok(await tool.isVisible());
  });

  it("stops the peek's thinking dots when the reader requests reduced motion", async (t) => {
    const house = await evening(t);
    const page = await open(t, house, PC);
    await page.emulateMedia({ reducedMotion: "no-preference" });
    await page.getByRole("button", { name: "風呂を覗く" }).click();
    const peek = page.getByRole("region", { name: "覗いている部屋" });
    await house.agent("myao").sync({ mood: null, sleepiness: 0, sleep: { state: "awake" }, activity: "thinking" });
    await peek.getByText("考えています", { exact: true }).waitFor();
    const dots = peek.locator(".presence-bubble .busy-dots i");
    const animated = () => dots.evaluateAll((nodes) => nodes.map((dot) => getComputedStyle(dot).animationName !== "none"));
    assert.deepEqual(await animated(), [true, true, true]);

    await page.emulateMedia({ reducedMotion: "reduce" });
    assert.deepEqual(await animated(), [false, false, false]);
  });

  it("renews the foreground lease against the real house while the browser shows a conversation", { timeout: 15_000 }, async (t) => {
    const house = await evening(t);
    const page = await open(t, house, PHONE);
    await page.clock.install();
    await page.bringToFront();
    const view = () => page.waitForResponse((response) => response.url().endsWith("/api/stream/view") && response.request().method() === "PUT");
    const shown = view();
    await page.getByRole("link", { name: "さやかとの DM を開く" }).click();
    const first = await shown;
    const conversation = { kind: "dm", agent_id: "sayaka" };
    assert.equal(first.status(), 204);
    assert.deepEqual(first.request().postDataJSON(), { conversation });

    const refreshed = view();
    await page.clock.fastForward(15_000);
    const renewal = await refreshed;
    assert.equal(renewal.status(), 204);
    assert.deepEqual(renewal.request().postDataJSON(), { conversation });
    assert.equal(renewal.request().headers()["x-house-connection"], first.request().headers()["x-house-connection"]);
  });

  it("clears another login's direct unread badge when the owner reads the reply", { timeout: 15_000 }, async (t) => {
    const house = await evening(t);
    const observer = await open(t, house, PHONE);
    const reader = await open(t, house, PHONE);
    await house.agent("sayaka").dm({ text: "散歩からお知らせ" });
    const unread = "さやかとの DM を開く（まだ読んでいない発言 1 件）";
    await observer.getByRole("link", { name: unread, exact: true }).waitFor();

    await reader.bringToFront();
    await reader.getByRole("link", { name: unread, exact: true }).click();
    await reader.locator(".speech-text").getByText("散歩からお知らせ").waitFor();

    await observer.getByRole("link", { name: "さやかとの DM を開く", exact: true }).waitFor();
  });

  it("keeps an image sent from a phone in the direct history", { timeout: 15_000 }, async (t) => {
    const house = await evening(t);
    const page = await open(t, house, PHONE);
    await page.getByRole("link", { name: "さやかとの DM を開く" }).click();
    await page.getByLabel("画像・PDF を添付する").setInputFiles({ name: "夕焼け.png", mimeType: "image/png", buffer: Buffer.from(RED_PIXEL, "base64") });
    await page.getByLabel("さやかへの DM").fill("今日の夕焼け");
    await page.getByRole("button", { name: "送信" }).click();
    await page.getByRole("button", { name: "夕焼け.png を拡大する" }).waitFor();

    await page.reload();
    const image = page.getByRole("img", { name: "夕焼け.png" });
    await image.scrollIntoViewIfNeeded();
    await image.evaluate((element: HTMLImageElement) => element.decode());
  });

  it("keeps the latest direct reply in view when attachments grow the phone composer", { timeout: 15_000 }, async (t) => {
    const house = await evening(t);
    const sayaka = house.agent("sayaka");
    for (let i = 1; i <= 8; i++) await sayaka.dm({ text: `散歩の話 ${i}\n星がきれいだったよ。\nまた今度、一緒に行こう。` });
    const page = await open(t, house, PHONE);
    await page.getByRole("link", { name: "さやかとの DM を開く" }).click();
    await page.getByText("散歩の話 8", { exact: false }).waitFor();
    const atEnd = () => {
      const record = document.querySelector(".room-talk .astryx-chat-layout")!;
      return record.scrollHeight - record.scrollTop - record.clientHeight < 2;
    };
    await page.waitForFunction(atEnd);

    await page.getByLabel("画像・PDF を添付する").setInputFiles([1, 2, 3, 4].map((n) => ({ name: `写真${n}.png`, mimeType: "image/png", buffer: Buffer.from(RED_PIXEL, "base64") })));
    await page.locator(".speak-attachments img").last().waitFor();
    await page.waitForFunction(atEnd, undefined, { timeout: 2_000 });
  });

  it("keeps the private draft when switching phone tabs between DM and approvals", { timeout: 10_000 }, async (t) => {
    const house = await evening(t);
    const page = await open(t, house, PHONE);
    await page.getByRole("link", { name: "さやかとの DM を開く" }).click();
    const draft = page.getByLabel("さやかへの DM", { exact: true });
    await draft.fill("二人だけの話");
    const bar = page.getByRole("navigation", { name: "自分のメニュー" });
    await bar.getByRole("button", { name: "承認の窓口" }).click();
    await page.getByRole("dialog", { name: "承認の窓口" }).waitFor();
    await bar.getByRole("button", { name: /^DM/ }).click();
    await page.getByRole("dialog", { name: "DM" }).getByRole("link", { name: /さやか/ }).click();
    assert.equal(await draft.innerText(), "二人だけの話");
  });

  it("returns to the linked DM after signing in to the house", { timeout: 10_000 }, async (t) => {
    const house = await evening(t);
    const page = await browser.newPage();
    t.after(() => page.close());
    await page.goto(house.origin + "/#/dm/sayaka");
    await page.getByRole("link", { name: "GitHub でログイン" }).click();
    await page.getByLabel("さやかへの DM").waitFor();
  });

  it("keeps a private draft in the DM when Escape dismisses emoji suggestions", { timeout: 10_000 }, async (t) => {
    const house = await evening(t);
    const page = await open(t, house, PC);
    await page.getByRole("link", { name: "さやかとの DM を開く" }).click();
    const draft = page.getByLabel("さやかへの DM");
    await draft.fill("二人だけの話 :cof");
    const choices = page.getByRole("listbox", { name: "絵文字の候補" });
    await choices.waitFor();
    await draft.press("Escape");
    await choices.waitFor({ state: "hidden" });
    assert.equal(await focused(page), "さやかへの DM");
    assert.equal(await draft.innerText(), "二人だけの話 :cof");
  });

  it("returns focus to the DM entrance, never to a public draft, after Escape", { timeout: 10_000 }, async (t) => {
    const house = await evening(t);
    const page = await open(t, house, PC);
    await enterFromWideFloor(page, "居間");
    await field(page, "居間").fill("みんなへ");
    await page.getByRole("button", { name: "DM", exact: true }).click();
    const panel = page.getByRole("complementary", { name: "DM" });
    await panel.getByRole("link", { name: /さやか/ }).click();
    await page.getByLabel("さやかへの DM").press("Escape");
    await panel.waitFor({ state: "hidden" });
    assert.equal(await focused(page), "DM");
  });

  it("replaces the peek drawer with a profile and restores just the peek on close", { timeout: 10_000 }, async (t) => {
    const house = await evening(t);
    const page = await open(t, house, { width: 1100, height: 800 });
    await page.getByRole("button", { name: "なつみの部屋を覗く" }).click();
    const peek = page.getByRole("dialog", { name: "覗いている部屋" });
    await peek.getByRole("button", { name: "なつみのプロフィールを開く" }).first().click();
    await page.getByRole("dialog", { name: "なつみのプロフィール" }).waitFor();
    assert.equal(await page.locator("dialog[open]").count(), 1);
    await page.keyboard.press("Escape");
    await peek.waitFor();
    assert.equal(await page.locator("dialog[open]").count(), 1);
  });

  it("does not leave a duplicate peek in history after closing a DM", { timeout: 10_000 }, async (t) => {
    const page = await open(t, await evening(t), PC);
    const floor = page.url();
    await page.getByRole("button", { name: "なつみの部屋を覗く" }).click();
    await page.getByRole("link", { name: "さやかとの DM を開く" }).click();
    await page.getByRole("button", { name: "DM を閉じる" }).click();
    await page.waitForURL("**/#/peek/natsumi-room");
    await page.goBack();
    assert.equal(page.url(), floor);
  });

  it("returns focus to the DM entrance after closing a direct conversation on a phone", { timeout: 15_000 }, async (t) => {
    const house = await evening(t);
    const page = await open(t, house, PHONE);
    const link = page.getByRole("link", { name: "さやかとの DM を開く" });
    await link.click();
    await page.getByRole("button", { name: "DM を閉じる" }).click();

    await page.getByRole("dialog", { name: "DM" }).waitFor({ state: "hidden" });
    assert.equal(await focused(page), "DM");
  });

  it("opens an agent's room attachment large without leaving the room record", { timeout: 15_000 }, async (t) => {
    const house = await evening(t);
    const page = await open(t, house, PC);
    await page.getByRole("button", { name: "居間を覗く" }).click();
    await house.agent("penelope").reply({ text: "夕焼けを描いたよ", expression: "happy", images: [{ name: "絵.png", data: RED_PIXEL }] });
    const thumbnail = page.getByRole("button", { name: "絵.png を拡大する" });
    await thumbnail.click();
    const viewer = page.getByRole("dialog", { name: "絵.png" });
    await viewer.getByRole("img", { name: "絵.png" }).evaluate((element: HTMLImageElement) => element.decode());
    await page.keyboard.press("Escape");
    await viewer.waitFor({ state: "hidden" });
    assert.equal(await page.evaluate(() => window.location.hash), "#/peek/living");
  });

  it("renders a direct reply with Markdown blocks that fit a phone", { timeout: 10_000 }, async (t) => {
    const house = await evening(t);
    await house.agent("sayaka").dm({ text: [
      "# 今日の予定", "", "- **散歩**", "", "```", "const longLine = " + "x".repeat(180), "```", "",
      "| 時間 | 行き先 |", "| --- | --- |", `| 夕方 | ${"長い地名 ".repeat(60)}|`,
    ].join("\n") });
    const page = await open(t, house, PHONE);
    await page.getByRole("link", { name: "さやかとの DM を開く" }).click();

    const speech = page.locator(".speech-text", { hasText: "今日の予定" });
    await speech.getByRole("heading", { name: "今日の予定" }).waitFor({ timeout: 2_000 });
    assert.equal(await speech.getByRole("listitem").locator("strong").textContent(), "散歩");
    assert.match((await speech.locator("pre").textContent())!, /const longLine/);
    assert.ok(await speech.getByRole("columnheader", { name: "行き先" }).isVisible());
    assert.ok(await speech.evaluate((element) => {
      const record = element.closest(".room-talk")!;
      return record.scrollWidth <= record.clientWidth;
    }), "the conversation does not scroll sideways");
  });

  it("renders bold text in a room reply but leaves scripts as literal text", { timeout: 10_000 }, async (t) => {
    const house = await evening(t);
    const script = "<script>document.body.dataset.speechScript = 'ran'</script>";
    await house.agent("penelope").reply({ text: `生の HTML: <b>太字</b>\n\n${script}` });
    const page = await open(t, house, PC);
    await page.getByRole("button", { name: "居間を覗く" }).click();

    const speech = page.locator(".speech-text", { hasText: "生の HTML:" });
    await speech.waitFor();
    assert.equal(await speech.locator("b, strong").textContent(), "太字");
    assert.ok((await speech.textContent())!.includes(script));
    assert.equal(await speech.locator("script").count(), 0);
    assert.equal(await page.locator("body").getAttribute("data-speech-script"), null);
  });

  it("shows a Markdown image label without fetching the remote image", { timeout: 10_000 }, async (t) => {
    const house = await evening(t);
    await house.agent("penelope").reply({ text: "![外の写真](https://example.com/remote.png)" });
    const requests: string[] = [];
    const page = await open(t, house, PC, "lee", (page) => page.route("https://example.com/remote.png", async (route) => {
      requests.push(route.request().url());
      await route.abort();
    }));
    await page.getByRole("button", { name: "居間を覗く" }).click();

    await page.getByText("外の写真", { exact: true }).waitFor({ timeout: 2_000 });
    assert.equal(await page.getByRole("img", { name: "外の写真" }).count(), 0);
    assert.deepEqual(requests, []);
  });

  it("opens written and bare web links in a new tab without access to the conversation", { timeout: 10_000 }, async (t) => {
    const house = await evening(t);
    await house.agent("penelope").reply({ text: "[予定表](https://example.com/schedule) と (http://example.com/notes)をどうぞ。" });
    const page = await open(t, house, PC, "lee", (page) => page.context().route(/^https?:\/\/example\.com\//, (route) =>
      route.fulfill({ contentType: "text/plain", body: route.request().headers().referer ?? "no referrer" })));
    await page.getByRole("button", { name: "居間を覗く" }).click();

    for (const [name, href] of [["予定表", "https://example.com/schedule"], ["http://example.com/notes", "http://example.com/notes"]] as const) {
      const link = page.getByRole("link", { name, exact: true });
      await link.waitFor({ timeout: 2_000 });
      assert.equal(await link.getAttribute("href"), href);
      const [tab] = await Promise.all([page.waitForEvent("popup"), link.click()]);
      assert.equal(await tab.locator("body").innerText(), "no referrer");
      assert.equal(await tab.evaluate(() => window.opener), null);
      await tab.close();
    }
  });

  it("does not make non-HTTP destinations into links", { timeout: 10_000 }, async (t) => {
    const house = await evening(t);
    await house.agent("penelope").reply({ text: "[スクリプト](javascript:void(0)) [メール](mailto:lee@example.com) [相対パス](/local-page) [安全なリンク](https://example.com/)" });
    const page = await open(t, house, PC);
    await page.getByRole("button", { name: "居間を覗く" }).click();

    const speech = page.locator(".speech-text", { hasText: "相対パス" });
    await speech.getByRole("link", { name: "安全なリンク" }).waitFor({ timeout: 2_000 });
    assert.deepEqual(await speech.getByRole("link").allTextContents(), ["安全なリンク"]);
  });

  it("reads a speech sent while the screen was closed when opened again", async (t) => {
    const house = await evening(t);
    const lee = await open(t, house, PC);
    await enterFromWideFloor(lee, "居間");
    await field(lee, "居間").waitFor();
    const context = lee.context();
    await lee.close();

    await house.agent("penelope").say("living", "あとで読んでね");

    const again = await context.newPage();
    await again.goto(house.origin);
    await again.locator(".speech-text", { hasText: "あとで読んでね" }).waitFor();
  });

  // ADR-0115, 5: whom a speech is addressed to is its own field. The `@` and what was typed after it are not text.
  it("sends an addressee picked with @ even when keepalive acknowledges the delivery first", { timeout: 15_000 }, async (t) => {
    let received!: (delivery: HouseConversationDelivery) => void;
    const delivery = new Promise<HouseConversationDelivery>((resolve) => (received = resolve));
    const house = await evening(t, {
      onDelivery: (agent, delivered) => {
        const { event } = delivered;
        if (agent === "penelope" && event.kind === "speech" && event.actor.id === "lee" && event.text === "聞こえる?") {
          received(delivered);
        }
      },
    });
    const page = await open(t, house, PC);
    await enterFromWideFloor(page, "居間");
    await field(page, "居間").click();

    await page.keyboard.type("@ぺね");
    await page.getByRole("option", { name: /ペネロペ/ }).waitFor();
    await page.keyboard.press("Enter");
    await page.keyboard.type("聞こえる?");
    await page.keyboard.press("Enter");

    const said = page.locator(".speech-text", { hasText: "聞こえる?" });
    await said.waitFor();
    assert.equal(await said.textContent(), "@ペネロペ 聞こえる?");
    // Let the automatic keepalive receive and acknowledge this speech before an explicit sync.
    // Its pending queue is consumable, not a record of everything the agent received.
    const delivered = await delivery;
    const pending = await house.agent("penelope").sync();
    assert.equal(pending.some(({ event }) => event.id === delivered.event.id), false);
    // The callback observes both automatic and explicit syncs, even after their pending queues were acknowledged.
    assert.deepEqual(delivered.answer_via, { tool: "reply" });
  });

  it("focuses the conversation heading on a PC when entering and leaving", async (t) => {
    const house = await evening(t);
    const page = await open(t, house, PC);

    await enterFromWideFloor(page, "居間");
    await field(page, "居間").waitFor();
    assert.equal(await focused(page), "居間");

    await page.getByRole("button", { name: "部屋を出る" }).click();
    await page.getByText("いまはどの部屋にもいません").waitFor();
    await page.waitForFunction(() => document.activeElement?.tagName === "H2");
    assert.equal(await focused(page), "いまはどの部屋にもいません");
  });

  it("opens the room on a phone and focuses its name before the house handles entry", async (t) => {
    const house = await evening(t);
    const page = await open(t, house, PHONE);
    await page.getByRole("button", { name: "ミャオの部屋を覗く" }).click();
    let enter!: () => void;
    const pending = new Promise<void>((resolve) => (enter = resolve));
    await page.route("**/api/rooms/myao-room/enter", async (route) => {
      await pending;
      await route.continue();
    });
    t.after(enter);

    await page.getByRole("button", { name: "ここに入る" }).click();
    const conversation = page.getByRole("region", { name: "読み取り専用の会話" });
    await conversation.getByRole("heading", { name: "ミャオの部屋", exact: true }).waitFor({ timeout: 2_000 });
    assert.equal(await page.evaluate(() => window.location.hash), "#/talk/myao-room");
    assert.equal(await focused(page), "ミャオの部屋");
    assert.equal(await field(page, "ミャオの部屋").count(), 0);

    enter();
    await field(page, "ミャオの部屋").waitFor();
    assert.equal(await focused(page), "ミャオの部屋");
  });

  it("keeps the selected record readable when entry succeeds before the floor confirms it", async (t) => {
    const house = await evening(t);
    const page = await open(t, house, PHONE, "lee", (page) => page.addInitScript(() => {
      window.EventSource = class extends EventSource {
        constructor(url: string | URL, options?: EventSourceInit) {
          super(url, options);
          let held: string | undefined;
          let released = false;
          this.addEventListener("house", (event: MessageEvent<string>) => {
            const floor = JSON.parse(event.data) as HousePersonView;
            const entered = floor.rooms.some(({ occupants }) => occupants.some(({ id }) => id === floor.you.id));
            if (entered && !released) {
              event.stopImmediatePropagation();
              held = event.data;
            }
          });
          window.addEventListener("release-floor", () => {
            released = true;
            if (held !== undefined) this.dispatchEvent(new MessageEvent("house", { data: held }));
          }, { once: true });
        }
      };
    }));
    let enter!: () => void;
    const pending = new Promise<void>((resolve) => (enter = resolve));
    await page.route("**/api/rooms/living/enter", async (route) => {
      await pending;
      await route.continue();
    });
    t.after(enter);

    await page.getByRole("button", { name: "居間に入る" }).click();
    const speech = page.getByText("そのまま寝ちゃいそうだね", { exact: true });
    await speech.waitFor();
    const confirming = page.getByText("入室を確認しています。", { exact: true });
    await confirming.waitFor();
    await house.agent("aki").sync({ mood: null, sleepiness: 5, sleep: { state: "awake" } });
    await page.getByText("ペネロペ・アキ", { exact: true }).waitFor();
    const response = page.waitForResponse("**/api/rooms/living/enter");
    enter();
    const entered = await response;
    assert.equal(entered.status(), 200);
    assert.equal(await entered.finished(), null);

    assert.ok(await confirming.isVisible());
    assert.ok(await speech.isVisible());
    assert.equal(await field(page, "居間").count(), 0);

    await page.evaluate(() => window.dispatchEvent(new Event("release-floor")));
    await field(page, "居間").waitFor();
  });

  it("shows the entry failure in a status region without covering the earlier history", async (t) => {
    const house = await evening(t, { long: true });
    const page = await open(t, house, PHONE);
    let fail!: () => void;
    const pending = new Promise<void>((resolve) => (fail = resolve));
    await page.route("**/api/rooms/living/enter", async (route) => {
      await pending;
      await route.fulfill({ status: 503, json: { error: "unavailable" } });
    });
    t.after(fail);

    await page.getByRole("button", { name: "居間に入る" }).click();
    const older = page.getByRole("button", { name: "前の会話を読む" });
    await older.focus();
    fail();
    const conversation = page.getByRole("region", { name: "読み取り専用の会話" });
    const failure = conversation.getByRole("status").filter({ hasText: "居間に入れたか確かめられませんでした。" });
    await failure.waitFor();

    assert.match(await failure.ariaSnapshot(), /- status:[\s\S]*居間に入れたか確かめられませんでした。/);
    assert.ok(await older.evaluate((button) => {
      const { x, y, width, height } = button.getBoundingClientRect();
      return button.contains(document.elementFromPoint(x + width / 2, y + height / 2));
    }), "the notice covers the focused history button");
    assert.equal(await field(page, "居間").count(), 0);
  });

  it("leaves the peek and its focus alone when Forward overtakes a pending entry", async (t) => {
    const house = await evening(t);
    const page = await open(t, house, PC);
    let release!: () => void;
    const blocked = new Promise<void>((resolve) => (release = resolve));
    await page.route((url) => url.pathname === "/api/stream" && url.searchParams.has("peek"), async (route) => {
      await blocked;
      await route.abort();
    });
    t.after(release);
    await page.getByRole("button", { name: "居間を覗く" }).click();
    await page.getByRole("button", { name: "風呂を覗く" }).click();
    await page.goBack();
    await page.setViewportSize(PHONE);
    let enter!: () => void;
    const pending = new Promise<void>((resolve) => (enter = resolve));
    await page.route("**/api/rooms/living/enter", async (route) => {
      await pending;
      await route.continue();
    });
    t.after(enter);

    await page.getByRole("button", { name: "ここに入る" }).click();
    await page.goForward();
    const heading = page.getByRole("region", { name: "覗いている部屋" }).getByRole("heading", { name: /^風呂/ });
    await heading.focus();
    const response = page.waitForResponse("**/api/rooms/living/enter");
    enter();
    assert.equal((await response).status(), 200);
    await page.getByRole("button", { name: "居間に戻る" }).waitFor({ timeout: 2_000 });

    assert.equal(await page.evaluate(() => window.location.hash), "#/peek/bath");
    assert.match(await focused(page), /^風呂/);
  });

  it("keeps every speech between peeking and entering even when a peek request cannot connect", async (t) => {
    const house = await evening(t);
    const page = await open(t, house, PHONE);
    let release!: () => void;
    const blocked = new Promise<void>((resolve) => (release = resolve));
    await page.route((url) => url.pathname === "/api/stream" && url.searchParams.has("peek"), async (route) => {
      await blocked;
      await route.continue();
    });
    t.after(release);
    await house.agent("penelope").say("living", "覗く前の発言");
    await page.getByRole("button", { name: "居間を覗く" }).click();
    await page.getByText("覗く前の発言", { exact: true }).waitFor();

    const texts = Array.from({ length: 60 }, (_, index) => `入る前の発言 ${index + 1}`);
    for (const text of texts) await house.agent("penelope").say("living", text);
    await page.getByRole("button", { name: "ここに入る" }).click();
    await page.getByText("Lee が居間に来た").waitFor();
    release();
    await field(page, "居間").waitFor();
    await page.getByText(texts.at(-1)!, { exact: true }).waitFor();

    const between = page.locator(".speech-text").filter({ hasText: /^入る前の発言 / });
    assert.deepEqual(await between.allTextContents(), texts);
  });

  it("keeps the focus inside the sheet of the room's residents on a phone, and gives it back on closing", async (t) => {
    const house = await evening(t);
    const page = await open(t, house, PHONE);
    await page.getByRole("button", { name: "居間に入る" }).click();
    await field(page, "居間").waitFor();

    await page.getByRole("button", { name: "この部屋の住人を見る" }).click();
    const sheet = page.getByRole("dialog");
    await sheet.getByRole("button", { name: "部屋を出る" }).waitFor();
    for (let press = 0; press < 12; press += 1) {
      await page.keyboard.press("Tab");
      assert.ok(await page.evaluate(() => document.activeElement?.closest("dialog") !== null), `the focus left the sheet at Tab ${press + 1}`);
    }

    await page.keyboard.press("Escape");
    await sheet.waitFor({ state: "hidden" });
    await page.waitForFunction(() => document.activeElement?.getAttribute("aria-label") === "この部屋の住人を見る");
  });

  it("gives the focus back to the button that looked into a room when the room is closed", async (t) => {
    const house = await evening(t);
    const page = await open(t, house, PHONE);

    await page.getByRole("button", { name: "風呂を覗く" }).click();
    await page.getByText("覗いています").waitFor();
    await page.waitForFunction(() => document.activeElement?.tagName === "H2");

    await page.getByRole("button", { name: "覗くのをやめる" }).click();
    await page.waitForFunction(() => document.activeElement?.getAttribute("aria-label") === "風呂を覗く");
  });

  it("docks the peek at 1200px and overlays the same conversation below it", async (t) => {
    const house = await evening(t);
    const page = await open(t, house, PC);
    await enterFromWideFloor(page, "居間");
    await field(page, "居間").waitFor();
    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.setViewportSize({ width: 1200, height: 800 });
    await page.getByRole("button", { name: "なつみの部屋を覗く" }).click();
    const peeked = page.getByRole("region", { name: "覗いている部屋" });
    const mine = page.getByRole("region", { name: "自分のいる部屋" });
    await peeked.waitFor();

    const [conversation, peek] = [await mine.boundingBox(), await peeked.boundingBox()];
    assert.ok(conversation && peek);
    assert.ok(conversation.x + conversation.width <= peek.x && peek.x + peek.width === 1200, "the peek stands at the right edge");
    assert.ok(conversation.width >= peek.width, "the current room should not be narrower than the peek");

    await page.setViewportSize({ width: 1199, height: 800 });
    const drawer = page.getByRole("dialog", { name: "覗いている部屋" });
    await drawer.waitFor();
    const covered = await mine.boundingBox();
    const overlay = await drawer.boundingBox();
    assert.ok(covered && overlay && covered.x + covered.width > overlay.x);
    await page.keyboard.press("Escape");
    await drawer.waitFor({ state: "hidden" });
    await field(page, "居間").waitFor();
  });

  it("keeps the wide floor's rooms in place when a peek and its entry button appear", async (t) => {
    const house = await evening(t);
    const page = await open(t, house, PC);
    const room = page.getByRole("article", { name: "なつみの部屋" });
    const below = page.getByRole("article", { name: "アキの部屋" });
    const before = [await room.boundingBox(), await below.boundingBox()];

    await room.getByRole("button", { name: "なつみの部屋を覗く" }).click();
    await page.getByRole("region", { name: "覗いている部屋" }).waitFor();

    assert.deepEqual([await room.boundingBox(), await below.boundingBox()], before);
    assert.ok(await room.getByRole("button", { name: "なつみの部屋に入る" }).isVisible());
  });

  it("keeps the entry button's spot out of the peek target so a second click cannot enter", async (t) => {
    const house = await evening(t);
    const page = await open(t, house, PC);
    await page.getByRole("button", { name: "なつみの部屋を覗く" }).click();
    const entry = await page.getByRole("button", { name: "なつみの部屋に入る" }).boundingBox();
    assert.ok(entry);
    await page.getByRole("button", { name: "覗くのをやめる" }).click();

    await page.mouse.click(entry.x + entry.width / 2, entry.y + entry.height / 2);
    assert.equal(await page.getByRole("region", { name: "覗いている部屋" }).count(), 0);
  });

  it("keeps the peek frame but removes its fill while a profile covers the conversation", async (t) => {
    const house = await evening(t);
    const page = await open(t, house, PC);
    const room = page.getByRole("article", { name: "なつみの部屋" });
    const fill = () => room.evaluate((row) => getComputedStyle(row).backgroundColor);
    const idle = await fill();
    await room.getByRole("button", { name: "なつみの部屋を覗く" }).click();
    await page.mouse.move(0, 0);
    assert.notEqual(await fill(), idle);
    await room.getByRole("button", { name: "なつみのプロフィールを開く" }).click();
    await page.getByRole("complementary", { name: "なつみのプロフィール" }).waitFor();
    await page.mouse.move(0, 0);

    assert.ok(await room.getByText("覗き中").isVisible());
    assert.equal(await fill(), idle);
  });

  it("keeps the sleeper's moon and wake time on the sidebar down to the two-column boundary", async (t) => {
    const house = await evening(t);
    const page = await open(t, house, { width: 768, height: 800 });
    const floor = page.getByRole("navigation", { name: "間取り" });
    const aki = floor.getByRole("button", { name: "アキのプロフィールを開く" });
    await aki.waitFor();

    assert.ok(await aki.locator(".resident-moon").isVisible());
    const living = floor.getByRole("article", { name: "居間", exact: true });
    assert.ok(await living.getByText(/^寝ている・\d{1,2}:30 に起きる$/).isVisible());
  });

  it("follows the latest reply as the record grows", async (t) => {
    const house = await evening(t, { long: true });
    const page = await open(t, house, PC);
    await enterFromWideFloor(page, "居間");
    await page.getByText("Lee が居間に来た").waitFor();
    const record = page.locator(".room-talk .astryx-chat-layout");
    const distance = () => record.evaluate((element) => element.scrollHeight - element.scrollTop - element.clientHeight);
    const atEnd = () => page.waitForFunction(() => {
      const element = document.querySelector(".room-talk .astryx-chat-layout")!;
      return element.scrollHeight - element.scrollTop - element.clientHeight < 2;
    }, undefined, { timeout: 2_000 });
    await atEnd();
    await record.evaluate((element) => new Promise<void>((resolve) => {
      element.addEventListener("scrollend", () => resolve(), { once: true });
      element.scrollTop -= 24;
    }));
    assert.equal(await distance(), 24);

    const agent = house.agent("penelope");
    const awake = { mood: null, sleepiness: 20, sleep: { state: "awake" as const } };
    await agent.sync({ ...awake, activity: "thinking" });
    const thinking = page.getByRole("region", { name: "自分のいる部屋" }).getByText("考えています", { exact: true });
    await thinking.waitFor();
    await agent.reply({
      text: `# 洗濯物の予定\n\n${"- **明日の朝**に干す\n".repeat(12)}`,
      images: [{ name: "洗濯物.png", data: RED_PIXEL }],
    });
    await agent.sync({ ...awake, activity: "idle" });
    await thinking.waitFor({ state: "hidden" });
    await agent.say("living", "洗濯物の話は以上です。");
    await record.getByText("洗濯物の話は以上です。", { exact: true }).waitFor();

    try {
      await atEnd();
    } catch {
      assert.fail(`the record stopped ${await distance()}px from the end`);
    }

    const height = await record.evaluate((element) => element.scrollHeight);
    await page.addStyleTag({ content: '.speech-image:has(img[alt="洗濯物.png"]) { height: 240px }' });
    assert.ok(await record.evaluate((element) => element.scrollHeight) > height);
    await atEnd();
  });

  it("keeps the reading position in a peek when a new reply arrives", async (t) => {
    const house = await evening(t, { long: true });
    const page = await open(t, house, PC);
    await enterFromWideFloor(page, "ペネロペの部屋");
    await field(page, "ペネロペの部屋").waitFor();
    await page.getByRole("button", { name: "居間を覗く" }).click();
    const record = page.getByRole("region", { name: "覗いている部屋" }).locator(".astryx-chat-layout");
    await record.getByText("そのまま寝ちゃいそうだね", { exact: true }).waitFor();
    const before = await record.evaluate(async (element) => {
      const messageArea = element.firstElementChild as HTMLElement;
      messageArea.style.paddingBlockEnd = "300px"; // Extra space Astryx adds above a phone's keyboard.
      await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
      await new Promise<void>((resolve) => {
        element.addEventListener("scrollend", () => resolve(), { once: true });
        element.scrollTop = element.scrollHeight - element.clientHeight - 200;
      });
      return element.scrollTop;
    });

    await house.agent("penelope").say("living", "明日は晴れそうだよ。");
    await record.getByText("明日は晴れそうだよ。", { exact: true }).waitFor();
    const after = await record.evaluate(async (element) => {
      await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
      return element.scrollTop;
    });
    assert.equal(after, before);
  });

  it("opens a long record at its end, and keeps what was read where it was when an older page is read", async (t) => {
    const house = await evening(t, { long: true });
    const page = await open(t, house, PC);
    await enterFromWideFloor(page, "居間");
    const newest = page.getByText("Lee が居間に来た");
    await newest.waitFor();
    const record = page.locator(".room-talk .astryx-chat-layout");
    await page.waitForFunction(() => {
      const element = document.querySelector(".room-talk .astryx-chat-layout")!;
      return element.scrollHeight - element.scrollTop - element.clientHeight < 2;
    });

    const older = page.getByRole("button", { name: "前の会話を読む" });
    await older.scrollIntoViewIfNeeded();
    const oldestHeld = page.locator(`[data-speech="${await page.locator("[data-speech]").first().getAttribute("data-speech")}"]`);
    const topIn = async () => (await oldestHeld.boundingBox())!.y - (await record.boundingBox())!.y;
    const before = await topIn();
    await older.click();
    await page.getByText("洗濯物の話 その 1", { exact: true }).waitFor({ state: "attached" });

    assert.ok(Math.abs((await topIn()) - before) <= 2, `the row moved from ${before}px to ${await topIn()}px`);
  });

  it("opens the room at its end when entry is retried from its read-only record", { timeout: 10_000 }, async (t) => {
    const house = await evening(t, { long: true });
    const page = await open(t, house, PC);
    await page.route("**/api/rooms/living/enter", (route) => route.fulfill({ status: 409, json: { error: "room is full" } }), { times: 1 });
    await page.getByRole("button", { name: "居間を覗く" }).click();
    const enter = page.getByRole("button", { name: "居間に入る" });
    await enter.click();
    await page.getByRole("button", { name: "間取りに戻る" }).waitFor();
    const record = page.getByLabel("居間の会話", { exact: true });
    await record.getByText("そのまま寝ちゃいそうだね", { exact: true }).waitFor();
    await assertAtEnd(record);
    await readFromTop(record);

    await enter.click();
    await record.getByText("Lee が居間に来た").waitFor();
    await assertAtEnd(record);
  });

  it("opens a peek at its end when selected again behind a profile", { timeout: 10_000 }, async (t) => {
    const house = await evening(t, { long: true });
    const page = await open(t, house, PC);
    const peek = page.getByRole("button", { name: "居間を覗く" });
    await peek.click();
    const record = page.getByLabel("居間の会話");
    await record.getByText("そのまま寝ちゃいそうだね", { exact: true }).waitFor();
    await assertAtEnd(record);
    await readFromTop(record);

    await page.getByRole("article", { name: "居間", exact: true }).getByRole("button", { name: "ペネロペのプロフィールを開く" }).click();
    await record.waitFor({ state: "hidden" });
    await peek.click();
    await record.waitFor();
    await assertAtEnd(record);
  });

  it("opens a direct conversation at its end when selected again from the floor", { timeout: 10_000 }, async (t) => {
    const house = await evening(t);
    for (let line = 1; line <= 30; line += 1) await house.agent("sayaka").dm({ text: `散歩の話 ${line}` });
    const page = await open(t, house, PC);
    const direct = page.getByRole("link", { name: /^さやかとの DM を開く/ });
    await direct.click();
    const record = page.getByRole("region", { name: "さやかとの DM" }).getByLabel("さやかとの DM", { exact: true });
    await record.getByText("散歩の話 30", { exact: true }).waitFor();
    await assertAtEnd(record);
    await readFromTop(record);

    await direct.click();
    await assertAtEnd(record);
  });

  // A touch keyboard has no Shift: Enter is how a line is broken there, and only the button sends.
  it("breaks the line on Enter on a phone, and sends the lines with the button", async (t) => {
    const house = await evening(t);
    const page = await open(t, house, PHONE);
    await page.getByRole("button", { name: "居間に入る" }).click();
    await field(page, "居間").click();

    await page.keyboard.type("一行目");
    await page.keyboard.press("Enter");
    await page.keyboard.type("二行目");
    assert.equal(await page.locator(".speech-text", { hasText: "一行目" }).count(), 0);
    await page.getByRole("button", { name: "送信" }).click();

    const said = page.locator(".speech-text", { hasText: "二行目" });
    await said.waitFor();
    assert.equal(await said.textContent(), "一行目\n二行目");
  });

  it("says of a candidate to address whether they sleep now, not when the person came in", async (t) => {
    const house = await evening(t);
    const page = await open(t, house, PC);
    await enterFromWideFloor(page, "居間");
    await field(page, "居間").click();

    await house.agent("aki").sync({ mood: null, sleepiness: 5, sleep: { state: "awake" } });
    await page.getByRole("article", { name: "居間" }).getByText(/^寝ている・/).waitFor({ state: "detached" });
    await page.keyboard.type("@あき");

    const candidate = page.getByRole("option", { name: /アキ/ });
    await candidate.waitFor();
    assert.equal(await candidate.textContent(), "アキ");
  });

  it("says of a candidate that is on the screen that they woke", async (t) => {
    const house = await evening(t);
    const page = await open(t, house, PC);
    await enterFromWideFloor(page, "居間");
    await field(page, "居間").click();
    await page.keyboard.type("@あき");
    const candidate = page.getByRole("option", { name: /アキ/ });
    await candidate.getByText("寝ている・届かない").waitFor();

    await house.agent("aki").sync({ mood: null, sleepiness: 5, sleep: { state: "awake" } });

    await candidate.getByText("寝ている・届かない").waitFor({ state: "detached" });
  });

  it("no longer offers a resident in the open @ menu after they leave", async (t) => {
    const house = await evening(t);
    const page = await open(t, house, PC);
    await enterFromWideFloor(page, "居間");
    const input = field(page, "居間");
    await input.click();
    await page.keyboard.type("聞きたい @あき");
    const candidate = page.getByRole("option", { name: /アキ/ });
    await candidate.waitFor();

    await house.agent("aki").leave();

    await candidate.waitFor({ state: "detached", timeout: 2_000 });
    assert.equal(await focused(page), "居間で話す");
    assert.equal(await input.textContent(), "聞きたい @あき");
  });

  /** Says it in the living room; the house records it, and its answer is lost on the way. */
  async function sayUnanswered(page: Page): Promise<void> {
    await page.route("**/api/rooms/living/say", async (route) => {
      await route.fetch();
      await route.abort();
    }, { times: 1 });
    await page.getByRole("button", { name: "送信" }).click();
    await page.getByRole("group", { name: "送れたか確かめられなかった発言" }).waitFor();
  }

  it("leaves the record to be read on a phone beside a long speech that got no answer", async (t) => {
    const house = await evening(t);
    const page = await open(t, house, PHONE);
    await page.getByRole("button", { name: "居間に入る" }).click();
    await field(page, "居間").click();
    for (let line = 1; line <= 60; line += 1) {
      await page.keyboard.type(`${line} 行目`);
      await page.keyboard.press("Enter");
    }
    await sayUnanswered(page);

    const record = (await page.locator(".room-talk .astryx-chat-layout").boundingBox())!;
    const bottom = (await page.locator(".room-bottom").boundingBox())!;
    assert.ok(bottom.y - record.y >= PHONE.height / 3, `only ${Math.round(bottom.y - record.y)}px of the record are left above what stands over it`);
  });

  it("offers a shortcode at a whitespace boundary and accepts it without sending the draft", async (t) => {
    const house = await evening(t);
    const page = await open(t, house, PC);
    await enterFromWideFloor(page, "居間");
    const input = field(page, "居間");
    const choices = page.getByRole("listbox", { name: "絵文字の候補" });
    for (const text of [":c", "word:cof", "` :cof", "```\n :cof", ":zzznomatchzzz"]) {
      await input.fill(text);
      assert.equal(await choices.count(), 0, text);
    }
    await input.fill("：ｃｏｆ");
    await choices.getByRole("option", { name: ":coffee:" }).waitFor();
    await input.press("Escape");
    await input.press("f");
    assert.equal(await choices.count(), 0);

    await input.fill("今日も :cof");
    await choices.getByRole("option", { name: ":coffee:" }).waitFor();
    await input.press("ArrowUp");
    await input.press("ArrowDown");
    await input.press("Tab");
    assert.equal((await input.textContent())?.replaceAll("\u00a0", " "), "今日も :coffee: ");
    assert.equal(await page.locator(".speech-text", { hasText: "今日も" }).count(), 0);
  });

  it("keeps shortcode suggestions on Safari's late IME confirmation Enter", async (t) => {
    const house = await evening(t);
    const page = await open(t, house, PC);
    await enterFromWideFloor(page, "居間");
    const input = field(page, "居間");
    const choices = page.getByRole("listbox", { name: "絵文字の候補" });
    const coffee = choices.getByRole("option", { name: ":coffee:" });
    await input.fill("：ｃｏｆ");
    await coffee.waitFor();
    await input.dispatchEvent("compositionstart");
    await choices.waitFor({ state: "hidden" });
    await input.dispatchEvent("compositionend");
    await coffee.waitFor();
    await input.dispatchEvent("keydown", { key: "Enter", keyCode: 229, isComposing: false });
    assert.ok(await coffee.isVisible());
  });

  it("downloads picker data only on opening the picker and finds an emoji by Japanese name", async (t) => {
    const house = await evening(t);
    const requests: string[] = [];
    const page = await open(t, house, PC, "lee", async (page) => {
      page.on("request", (request) => { if (/\/assets\/emoji-picker-.*\.js$/.test(request.url())) requests.push(request.url()); });
    });
    await enterFromWideFloor(page, "居間");
    await house.agent("penelope").say("living", "コーヒーをいれたよ");
    const row = page.getByRole("log").getByRole("article").filter({ hasText: "コーヒーをいれたよ" });
    await row.hover();
    assert.equal(requests.length, 0);
    await row.getByRole("button", { name: "絵文字を探して付ける" }).click();
    const search = page.getByRole("searchbox", { name: "絵文字を名前で探す" });
    await search.fill("こーひー");
    await page.getByRole("dialog", { name: "リアクションを選ぶ" }).getByRole("button", { name: "coffee", exact: true }).waitFor();
    assert.equal(requests.length, 1);
  });

  it("keeps the phone's reaction sheet open after the long-press finger is lifted", async (t) => {
    const house = await evening(t);
    const page = await open(t, house, PHONE);
    await page.getByRole("button", { name: "居間に入る" }).click();
    await house.agent("penelope").say("living", "長押しできる発言");
    const speech = page.getByText("長押しできる発言", { exact: true });
    await speech.waitFor();
    await speech.scrollIntoViewIfNeeded();
    const { x, y, width, height } = (await speech.boundingBox())!;
    const touch = await page.context().newCDPSession(page);
    await touch.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x: x + width / 2, y: y + height / 2 }] });
    const sheet = page.getByRole("dialog", { name: "リアクションを付ける" });
    await sheet.waitFor();
    await touch.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
    await sheet.getByRole("button", { name: "絵文字を探して付ける" }).tap({ timeout: 2_000 });
    await page.getByRole("dialog", { name: "リアクションを選ぶ" }).waitFor();
  });

  it("keeps the read row in place when a reaction above it grows the record without native scroll anchoring", async (t) => {
    const house = await evening(t, { long: true });
    const page = await open(t, house, PC, "lee", async (page) => {
      await page.addInitScript(() => {
        const supports = CSS.supports.bind(CSS);
        CSS.supports = (property: string, value?: string) => property === "overflow-anchor" ? false : value === undefined ? supports(property) : supports(property, value);
      });
    });
    await page.addStyleTag({ content: ".astryx-chat-layout { overflow-anchor: none; }" });
    await enterFromWideFloor(page, "居間");
    const record = page.getByLabel("居間の会話", { exact: true });
    const speeches = record.locator("[data-speech]");
    await speeches.nth(20).waitFor();
    const { id, top, row } = await record.evaluate(async (element) => {
      element.scrollTop = Math.round((element.scrollHeight - element.clientHeight) * 0.5);
      await new Promise(requestAnimationFrame);
      const edge = element.getBoundingClientRect().top;
      const bubbles = Array.from(element.querySelectorAll<HTMLElement>("[data-speech]"));
      const visible = bubbles.find((bubble) => bubble.getBoundingClientRect().top >= edge)!;
      const first = bubbles[0]!;
      if (first.getBoundingClientRect().bottom >= edge) throw new Error("the target is not above the viewport");
      return { id: first.dataset.speech!, row: visible.dataset.speech!, top: visible.getBoundingClientRect().top };
    });
    const added = await page.evaluate(async (id) => (await fetch(`/api/rooms/living/messages/${id}/reactions/coffee`, { method: "PUT" })).status, id);
    assert.equal(added, 204);
    await record.getByRole("button", { name: /coffee、1 人/ }).waitFor({ state: "attached" });
    const next = await record.locator(`[data-speech="${row}"]`).evaluate((bubble) => bubble.getBoundingClientRect().top);
    assert.ok(Math.abs(next - top) <= 1, `the visible row moved by ${next - top}px`);
  });

  // The screen puts events where the house's record has them, by the place the house gives each of them.
  it("shows a room's speeches in the house's order when the stream brought them before the record was read", async (t) => {
    const house = await evening(t);
    const page = await open(t, house, PC);
    let through!: () => void;
    const stalled = new Promise<void>((resolve) => (through = resolve));
    await page.route((url) => url.pathname === "/api/rooms/penelope-room/history", async (route) => {
      await stalled;
      await route.continue();
    });
    await enterFromWideFloor(page, "ペネロペの部屋");
    await field(page, "ペネロペの部屋").waitFor();
    await house.agent("penelope").enter("penelope-room");
    for (let line = 1; line <= 51; line += 1) await house.agent("penelope").say("penelope-room", `${line} つめ`);
    await page.locator(".speech-text", { hasText: /^51 つめ$/ }).waitFor();

    // The record holds 53 events, so the reading takes its newest page and the one before it.
    const read = page.waitForResponse((response) => {
      const url = new URL(response.url());
      return url.pathname === "/api/rooms/penelope-room/history" && url.searchParams.has("before");
    });
    through();
    await (await read).finished();
    await page.evaluate(() => new Promise(requestAnimationFrame));

    assert.deepEqual(await page.locator(".speech-text").allTextContents(), Array.from({ length: 51 }, (_, index) => `${index + 1} つめ`));
  });
});
