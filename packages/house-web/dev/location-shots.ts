import assert from "node:assert/strict";
import { mkdirSync } from "node:fs";
import path from "node:path";

import { chromium, type Locator, type Page } from "playwright-core";

import { EVENING_BEHIND_MS, PERSON_AVATAR, playEvening, startFakeHouse } from "./house.ts";

const executablePath = process.env.CHROMIUM;
const output = process.argv[2];
if (!executablePath || !output) throw new Error("usage: CHROMIUM=<path> node --conditions=penelope-source dev/location-shots.ts <directory> (build first)");
mkdirSync(output, { recursive: true });
const browser = await chromium.launch({ executablePath, args: ["--no-sandbox", "--disable-crash-reporter", "--no-zygote"] });
const house = await startFakeHouse({ webDir: path.join(import.meta.dirname, "../dist"), behindMs: EVENING_BEHIND_MS, withLocationScenes: true });
const phone = { width: 390, height: 844 };
const desktop = { width: 1400, height: 800 };
const place = "鎌倉・長谷のあたり";
const errors: string[] = [];

async function open(viewport = phone, colorScheme: "light" | "dark" = "light", as = "lee") {
  const isMobile = viewport.width < 768;
  const context = await browser.newContext({ viewport, colorScheme, hasTouch: isMobile, isMobile, deviceScaleFactor: 2 });
  await context.route(`${PERSON_AVATAR}**`, (route) => route.fulfill({
    contentType: "image/svg+xml",
    body: '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64"><rect width="64" height="64" fill="#61736c"/><circle cx="32" cy="26" r="11" fill="#e4ebe8"/><path d="M10 64a22 22 0 0 1 44 0z" fill="#e4ebe8"/></svg>',
  }));
  const page = await context.newPage();
  page.setDefaultTimeout(8_000);
  page.on("pageerror", (error) => errors.push(error.message));
  await page.goto(`${house.origin}/auth/github/start?as=${as}`);
  await page.getByRole("article", { name: "出かけている" }).waitFor();
  return page;
}
const away = (page: Page) => page.getByRole("article", { name: "出かけている" });
const profile = (page: Page, name: string) => page.getByRole("button", { name: `${name}のプロフィールを開く`, exact: true }).first().click();
const closeProfile = (page: Page) => page.getByRole("button", { name: "プロフィールを閉じる" }).click();
const together = (scope: Page | Locator) => scope.getByRole("button", { name: "一緒に出かける" });
const scene = (name: string) => fetch(`${house.origin}/__dev/location/${name}`, { redirect: "manual" });
const direct = (page: Page) => page.getByRole("link", { name: "さやかとの1対1を開く" }).click();
const back = (page: Page) => page.getByRole("button", { name: "間取りに戻る" }).click();

async function shot(page: Page, name: string) {
  await page.evaluate(async () => { await document.fonts.ready; });
  await page.screenshot({ path: path.join(output!, `${name}.png`), animations: "disabled" });
  console.log(name);
}

try {
  await playEvening(house);
  await house.seedLocation?.();
  const page = await open();
  const sheet = page.getByRole("dialog");
  await profile(page, "Lee ");
  await sheet.getByText(place).waitFor();
  await sheet.getByText("ほか 2 件").waitFor();
  await shot(page, "a-own-profile-place");
  await sheet.getByText("ほか 2 件").click();
  await sheet.getByRole("region", { name: "座標を頼んだ記録" }).scrollIntoViewIfNeeded();
  await shot(page, "c-coordinate-reads");

  await sheet.evaluate((element) => element.scrollTo(0, 0));
  await scene("missing");
  await sheet.getByText(/まだ届いていないか、24 時間以上/).waitFor();
  await shot(page, "b1-unknown-missing");
  await scene("no-sender");
  await sheet.getByText(/居場所を送る iPhone がありません/).waitFor();
  await shot(page, "b2-unknown-no-sender");
  await scene("known");
  await closeProfile(page);

  await page.getByRole("button", { name: "Lee（自分）のメニュー" }).click();
  await page.getByRole("menuitem", { name: "端末" }).click();
  await page.getByText("居場所の送り手").waitFor();
  await shot(page, "d-location-device");
  await page.getByRole("button", { name: "閉じる", exact: true }).click();

  await profile(page, "ペネロペ");
  await sheet.getByText(/ペネロペが「居間」にいる間/).waitFor();
  await shot(page, "e2-agent-in-room");
  await closeProfile(page);
  await profile(page, "さやか");
  await shot(page, "e1-available");
  await scene("unsupported");
  await together(sheet).click();
  await sheet.getByText(/配置は一緒に出かける機能に対応していません/).waitFor();
  await shot(page, "e4-deployment-unsupported");
  await scene("known");
  await sheet.getByText(/空きがあれば同じ部屋に入ります/).waitFor();
  await together(sheet).click();
  await sheet.getByText("Lee と一緒にいる", { exact: true }).waitFor();
  await shot(page, "g1-companion-profile");
  await closeProfile(page);
  await away(page).scrollIntoViewIfNeeded();
  await shot(page, "f-floor-together");
  await direct(page);
  await page.getByText("一緒にいる間は、外出先の会話で話します。").waitFor();
  await shot(page, "g2-companion-direct");
  await page.getByRole("button", { name: "さやかを一緒から外す" }).click();
  await together(page).waitFor();
  await shot(page, "g3-direct-offer");
  await together(page).click();
  await page.getByRole("button", { name: "さやかを一緒から外す" }).waitFor();
  await back(page);

  const pc = await open(desktop);
  await away(pc).scrollIntoViewIfNeeded();
  await shot(pc, "i1-desktop-floor");
  await profile(pc, "Lee ");
  await pc.getByRole("heading", { name: "居場所" }).waitFor();
  await shot(pc, "i2-desktop-own-profile");
  await closeProfile(pc);
  await pc.getByRole("button", { name: "間取りを畳む" }).click();
  await pc.getByText("Lee と一緒にいる", { exact: true }).scrollIntoViewIfNeeded();
  await shot(pc, "i3-desktop-folded");

  const dark = await open(phone, "dark");
  await away(dark).scrollIntoViewIfNeeded();
  await shot(dark, "j1-dark-floor");
  await profile(dark, "Lee ");
  await dark.getByRole("heading", { name: "居場所" }).waitFor();
  await shot(dark, "j2-dark-own-profile");
  await closeProfile(dark);
  await profile(dark, "さやか");
  await shot(dark, "j3-dark-companion-profile");
  const darkPc = await open(desktop, "dark");
  await away(darkPc).scrollIntoViewIfNeeded();
  await shot(darkPc, "j4-dark-desktop");

  const sam = await open(phone, "light", "sam");
  await away(sam).scrollIntoViewIfNeeded();
  assert.equal(await away(sam).getByText(place).count(), 0);
  assert.equal(await away(sam).getByText("Lee と一緒にいる", { exact: true }).count(), 0);
  await shot(sam, "k-guest-floor");

  await page.getByRole("button", { name: "居間に入る" }).click();
  await page.locator(".timeline-move").last().filter({ hasText: "さやかが居間に来た" }).waitFor();
  await shot(page, "h1-return-room");
  await back(page);
  await profile(page, "Lee ");
  await sheet.getByText("部屋にいる間は共有していません").waitFor();
  await shot(page, "a2-in-room");
  await scene("no-sender");
  await sheet.getByText(/送り手の iPhone を選ぶと/).waitFor();
  await shot(page, "a3-in-room-no-sender");
  await closeProfile(page);
  await house.agent("sayaka").leave();
  await house.agent("myao").leave();
  await profile(page, "さやか");
  await sheet.getByText(/自分が「居間」にいる間/).waitFor();
  await shot(page, "e3-owner-in-room");
  await closeProfile(page);
  await direct(page);
  await page.getByRole("heading", { name: "さやかとの1対1" }).waitFor();
  assert.equal(await together(page).count(), 0);
  await shot(page, "e5-direct-owner-in-room");
  await back(page);
  await page.getByRole("button", { name: /居間の会話を開く/ }).last().click();
  await page.getByRole("button", { name: "この部屋の住人を見る" }).click();
  await sheet.getByRole("button", { name: "部屋を出る" }).click();
  await profile(page, "さやか");
  await together(sheet).click();
  await sheet.getByText("Lee と一緒にいる", { exact: true }).waitFor();
  await closeProfile(page);
  await page.getByRole("button", { name: "風呂に入る" }).click();
  await page.getByText("風呂は満員だったので、さやかは一緒に入れず、出かけたままです。").waitFor();
  await shot(page, "h2-return-full");
  assert.deepEqual(errors, []);
} finally {
  await browser.close();
  await house.close();
}
