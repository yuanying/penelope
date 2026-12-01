import assert from "node:assert/strict";
import { mkdirSync } from "node:fs";
import path from "node:path";

import { chromium, type Page } from "playwright-core";

import { EVENING_BEHIND_MS, playEvening, playOuting, startFakeHouse } from "./house.ts";
import { DEFAULT_PLACE } from "./location.ts";

const executablePath = process.env.CHROMIUM;
const output = process.argv[2];
if (!executablePath || !output) throw new Error("usage: CHROMIUM=<path> node --conditions=penelope-source dev/outing-shots.ts <directory> (build first)");
mkdirSync(output, { recursive: true });

const browser = await chromium.launch({ executablePath, args: ["--no-sandbox", "--disable-crash-reporter", "--no-zygote"] });
const heard: { id: string; text: string; addressed: boolean }[] = [];
const house = await startFakeHouse({
  webDir: path.join(import.meta.dirname, "../dist"), behindMs: EVENING_BEHIND_MS, withLocationScenes: true,
  onOutingDelivery: (id, { event, answer_via }) => {
    if (event.actor.kind === "person") heard.push({ id, text: event.text, addressed: answer_via !== undefined });
  },
});
const title = `外出先・${DEFAULT_PLACE}`;
const errors: string[] = [];
const recipients = (text: string) => heard.filter((item) => item.text === text)
  .sort((a, b) => a.id.localeCompare(b.id)).map(({ id, addressed }) => [id, addressed]);
const outing = (page: Page) => page.getByRole("region", { name: "外出先の会話", exact: true });
const back = (page: Page) => page.getByRole("button", { name: "間取りに戻る" }).click();
const openOutingButton = /^外出先(?:・.+)?の会話を開く/;
const openOuting = (page: Page) => page.getByRole("button", { name: openOutingButton }).click();
const direct = (page: Page) => page.getByRole("link", { name: "さやかとの1対1を開く" }).click();

async function open(width = 390, colorScheme: "light" | "dark" = "light", as = "lee") {
  const phone = width < 768;
  const context = await browser.newContext({ viewport: { width, height: phone ? 844 : 900 }, colorScheme, hasTouch: phone, isMobile: phone, deviceScaleFactor: phone ? 2 : 1 });
  await context.route("https://avatars.example.com/u/**", (route) => route.abort());
  const page = await context.newPage();
  page.setDefaultTimeout(7_000);
  page.on("pageerror", (error) => errors.push(error.message));
  await page.goto(`${house.origin}/auth/github/start?as=${as}`);
  await page.locator(".plan-tiles").waitFor();
  return page;
}

async function shot(page: Page, name: string) {
  await page.evaluate(async () => { await document.fonts.ready; });
  await page.screenshot({ path: path.join(output!, `${name}.png`), animations: "disabled" });
  console.log(name);
}

try {
  await playEvening(house);
  await house.seedLocation?.();
  await playOuting(house);

  const phone = await open();
  await phone.getByRole("button", { name: /外出先・.+の会話を開く.*2 件/ }).waitFor();
  await shot(phone, "01-phone-unread");
  await openOuting(phone);
  await outing(phone).getByRole("heading", { name: title }).waitFor();
  await outing(phone).getByText("さやかが合流しました").waitFor();
  await outing(phone).getByText("海まで歩いてみようか。夕方なら、きっと空がきれいだよ。").waitFor();
  await shot(phone, "08-phone-joins");
  const composer = phone.getByLabel(`${title}で話す`, { exact: true });
  await composer.fill("海まで、ふたりとも一緒に行こう。");
  await phone.getByRole("button", { name: "送信" }).click();
  await outing(phone).getByText("海まで、ふたりとも一緒に行こう。").waitFor();
  await house.advance(0);
  assert.deepEqual(recipients("海まで、ふたりとも一緒に行こう。"), [["penelope", false], ["sayaka", false]]);

  await composer.pressSequentially("@さや");
  await phone.getByRole("option", { name: /さやか/ }).click();
  await composer.fill("海の向こうの灯り、何だろう？");
  await phone.getByRole("button", { name: "送信" }).click();
  await outing(phone).getByText("海の向こうの灯り、何だろう？").waitFor();
  await house.advance(0);
  assert.deepEqual(recipients("海の向こうの灯り、何だろう？"), [["penelope", false], ["sayaka", true]]);
  await house.agent("sayaka").reply({ text: "あれは灯台だと思う。光がゆっくり回ってるね。", expression: "happy", to: ["lee"] });
  await outing(phone).getByText("あれは灯台だと思う。光がゆっくり回ってるね。").waitFor();
  await shot(phone, "02-phone-conversation");
  await back(phone);

  const pc = await open(1400);
  await outing(pc).getByText("あれは灯台だと思う。光がゆっくり回ってるね。").waitFor();
  await shot(pc, "03-desktop-conversation");
  await direct(pc);
  await pc.getByRole("link", { name: "一緒にいる間は、外出先の会話で話します。" }).waitFor();
  await pc.getByRole("button", { name: "間取りを畳む" }).click();
  await house.agent("penelope").reply({ text: "海の近くって、風が冷たいね。", expression: "thinking" });
  const rail = pc.getByRole("navigation", { name: "間取り" });
  const railOuting = rail.getByRole("button", { name: /外出先・.+の会話を開く.*1 件/ });
  await railOuting.waitFor();
  const badge = await railOuting.getByText("1", { exact: true }).boundingBox();
  const edge = await rail.boundingBox();
  assert.ok(badge && edge && badge.x + badge.width <= edge.x + edge.width, "the unread badge fits inside the rail");
  await shot(pc, "04-desktop-rail-unread");
  assert.equal(await railOuting.count(), 1);
  await pc.close();

  const dark = await open(390, "dark");
  await openOuting(dark);
  await outing(dark).getByText("海の近くって、風が冷たいね。").waitFor();
  await shot(dark, "05-phone-dark");
  await dark.close();

  await direct(phone);
  const link = phone.getByRole("link", { name: "一緒にいる間は、外出先の会話で話します。" });
  await link.waitFor();
  assert.equal(await phone.getByRole("button", { name: "送信" }).isDisabled(), true);
  await shot(phone, "06-phone-direct-link");
  await link.click();
  await outing(phone).getByRole("heading", { name: title }).waitFor();
  await outing(phone).getByRole("button", { name: "ペネロペのプロフィールを開く" }).first().click();
  const profile = phone.getByRole("dialog", { name: "ペネロペのプロフィール" });
  await profile.locator('.profile-portrait img[src$="/thinking.webp"]').waitFor();
  await profile.getByRole("button", { name: "プロフィールを閉じる" }).click();

  await back(phone);
  await phone.getByRole("button", { name: "居間に入る" }).click();
  await phone.getByLabel("居間で話す", { exact: true }).waitFor();
  await back(phone);
  await openOuting(phone);
  await outing(phone).getByText("Lee が家に帰りました").waitFor();
  await outing(phone).getByText("海の近くって、風が冷たいね。").waitFor();
  assert.equal(await outing(phone).getByRole("button", { name: "送信" }).count(), 0);
  await shot(phone, "07-phone-return-history");

  const sam = await open(390, "light", "sam");
  assert.equal(await sam.getByRole("button", { name: openOutingButton }).count(), 0);
  assert.equal((await sam.request.get(`${house.origin}/api/outing/history`)).status(), 404);
  assert.deepEqual(errors, []);
} finally {
  await browser.close();
  await house.close();
}
