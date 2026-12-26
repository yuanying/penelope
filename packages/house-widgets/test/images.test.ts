import assert from "node:assert/strict";
import { test } from "node:test";

import { readWidgetUpload } from "../src/images.ts";

function check(...files: string[]) {
  const images = Object.fromEntries(files.map((file, i) => [String(i), file]));
  const components = Object.keys(images).map(asset => ({ component: "Image", asset }));
  const header = () => ({ mime: "image/gif", width: 3, height: 2 });
  return readWidgetUpload({ components, images }, header).problems;
}

test("widget uploads cannot exceed four assets, 512 KiB per file or 1 MiB combined", () => {
  const pixel = "R0lGODdhAwACAIEAAP8AAAAAAAAAAAAAACwAAAAAAwACAAAIBgABCBwYEAA7";
  assert.deepEqual(check(pixel, pixel, pixel, pixel), []);
  assert.ok(check(pixel, pixel, pixel, pixel, pixel).length);
  const large = Buffer.alloc(512 * 1024 + 1).toString("base64");
  assert.match(check(large)[0]!.message, /512/);
  const half = Buffer.alloc(512 * 1024).toString("base64");
  assert.match(check(half, half, pixel)[0]!.message, /1 MiB/);
});
