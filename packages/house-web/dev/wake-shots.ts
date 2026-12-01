import assert from "node:assert/strict";
import { mkdirSync } from "node:fs";
import path from "node:path";

import { chromium } from "playwright-core";

import { buildUi } from "../build.ts";
import { PERSON_AVATAR, startFakeHouse } from "./house.ts";

const executablePath = process.env.CHROMIUM;
const out = process.argv[2];
if (!executablePath || !out) throw new Error("usage: CHROMIUM=<path to chrome> node --conditions=penelope-source dev/wake-shots.ts <directory>");
mkdirSync(out, { recursive: true });

const webDir = path.join(import.meta.dirname, "../dist");
await buildUi(webDir, { minify: true, nodeEnv: "production" });
const browser = await chromium.launch({ executablePath, args: ["--no-sandbox", "--disable-crash-reporter", "--no-zygote"] });
try {
  for (const [name, width, height] of [["phone", 390, 844], ["desktop", 1400, 900]] as const) {
    const phone = name === "phone";
    const house = await startFakeHouse({ webDir });
    const context = await browser.newContext({
      viewport: { width, height }, colorScheme: "dark", deviceScaleFactor: 1, isMobile: phone, hasTouch: phone,
      reducedMotion: "reduce", timezoneId: "Asia/Tokyo",
    });
    await context.route(`${PERSON_AVATAR}**`, (route) => route.fulfill({
      contentType: "image/svg+xml", body: '<svg xmlns="http://www.w3.org/2000/svg" width="64" height="64"><circle cx="32" cy="32" r="32" fill="#2d6a4f"/></svg>',
    }));
    try {
      const resident = house.agent("natsumi");
      const sleep = { wake_at: new Date(house.now() + 6 * 60 * 60_000).toISOString() };
      await resident.enter("natsumi-room");
      await resident.sync({ mood: null, sleepiness: 90, sleep: { state: "falling_asleep", ...sleep } });
      const page = await context.newPage();
      await page.goto(`${house.origin}/auth/github/start?as=lee`);
      await page.getByRole("button", { name: "なつみのプロフィールを開く", exact: true }).click();
      const profile = page.getByRole(phone ? "dialog" : "complementary", { name: "なつみのプロフィール", exact: true });
      const wake = profile.getByRole("button", { name: "起こす", exact: true });
      const shot = (state: string) => page.screenshot({ path: path.join(out, `${name}-${state}.png`) });
      await profile.getByText("記憶を整理しています", { exact: true }).waitFor();
      assert.ok(await wake.isDisabled());
      await shot("organizing");

      await resident.sync({ mood: null, sleepiness: 90, sleep: { state: "asleep", ...sleep } });
      await profile.getByText("記憶を整理しています", { exact: true }).waitFor({ state: "hidden" });
      assert.ok(await wake.isEnabled());
      await shot("asleep");

      const confirm = page.getByRole("alertdialog", { name: "なつみを起こしますか？" });
      await wake.click();
      await confirm.waitFor();
      if (phone) {
        await page.waitForFunction(() => {
          const dialog = document.querySelector('dialog[open][role="alertdialog"]');
          return dialog !== null && Number(getComputedStyle(dialog).opacity) >= 0.99;
        });
        await shot("confirmation");
      }
      await confirm.getByRole("button", { name: "やめる" }).click();
      await confirm.waitFor({ state: "hidden" });
      assert.equal(house.statusOf("natsumi")?.sleep.state, "asleep");
      await wake.click();
      const accepted = page.waitForResponse((response) => new URL(response.url()).pathname === "/api/agents/natsumi/wake");
      await confirm.getByRole("button", { name: "起こす" }).click();
      assert.equal((await accepted).status(), 202);
      await resident.sync();
      await profile.getByText("起きている", { exact: true }).waitFor();
      assert.equal(await wake.count(), 0);
      await shot("awake");
    } finally {
      await context.close();
      await house.close();
    }
  }
} finally {
  await browser.close();
}
