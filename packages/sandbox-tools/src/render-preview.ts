import { spawnSync } from "node:child_process";
import { constants, mkdtempDisposableSync } from "node:fs";
import { open, readdir, rename, rm, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";

import { chromium } from "playwright-core";

import type { HouseWidgetInput } from "@penelope/contract";
import type { WidgetPreview as Preview } from "@penelope/house-widgets";
import type { WidgetImage } from "@penelope/house-widgets/images";

declare const WidgetPreview: { render(widget: Preview, author: string): Promise<number> };

async function screenshot(widget: Preview, executablePath: string, home: string, author: string) {
  const browser = await chromium.launch({
    executablePath,
    env: { HOME: home, TMPDIR: home },
    chromiumSandbox: false,
    args: ["--no-zygote", "--disable-gpu", "--host-resolver-rules=MAP * ~NOTFOUND"],
  });
  try {
    const page = await browser.newPage({
      viewport: { width: 360, height: 1 }, locale: "ja-JP", colorScheme: "light",
      timezoneId: Intl.DateTimeFormat().resolvedOptions().timeZone,
      offline: true, serviceWorkers: "block",
    });
    let failure: string | undefined;
    page.on("pageerror", error => { failure = error.message; });
    await page.route("**/*", route => {
      failure = "Widget preview cannot load external resources";
      return route.abort();
    });
    await page.setContent(`<!doctype html><html lang="ja">
      <meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; font-src data:; img-src data:">
      <body><div id="root"></div></body></html>`);
    await page.addStyleTag({ path: join(import.meta.dirname, "../dist/preview.css") });
    await page.addScriptTag({ path: join(import.meta.dirname, "../dist/preview.js") });
    const height = await page.evaluate(({ input, author }) => WidgetPreview.render(input, author).catch((error: unknown) =>
      error instanceof Error ? error.message : "Could not render the widget"), { input: widget, author });
    if (typeof height === "string") return height;
    if (height > 8000) return "Widget exceeds the preview height limit of 8000 px";
    await page.setViewportSize({ width: 360, height });
    const png = await page.screenshot();
    return failure ?? png;
  } finally {
    await browser.close();
  }
}

export async function renderPreview(widget: HouseWidgetInput, files: Map<string, WidgetImage>, output: string, executablePath = "/usr/lib/chromium/chromium-headless-shell", author = "作者") {
  await using lock = await open("/tmp/house-widget-preview.lock", constants.O_CREAT | constants.O_NOFOLLOW | constants.O_NONBLOCK, 0o600);
  // flock locks the open file description shared with this process, not the lock file's existence.
  const result = spawnSync("/usr/bin/flock", ["-n", "3"], { stdio: ["ignore", "ignore", "ignore", lock.fd], timeout: 1000 });
  if (result.status === 1) throw new Error("Another widget preview is running");
  if (result.status !== 0) throw new Error("Cannot lock widget preview");

  // A killed CLI cannot dispose its temporary HOME and Playwright profile.
  for (const entry of await readdir("/tmp", { withFileTypes: true })) {
    if (entry.isDirectory() && /^penelope-widget-preview-[a-zA-Z0-9]{6}$/.test(entry.name)) {
      await rm(join("/tmp", entry.name), { recursive: true, force: true });
    }
  }
  using home = mkdtempDisposableSync("/tmp/penelope-widget-preview-");
  const previous = process.env.TMPDIR;
  process.env.TMPDIR = home.path;
  process.once("exit", home.remove);
  try {
    const images = Object.fromEntries(Array.from(files, ([name, { width, height, mime, bytes }]) =>
      [name, { width, height, src: `data:${mime};base64,${bytes.toString("base64")}` }]));
    const png = await screenshot({ ...widget, images }, executablePath, home.path, author);
    if (typeof png === "string") return png;
    using dir = mkdtempDisposableSync(join(dirname(output), ".preview-"));
    const temporary = join(dir.path, "widget.png");
    await writeFile(temporary, png);
    await rename(temporary, output);
  } finally {
    if (previous === undefined) delete process.env.TMPDIR;
    else process.env.TMPDIR = previous;
    process.off("exit", home.remove);
  }
}
