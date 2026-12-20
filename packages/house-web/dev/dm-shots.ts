// CHROMIUM=... node --conditions=penelope-source dev/dm-shots.ts <directory> [width]
import assert from "node:assert/strict";
import { mkdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { chromium } from "playwright-core";
import { buildUi } from "../build.ts";
import { EVENING_BEHIND_MS, PERSON_AVATAR, playEvening, startFakeHouse } from "./house.ts";

const executablePath = process.env.CHROMIUM;
const out = process.argv[2];
if (!executablePath || !out) throw new Error("CHROMIUM and output directory required");
mkdirSync(out, { recursive: true });
const webDir = path.join(import.meta.dirname, "../dist/dm-shots");
await buildUi(webDir, { minify: true, nodeEnv: "production" });
const browser = await chromium.launch({ executablePath, args: ["--no-sandbox", "--disable-crash-reporter", "--no-zygote"] });
const problems: string[] = [];
const widths = process.argv[3] ? [Number(process.argv[3])] : [1400, 1100, 768, 390];
try {
  for (const width of widths) {
    const phone = width < 768;
    const house = await startFakeHouse({ webDir, behindMs: EVENING_BEHIND_MS, withLocationScenes: true, withDmScenes: true, manualSync: true });
    const context = await browser.newContext({ viewport: { width, height: phone ? 844 : 800 }, deviceScaleFactor: 2,
      colorScheme: "light", isMobile: phone, hasTouch: phone, locale: "ja-JP", timezoneId: "Asia/Tokyo" });
    try {
      await playEvening(house, { long: true });
      await house.agent("penelope").ask("calendar");
      await house.agent("aki").ask("mail");
      await house.seedLocation!();
      await house.seedDms!();
      await context.route(`${PERSON_AVATAR}**`, (route) => route.fulfill({ contentType: "image/svg+xml", body:
        '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64"><rect width="64" height="64" fill="#2d6a4f"/><circle cx="32" cy="26" r="11" fill="#d8f3dc"/><path d="M10 64a22 22 0 0 1 44 0z" fill="#d8f3dc"/></svg>' }));
      const page = await context.newPage();
      page.setDefaultTimeout(5000);
      page.on("pageerror", (error) => problems.push(error.message));
      let signedOut = false;
      page.on("console", (message) => {
        if (signedOut && message.text().includes("401 (Unauthorized)")) return;
        if (message.type() === "error") problems.push(message.text());
      });
      const shot = async (scene: string) => {
        await page.mouse.move(0, 0);
        await page.evaluate(async () => {
          await document.fonts.ready;
          await Promise.all(Array.from(document.images, (image) => image.decode().catch(() => {})));
          await new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done)));
        });
        await page.screenshot({ path: path.join(out, `${scene}-${width}.png`), animations: "disabled" });
        console.log(scene, width);
      };
      const button = (name: string) => page.getByRole("button", { name, exact: true });
      const go = async (id: string) => {
        await page.goto(house.origin + "/#/dm/" + id);
        await page.locator(".dm-thread .speech-text").last().waitFor();
      };
      const confirm = async (label: string, scene: string, accept = false) => {
        await button(label).click();
        const dialog = page.getByRole("alertdialog");
        await dialog.waitFor();
        await shot(scene);
        if (accept) await dialog.getByRole("button", { name: new RegExp(label === "停止" ? "を停止する$" : "を" + label + "$") }).click();
        else await page.keyboard.press("Escape");
        await dialog.waitFor({ state: "hidden" });
      };
      await page.goto(house.origin + "/auth/github/start?as=lee");
      const dm = page.locator(".dm-thread");
      const dmButton = (name: string) => dm.getByRole("button", { name, exact: true });
      const entry = page.locator(".dm-entry");
      await entry.getByText("3", { exact: true }).waitFor();
      await page.locator(".approval-entry").waitFor();
      await page.getByText("もう少し海沿いを歩こうか。").waitFor({ state: phone ? "hidden" : "visible" });
      const account = button("Lee（自分）のプロフィールを開く");
      await account.click();
      await button("一言を書く").click();
      await page.getByRole("textbox", { name: "一言" }).fill("海辺を散歩中");
      await button("保存").click();
      await button("一言を編集").waitFor();
      await shot("30-self");
      await button("プロフィールを閉じる").click();
      await page.locator(".profile").waitFor({ state: "hidden" });
      await page.waitForFunction(() => document.activeElement?.classList.contains("plan-me"));
      const floor = page.locator(".plan-scroll");
      await floor.evaluate(el => el.scrollTop = 0);
      await shot("01-house");
      const before = await entry.boundingBox();
      const end = await floor.evaluate(el => {
        el.scrollTop = el.scrollHeight;
        return el.scrollTop;
      });
      assert.ok(end > 0, "the plan actually scrolls");
      assert.deepEqual(await entry.boundingBox(), before);
      await shot("29-floor-end");
      await floor.evaluate(el => el.scrollTop = 0);
      await page.getByRole("button", { name: /承認待ち 2 件/ }).click();
      await page.getByRole(width >= 1200 ? "complementary" : "dialog", { name: "承認の窓口" }).waitFor();
      await shot("28-approvals");
      await button("窓口を閉じる").click();
      const living = page.getByRole("button", { name: /^居間を覗く/ });
      await living.click();
      const peek = page.getByRole("region", { name: "覗いている部屋" });
      await peek.getByText("そのまま寝ちゃいそうだね", { exact: true }).waitFor();
      await shot("23-peek");
      await button("覗くのをやめる").click();
      await peek.waitFor({ state: "hidden" });
      await entry.click();
      await page.locator(".dm-row").first().waitFor();
      assert.deepEqual(await page.locator(".dm-row .unread").allInnerTexts(), ["2", "1"]);
      await shot("02-list");
      await page.locator('.dm-row[href="#/dm/penelope"]').click();
      await page.getByText("待ち合わせは、いつもの橋のところでどう？").waitFor();
      await shot("03-room");
      await page.locator(".dm-thread .room-head").getByRole("button", { name: "ペネロペのプロフィールを開く" }).click();
      const profile = page.getByRole(width >= 1200 ? "complementary" : "dialog", { name: "ペネロペのプロフィール" });
      await profile.waitFor();
      await shot("24-profile");
      await profile.getByRole("button", { name: "プロフィールを閉じる" }).click();
      await profile.waitFor({ state: "hidden" });
      await confirm("家から離す", "04-leave");
      await dmButton("DM 一覧に戻る").click();
      await page.locator('.dm-row[href="#/dm/myao"]').click();
      await page.locator(".dm-thread .speech-text").last().waitFor();
      await shot("05-detached");
      await page.getByLabel("ミャオへの DM").fill("楽しみにしてる！");
      await dmButton("送信").click();
      await page.getByText("楽しみにしてる！", { exact: true }).waitFor();
      await confirm("家に戻す", "06-join");
      await house.agent("myao").sync({ ...house.statusOf("myao")!, activity: "thinking" });
      await page.locator(".presence-activity").waitFor();
      await confirm("停止", "07-stop");
      await go("natsumi");
      await shot("08-stopped");
      await confirm("再開する", "09-resume");
      await go("aki");
      await page.getByText("寝ています。起きたら届きます").waitFor();
      await shot("10-sleep");
      await page.getByLabel("アキへの DM").fill("ありがとう。これ、今日見つけたよ。");
      await dm.getByLabel("画像・PDF を添付する").setInputFiles({ name: "しおり.webp", mimeType: "image/webp",
        buffer: readFileSync(new URL("../../../assets/avatars/aki/icons/happy.webp", import.meta.url)) });
      await page.getByText("しおり.webp").waitFor();
      await shot("11-attachment");
      await dmButton("送信").click();
      await page.locator(".speech-image").waitFor();
      await go("sora");
      await shot("12-away");
      await go("sayaka");
      await shot("13-together");
      await page.getByLabel("さやかへの DM").fill("ほかの人には内緒にしてね。");
      await dmButton("送信").click();
      await page.getByText("ほかの人には内緒にしてね。", { exact: true }).waitFor();
      await page.emulateMedia({ colorScheme: "dark" });
      await go("penelope");
      await shot("14-dark");

      // Exercise real writes: a private line survives moves but never appears in the living room.
      const field = page.getByLabel("ペネロペへの DM");
      await field.fill("二人だけの話だよ");
      await dmButton("送信").click();
      await page.locator(".speech-text").getByText("二人だけの話だよ").waitFor();
      await house.advance(0);
      await page.clock.install();
      await confirm("家から離す", "15-dark-leave", true);
      await button("停止").waitFor();
      await confirm("停止", "16-dark-stop", true);
      await page.getByText("停止を依頼中").waitFor();
      await shot("21-stopping");
      await house.agent("penelope").sync();
      await button("再開する").waitFor();
      assert.equal(await page.locator(".dm-thread [contenteditable=true]").count(), 0);
      await button("再開する").click();
      await page.getByRole("alertdialog").getByText("ペネロペを再開する", { exact: true }).click();
      await page.getByText("再開を依頼中").waitFor();
      await house.agent("penelope").sync();
      await button("家に戻す").waitFor();
      await page.getByText(/停止依頼の期限/).waitFor();
      await shot("22-return-wait");
      await house.advance(36_000);
      await page.clock.fastForward(36_000);
      await page.locator('button:not([aria-disabled=true])').filter({ hasText: /^家に戻す$/ }).click();
      await page.getByRole("alertdialog").getByText("ペネロペを家に戻す", { exact: true }).click();
      await button("家から離す").waitFor();
      await house.agent("penelope").enter("living");
      await dmButton("DM を閉じる").click();
      await page.emulateMedia({ colorScheme: "light" });
      if (!phone) await living.click();
      await button(!phone && width < 1200 ? "ここに入る" : "居間に入る").click();
      await button("@ 宛先").click();
      await page.getByRole("menuitem", { name: /ペネロペ/ }).click();
      await page.getByLabel("居間で話す", { exact: true }).fill("おはよう、みんな！");
      assert.equal(await page.getByText("二人だけの話だよ").count(), 0);
      await house.agent("penelope").say("living", "おはよう。パンが焼けたよ。");
      await page.getByText("おはよう。パンが焼けたよ。", { exact: true }).last().waitFor();
      await house.agent("penelope").dm({ text: "くるみパン、アキの分は取ってあるよ。" });
      await house.agent("myao").dm({ text: "写真、いま送ってもいい？" });
      await page.getByText("ミャオから DM が届きました").waitFor();
      assert.equal(await page.getByText("写真、いま送ってもいい？").count(), 0);
      await shot("20-arrival");
      await button("あとで").click();
      await shot("17-public");
      if (phone) {
        const bar = await page.locator(".desk-entries").boundingBox();
        const editor = await page.locator(".house-layer .room-bottom").boundingBox();
        assert.ok(bar && editor && editor.y + editor.height <= bar.y + 1);
      }
      if (phone) {
        await button("この部屋の住人を見る").click();
        await page.getByRole("dialog").waitFor();
        await shot("18-people");
      }
      const source = phone ? page.getByRole("dialog") : page.locator(".house-plan");
      await source.getByRole("link", { name: /ペネロペとの DM を開く/ }).click();
      await page.getByText("くるみパン、アキの分は取ってあるよ。").waitFor();
      await field.fill("ありがとう。お皿の下に手紙も置いておいたよ。");
      await shot("19-private-draft");
      if (phone) {
        const bar = await page.locator(".desk-entries").boundingBox();
        const editor = await dm.locator(".room-bottom").boundingBox();
        assert.ok(bar && editor && editor.y + editor.height <= bar.y + 1);
      }
      await dmButton("DM を閉じる").click();
      await dm.waitFor({ state: "hidden" });
      assert.equal(await page.getByLabel("居間で話す", { exact: true }).innerText(), "おはよう、みんな！");
      await button("ペネロペを宛先から外す").waitFor();
      const roomField = page.getByLabel("居間で話す", { exact: true });
      await roomField.focus();
      await entry.click();
      await page.locator(".dm-row").first().waitFor();
      await shot("25-list-over-room");
      await button("DM を閉じる").click();
      await page.waitForFunction(() => document.activeElement?.classList.contains("dm-entry"));
      if (width === 1400) {
        await page.getByRole("button", { name: /^風呂を覗く/ }).click();
        await peek.waitFor();
        const opener = page.getByRole("link", { name: /ペネロペとの DM を開く/ });
        await opener.click();
        await field.waitFor();
        await peek.waitFor({ state: "hidden" });
        await shot("26-replace-peek");
        await page.keyboard.press("Escape");
        await peek.waitFor();
        await page.waitForFunction(() => document.activeElement?.classList.contains("dm-entry"));
        await shot("27-restore-peek");
        await page.locator(".house-plan").getByRole("button", { name: "ペネロペのプロフィールを開く" }).click();
        await profile.getByRole("link", { name: "DM", exact: true }).click();
        await field.waitFor();
        await dmButton("DM を閉じる").click();
        await profile.waitFor();
        await page.waitForFunction(() => document.activeElement?.classList.contains("dm-entry"));
        await profile.getByRole("button", { name: "プロフィールを閉じる" }).click();
        await page.getByRole("button", { name: /承認待ち 2 件/ }).click();
        const approvals = page.getByRole("complementary", { name: "承認の窓口" });
        await approvals.waitFor();
        await entry.click();
        await approvals.waitFor({ state: "hidden" });
        await button("DM を閉じる").click();
        await page.locator(".dm-list").waitFor({ state: "hidden" });
        assert.equal(await approvals.isVisible(), false);
      }
      await page.goto(house.origin + "/auth/github/start?as=sam");
      await page.locator(".plan").waitFor();
      assert.equal(await page.locator(".dm-entry,.dm-link").count(), 0);
      await page.goto(house.origin + "/#/dm/myao");
      await page.getByText("この DM は開けません。").waitFor();
      if (phone) {
        signedOut = true;
        await context.clearCookies();
        await page.reload();
        const login = page.getByRole("link", { name: "GitHub でログイン" });
        await login.waitFor();
        signedOut = false;
        await login.click();
        await page.getByLabel("ミャオへの DM").waitFor();
      }
    } finally {
      await context.close();
      await house.close();
    }
  }
} finally {
  await browser.close();
}
assert.deepEqual(problems, []);
