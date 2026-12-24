import assert from "node:assert/strict";
import { mkdirSync } from "node:fs";
import path from "node:path";

import { chromium } from "playwright-core";

import { buildUi } from "../build.ts";
import { EVENING_BEHIND_MS, PERSON_AVATAR, playEvening, startFakeHouse } from "./house.ts";

const executablePath = process.env.CHROMIUM;
const out = process.argv[2];
if (!executablePath || !out) throw new Error("usage: CHROMIUM=<path> node --conditions=penelope-source dev/move-shots.ts <directory>");
mkdirSync(out, { recursive: true });
const webDir = path.join(import.meta.dirname, "../dist");
await buildUi(webDir, { minify: true, nodeEnv: "production" });
const browser = await chromium.launch({ executablePath, args: ["--no-sandbox", "--disable-crash-reporter", "--no-zygote"] });
try {
  for (const [name, width, height] of [["desktop", 1400, 900], ["phone", 390, 844]] as const) {
    const phone = name === "phone";
    const house = await startFakeHouse({ webDir, behindMs: EVENING_BEHIND_MS });
    const context = await browser.newContext({
      viewport: { width, height }, colorScheme: "dark", isMobile: phone, hasTouch: phone,
      reducedMotion: "reduce", timezoneId: "Asia/Tokyo",
    });
    try {
      await playEvening(house);
      await context.route(`${PERSON_AVATAR}**`, (route) => route.abort());
      const page = await context.newPage();
      page.setDefaultTimeout(5_000);
      const shot = (state: string) => page.screenshot({ path: path.join(out, `${name}-${state}.png`), animations: "disabled" });
      await page.goto(`${house.origin}/auth/github/start?as=lee`);
      await page.getByRole("button", { name: "アキのプロフィールを開く", exact: true }).click();
      const profile = page.getByRole(phone ? "dialog" : "complementary", { name: "アキのプロフィール", exact: true });
      const move = profile.getByRole("button", { name: "部屋へ移す" });
      await move.waitFor();
      await shot("profile");
      if (phone) await move.tap();
      else {
        await move.press("Enter");
        await page.getByRole("menu").waitFor();
        await page.keyboard.press("Escape");
        await page.getByRole("menu").waitFor({ state: "hidden" });
        assert.ok(await move.evaluate((button) => document.activeElement === button));
        await move.press("Enter");
      }
      const full = page.getByRole("menuitem", { name: /風呂.*満員/ });
      await full.waitFor();
      assert.ok(await full.isDisabled());
      await shot("rooms");
      const myao = house.agent("myao");
      await myao.leave();
      const bath = page.getByRole("menuitem", { name: "風呂", exact: true });
      await bath.waitFor();
      if (phone) await bath.tap();
      else {
        await page.keyboard.press("Home");
        await page.keyboard.press("Enter");
      }
      const dialog = page.getByRole("alertdialog", { name: "アキを「風呂」へ移しますか？" });
      await dialog.waitFor();
      await page.waitForFunction(() => {
        const dialog = document.querySelector('dialog[open][role="alertdialog"]');
        return dialog && Number(getComputedStyle(dialog).opacity) >= 0.99;
      });
      await bath.waitFor({ state: "hidden" });
      await shot("confirm");
      if (!phone) {
        await page.keyboard.press("Escape");
        await dialog.waitFor({ state: "hidden" });
        assert.ok(await move.evaluate((button) => document.activeElement === button));
        await move.press("Enter");
        await bath.waitFor();
        await page.keyboard.press("Enter");
      }
      await dialog.waitFor();
      await myao.enter("bath");
      await dialog.getByRole("button", { name: "移す", exact: true }).click();
      await profile.getByText("風呂は満員で入れませんでした。").waitFor();
      await shot("full");
      const moveToBedroom = async () => {
        await move.click();
        await page.getByRole("menuitem", { name: "アキの部屋", exact: true }).click();
        await page.getByRole("alertdialog").getByRole("button", { name: "移す", exact: true }).click();
      };
      if (!phone) {
        assert.ok(await move.evaluate((button) => document.activeElement === button));
        await page.route("**/api/agents/aki/rooms/aki-room/enter", (route) => route.abort(), { times: 1 });
        await moveToBedroom();
        await profile.getByText(/移動を確認できませんでした/).waitFor();
      }
      await moveToBedroom();
      await profile.getByText("アキの部屋にいる", { exact: true }).waitFor();
      assert.equal(house.statusOf("aki")?.sleep.state, "asleep");
    } finally {
      await context.close();
      await house.close();
    }
  }
} finally {
  await browser.close();
}
