import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { chromium, type Page } from "playwright-core";

import { buildUi } from "../build.ts";
import { PERSON_AVATAR, startFakeHouse } from "./house.ts";
import type { STOCK_SCENES } from "./stock.ts";

const executablePath = process.env.CHROMIUM;
const out = process.argv[2];
if (!executablePath || !out) throw new Error("usage: CHROMIUM=<path to chrome> node --conditions=penelope-source dev/stock-shots.ts <directory>");
mkdirSync(out, { recursive: true });
const webDir = mkdtempSync(path.join(tmpdir(), "house-stock-shots-"));
const browser = await chromium.launch({ executablePath, args: ["--no-sandbox", "--disable-crash-reporter", "--no-zygote"] });
try {
  await buildUi(webDir, { minify: true, nodeEnv: "production" });
  const house = await startFakeHouse({ webDir, withStockScenes: true });
  try {
    const resident = house.agent("natsumi");
    await resident.enter("living");
    await resident.sync();
    await resident.say("living", "明日は黒のジャケットを着ようかな。");
    const run = async (scene: typeof STOCK_SCENES[number], visit: (page: Page) => Promise<void>, { width = 1400, dark = false } = {}) => {
      const phone = width < 768;
      const context = await browser.newContext({
        viewport: { width, height: phone ? 844 : 900 },
        colorScheme: dark ? "dark" : "light", reducedMotion: "reduce", timezoneId: "Asia/Tokyo", isMobile: phone, hasTouch: phone,
      });
      await context.route(`${PERSON_AVATAR}**`, (route) => route.fulfill({ status: 404 }));
      try {
        const page = await context.newPage();
        await page.goto(`${house.origin}/auth/github/start?as=lee`);
        await page.goto(`${house.origin}/__dev/stock/${scene}`);
        const living = page.getByRole("article", { name: "居間", exact: true });
        await living.waitFor();
        const peek = living.getByRole("button", { name: "居間を覗く" });
        if (!phone && await peek.count()) await peek.click();
        const enter = !phone && width < 1200 ? page.getByRole("button", { name: "ここに入る" }) :
          living.getByRole("button", { name: "居間に入る", exact: true });
        if (await enter.count()) await enter.click();
        else if (phone) await page.getByRole("button", { name: /居間の会話を開く/ }).click();
        await page.getByText("明日は黒のジャケットを着ようかな。", { exact: true }).last().waitFor();
        await page.getByRole("button", { name: "なつみのプロフィールを開く", exact: true }).last().click();
        await page.getByRole("button", { name: "立ち絵の在庫", exact: true }).click();
        await page.getByRole(width < 1200 ? "dialog" : "complementary", { name: "立ち絵の在庫" }).waitFor();
        if (width >= 1200) await page.getByLabel("居間で話す").waitFor();
        await visit(page);
      } finally {
        await context.close();
      }
    };
    const shot = async (page: Page, name: string) => {
      await page.screenshot({ path: path.join(out, `${name}.png`) });
      console.log(name);
    };
    await run("ready", async (page) => {
      await page.getByText("自動補充の枠はそろっています。", { exact: false }).waitFor();
      await shot(page, "a-ready");
    });
    await run("shortage", async (page) => {
      await page.getByRole("heading", { name: /足りない枠/ }).waitFor();
      await shot(page, "b-shortage");
      await page.getByRole("button", { name: /黒のジャケット/ }).click();
      await page.getByRole("button", { name: "うれしいを注文" }).click();
      await page.getByLabel("枚数").selectOption("2");
      await shot(page, "c-tomorrow-order");
      await page.getByRole("button", { name: "2 枚を注文する" }).click();
      await page.getByText("2 枚の注文を受け付けました。", { exact: true }).waitFor();
      await page.getByRole("button", { name: "眠いを注文" }).click();
      await page.getByRole("button", { name: "1 枚を注文する" }).click();
      await page.getByText("1 枚の注文を受け付けました。", { exact: true }).waitFor();
      assert.equal(await page.getByLabel("注文する服").inputValue(), "jacket");
      await page.getByRole("button", { name: "注文欄を閉じる" }).click();
      await page.getByRole("button", { name: /藤色のコート/ }).click();
      await page.getByText("この服の絵はまだありません。").waitFor();
      await shot(page, "h-empty-outfit");
    });
    await run("working", async (page) => {
      await page.getByText("描く順", { exact: false }).first().click();
      await page.getByText("描けませんでした", { exact: true }).waitFor();
      await shot(page, "e-working-failed");
      await page.getByRole("button", { name: /の残りを取り消す$/ }).first().click();
      await page.getByText("残り 2 枚を取り消しますか？", { exact: true }).waitFor();
      await shot(page, "d-cancel");
      await page.getByRole("button", { name: "取り消す", exact: true }).click();
      await page.getByText("注文の残りを取り消しました。", { exact: true }).waitFor();
      await page.getByText("注文 1 件 ・ 残り 1 枚").waitFor();
    });
    await run("unavailable", async (page) => {
      await page.getByText("いまは描画先を使えません。", { exact: true }).waitFor();
      await shot(page, "e-unavailable");
    });
    await run("full", async (page) => {
      await page.getByText("在庫の上限に達したため描画を停止しています。", { exact: true }).waitFor();
      await page.getByText("描く順", { exact: false }).first().click();
      await page.getByText("停止中：在庫の上限").first().waitFor();
      assert.ok(await page.getByRole("button", { name: "＋ 注文する" }).isEnabled());
      await shot(page, "f-stock-full");
    });
    await run("shortage", async (page) => {
      await page.getByRole("button", { name: "絵一覧" }).click();
      await page.getByRole("button", { name: "手を振る・うれしいの絵を見る（未使用）" }).first().click();
      const comparison = page.getByRole("dialog", { name: "手を振る ・ うれしい" });
      await comparison.getByRole("button", { name: "膝から上" }).click();
      await comparison.getByRole("button", { name: "この絵を捨てる" }).click();
      await comparison.getByRole("button", { name: "バストアップ", exact: true }).click();
      const confirm = comparison.getByRole("button", { name: "バストアップを見て捨てる" });
      await comparison.locator("img").evaluateAll((images) => Promise.all(images.map((img) => (img as HTMLImageElement).decode())));
      await shot(page, "g-discard");
      const removed = page.waitForResponse((response) => response.request().method() === "DELETE" && response.url().endsWith("?framing=bust"));
      await confirm.click();
      assert.equal((await removed).status(), 204);
      await page.getByText("絵を捨てました。", { exact: true }).waitFor();
    });
    await run("shortage", async (page) => {
      await page.getByRole("region", { name: "足りない枠" }).getByRole("button", { name: "心配を注文" }).scrollIntoViewIfNeeded();
      await shot(page, "i-phone-shortage");
      await page.getByRole("button", { name: /黒のジャケット/ }).click();
      await page.getByRole("button", { name: "＋ 注文する" }).click();
      assert.equal(await page.getByLabel("注文する服").evaluate((select) => select === document.activeElement), true);
      await shot(page, "i-phone-order");
    }, { width: 390 });
    await run("shortage", async (page) => {
      await page.getByRole("button", { name: "＋ 注文する" }).click();
      const tile = await page.getByRole("article", { name: "居間", exact: true }).boundingBox();
      const conversation = await page.getByRole("region", { name: "自分のいる部屋" }).boundingBox();
      assert.ok(tile && conversation && tile.x + tile.width <= conversation.x);
      await shot(page, "k-wide-pc-order");
      await page.setViewportSize({ width: 1200, height: 900 });
      await shot(page, "k-wide-pc-order-1200");
    });
    await run("shortage", async (page) => {
      await page.getByRole("button", { name: "＋ 注文する" }).click();
      await shot(page, "l-expanded-drawer-order");
    }, { width: 1000 });
    await run("shortage", async (page) => {
      await page.getByRole("button", { name: /黒のジャケット/ }).click();
      await page.getByRole("button", { name: "絵一覧" }).click();
      await page.getByRole("button", { name: "歩く・うれしいの絵を見る（未使用）" }).click();
      const comparison = page.getByRole("dialog", { name: "歩く ・ うれしい" });
      assert.equal(await comparison.getByRole("group", { name: "構図" }).getByRole("button").count(), 1);
      await comparison.locator("img").evaluate((img: HTMLImageElement) => img.decode());
      await shot(page, "extra-phone-dark-full-only");
    }, { width: 390, dark: true });
    await run("shortage", async (page) => {
      await page.getByRole("heading", { name: /足りない枠/ }).waitFor();
      await shot(page, "j-dark");
    }, { dark: true });
    await run("no-catalog", async (page) => {
      await page.getByText("たんすの一覧が届くまで注文できません。", { exact: true }).waitFor();
      assert.ok(await page.getByRole("button", { name: "＋ 注文する" }).isDisabled());
      await shot(page, "m-no-catalog");
    });
  } finally {
    await house.close();
  }
} finally {
  await browser.close();
  rmSync(webDir, { recursive: true, force: true });
}
