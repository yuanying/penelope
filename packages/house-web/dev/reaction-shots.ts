import assert from "node:assert/strict";
import { mkdirSync } from "node:fs";
import path from "node:path";
import { chromium, type Locator, type Page } from "playwright-core";

import { buildUi } from "../build.ts";
import { EVENING_BEHIND_MS, playEvening, startFakeHouse } from "./house.ts";

const executablePath = process.env.CHROMIUM;
const out = process.argv[2];
if (!executablePath || !out) throw new Error("usage: CHROMIUM=<path> node --conditions=penelope-source dev/reaction-shots.ts <directory>");
mkdirSync(out, { recursive: true });
const dist = path.join(import.meta.dirname, "../dist");
await buildUi(dist, { minify: true, nodeEnv: "production" });
const browser = await chromium.launch({ executablePath, args: ["--no-sandbox", "--disable-crash-reporter", "--no-zygote"] });
const problems: string[] = [];

async function longPress(page: Page, target: Locator, dialog: string) {
  const { x, y, width, height } = (await target.boundingBox())!;
  const session = await page.context().newCDPSession(page);
  await session.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x: x + width / 2, y: y + height / 2 }] });
  await page.getByRole("dialog", { name: dialog, exact: true }).waitFor();
  await session.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
  await session.detach();
}

async function scene(phone: boolean, dark: boolean) {
  const kind = `${phone ? "phone" : "pc"}-${dark ? "dark" : "light"}`;
  const context = await browser.newContext({
    viewport: phone ? { width: 390, height: 844 } : { width: 1400, height: 800 }, hasTouch: phone, isMobile: phone,
    colorScheme: dark ? "dark" : "light", reducedMotion: "reduce",
  });
  const house = await startFakeHouse({ webDir: dist, behindMs: EVENING_BEHIND_MS });
  const page = await context.newPage();
  page.setDefaultTimeout(8_000);
  page.on("pageerror", (error) => problems.push(`${kind}: ${error.message}`));
  const shot = async (name: string) => {
    await page.screenshot({ path: path.join(out!, `${kind}-${name}.png`), animations: "disabled" });
    console.log(`${kind}-${name}`);
  };
  try {
    await playEvening(house);
    await page.goto(`${house.origin}/auth/github/start?as=lee`);
    if (!phone) await page.getByRole("button", { name: "居間を覗く" }).click();
    await page.getByRole("button", { name: "居間に入る" }).click();
    const field = page.getByLabel("居間で話す", { exact: true });
    await field.fill("ただいま。少し一息つきたいな。");
    await page.getByRole("button", { name: "送信" }).click();
    await house.agent("penelope").say("living", "コーヒーをいれたよ。お菓子もあるよ。");
    const theirs = page.locator(".astryx-chat-message", { hasText: "コーヒーをいれたよ" });
    const mine = page.locator(".astryx-chat-message", { hasText: "少し一息つきたいな" });
    const speechId = async (row: Locator) => (await row.locator("[data-speech]").getAttribute("data-speech"))!;
    const set = (tab: Page, id: string, names: string[]) => tab.evaluate(async ({ id, names }) => {
      for (const name of names) {
        const response = await fetch(`/api/rooms/living/messages/${id}/reactions/${encodeURIComponent(name)}`, { method: "PUT" });
        if (response.status !== 204) throw new Error(`PUT ${name}: ${response.status}`);
      }
    }, { id, names });
    await set(page, await speechId(theirs), ["coffee", "heart"]);
    const other = await browser.newContext();
    try {
      const sam = await other.newPage();
      await sam.goto(`${house.origin}/auth/github/start?as=sam`);
      await sam.getByRole("button", { name: "居間を覗く" }).click();
      await sam.getByRole("button", { name: "居間に入る" }).click();
      await sam.getByLabel("居間で話す", { exact: true }).waitFor();
      await set(sam, await speechId(theirs), ["coffee", "cookie"]);
      await set(sam, await speechId(mine), ["+1", "coffee"]);
    } finally { await other.close(); }
    const coffee = theirs.getByRole("button", { name: /coffee、2 人/ });
    await coffee.waitFor();
    if (!phone) await page.mouse.move(4, 4);
    await shot("conversation");

    if (phone) {
      await longPress(page, coffee, "リアクション");
      assert.equal(await coffee.getAttribute("aria-pressed"), "true");
      await shot("actors");
      await page.getByRole("dialog").getByRole("button", { name: "知らせを閉じる" }).tap();
      await longPress(page, theirs.getByText("コーヒーをいれたよ。お菓子もあるよ。"), "リアクションを付ける");
      await shot("quick");
      await page.getByRole("dialog").getByRole("button", { name: "絵文字を探して付ける" }).tap();
    } else {
      await mine.hover();
      await shot("mine-toolbar");
      await theirs.hover();
      await shot("quick");
      await coffee.hover();
      await page.locator(".reaction-tip", { hasText: "Lee（自分）・サム" }).waitFor();
      await shot("actors");
      await theirs.getByRole("button", { name: "絵文字を探して付ける" }).click();
    }
    const picker = page.getByRole("dialog", { name: "リアクションを選ぶ" });
    await picker.getByText("食べ物と飲み物").waitFor();
    await shot("picker");
    await picker.getByRole("searchbox").fill("コーヒー");
    await picker.getByRole("button", { name: "coffee", exact: true }).waitFor();
    await shot("search");
    if (phone) await picker.getByRole("button", { name: "知らせを閉じる" }).tap();
    else await page.keyboard.press("Escape");

    await field.fill("ありがとう :cof");
    const completion = page.getByRole("listbox", { name: "絵文字の候補" });
    await completion.waitFor();
    await shot("completion");
    if (phone) await completion.getByRole("option", { name: ":coffee:" }).tap();
    else await field.press("Enter");
    await page.getByRole("button", { name: "送信" }).click();
    await page.locator(".speech-text", { hasText: "ありがとう ☕" }).waitFor();

    if (!phone && !dark) {
      await page.route("**/reactions/%2B1", (route) => route.fulfill({ status: 503 }));
      await theirs.hover();
      await theirs.getByRole("button", { name: "+1 を付ける" }).click();
      await page.getByText("👍 を付けられませんでした。").waitFor();
      await shot("failed");
      await page.unroute("**/reactions/%2B1");
      await theirs.getByRole("button", { name: "知らせを閉じる" }).click();
      await set(page, await speechId(theirs), ["+1", "joy", "pray", "eyes", "tada", "sob", "clap", "ok_hand"]);
      await theirs.hover();
      await theirs.getByRole("button", { name: "絵文字を探して付ける" }).click();
      await picker.getByText(/1 人 10 個まで/).waitFor();
      await shot("limit");
      house.cut();
      await picker.waitFor({ state: "hidden" });
      await theirs.getByRole("button", { name: /coffee、2 人/ }).hover();
      await page.getByText("接続が戻ると付け外しできます。").waitFor();
      await shot("offline");
    }
  } finally {
    await context.close();
    await house.close();
  }
}

try {
  for (const dark of [false, true]) for (const phone of [false, true]) await scene(phone, dark);
  assert.deepEqual(problems, []);
} finally {
  await browser.close();
}
