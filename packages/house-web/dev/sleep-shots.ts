import assert from "node:assert/strict";
import { mkdirSync } from "node:fs";
import path from "node:path";

import { chromium } from "playwright-core";

import { buildUi } from "../build.ts";
import { EVENING_BEHIND_MS, PERSON_AVATAR, playEvening, startFakeHouse } from "./house.ts";

const executablePath = process.env.CHROMIUM;
const out = process.argv[2];
if (!executablePath || !out) throw new Error("usage: CHROMIUM=<path> node --conditions=penelope-source dev/sleep-shots.ts <directory>");
mkdirSync(out, { recursive: true });
const webDir = path.join(import.meta.dirname, "../dist");
await buildUi(webDir, { minify: true, nodeEnv: "production" });
const browser = await chromium.launch({ executablePath, args: ["--no-sandbox", "--disable-crash-reporter", "--no-zygote"] });
try {
  for (const [name, width, height] of [["desktop", 1400, 900], ["phone", 390, 844]] as const) {
    const phone = name === "phone";
    const house = await startFakeHouse({ webDir, behindMs: EVENING_BEHIND_MS, manualSync: true });
    const context = await browser.newContext({
      viewport: { width, height }, colorScheme: "dark", isMobile: phone, hasTouch: phone,
      reducedMotion: "reduce", locale: "ja-JP", timezoneId: "Asia/Tokyo",
    });
    try {
      await playEvening(house);
      await house.advance(Date.now() - house.now());
      await context.route(`${PERSON_AVATAR}**`, route => route.abort());
      const page = await context.newPage();
      page.setDefaultTimeout(5_000);
      const shot = (state: string) => page.screenshot({ path: path.join(out, `${name}-${state}.png`), animations: "disabled" });
      await page.goto(`${house.origin}/auth/github/start?as=lee`);
      await page.getByRole("button", { name: "ペネロペのプロフィールを開く", exact: true }).click();
      const role = phone ? "dialog" : "complementary";
      const profile = page.getByRole(role, { name: "ペネロペのプロフィール", exact: true });
      const sleep = profile.getByRole("button", { name: "寝かせる" });
      await sleep.waitFor();
      await shot("profile");
      await sleep.click();
      const dialog = page.getByRole("dialog", { name: "ペネロペを寝かせますか？" });
      const field = dialog.getByLabel("起きる時刻");
      const initial = await field.inputValue();
      const confirm = dialog.getByRole("button", { name: "寝かせる" });
      await page.waitForFunction(() => {
        const dialog = document.querySelector("dialog[open]:has(.sleep-confirm)");
        return dialog && Number(getComputedStyle(dialog).opacity) >= 0.99;
      });
      await shot("confirm");
      const outside = await field.evaluate((input: HTMLInputElement) => {
        const date = new Date(input.value);
        date.setHours(date.getHours() + 5);
        return new Date(date.getTime() - date.getTimezoneOffset() * 60_000).toISOString().slice(0, 16);
      });
      await field.fill(outside);
      assert.ok(await confirm.isDisabled());
      await shot("range");
      await field.fill(initial);
      const accepted = page.waitForResponse(response => new URL(response.url()).pathname === "/api/agents/penelope/sleep");
      if (phone) await confirm.tap();
      else await confirm.press("Enter");
      assert.equal((await accepted).status(), 202);
      await profile.getByText("就寝を依頼中").waitFor();
      await shot("pending");
      await house.agent("penelope").sync();
      await profile.getByText(/^寝つく間・/).waitFor();
      assert.ok(await profile.getByRole("button", { name: "起こす" }).isDisabled());
      await shot("falling-asleep");
      assert.equal(await page.evaluate(async () => (await fetch("/api/agents/myao/residence", { method: "DELETE" })).status), 204);
      await page.goto(`${house.origin}/#/dm/myao`);
      await page.locator(".dm-thread header").getByRole("button", { name: "ミャオのプロフィールを開く" }).click();
      const detached = page.getByRole(role, { name: "ミャオのプロフィール", exact: true });
      await detached.getByText("家を離れている").waitFor();
      assert.equal(await detached.getByRole("button", { name: "部屋へ移す" }).count(), 0);
      assert.ok(await detached.getByRole("button", { name: "寝かせる" }).isEnabled());
      await shot("detached");
    } finally {
      await context.close();
      await house.close();
    }
  }
} finally {
  await browser.close();
}
