import assert from "node:assert/strict";
import { test } from "node:test";

import sharp from "sharp";
import { readWidgetUpload } from "../src/images.ts";

const pixel = "R0lGODdhAwACAIEAAP8AAAAAAAAAAAAAACwAAAAAAwACAAAIBgABCBwYEAA7";

async function check(...files: string[]) {
  const images = Object.fromEntries(files.map((file, i) => [String(i), file]));
  const components = Object.keys(images).map(asset => ({ component: "Image", asset }));
  return (await readWidgetUpload({ components, images })).problems;
}

test("widget uploads cannot exceed four assets, 512 KiB per file or 1 MiB combined", async () => {
  assert.deepEqual(await check(pixel, pixel, pixel, pixel), []);
  assert.ok((await check(pixel, pixel, pixel, pixel, pixel)).length);
  const large = Buffer.alloc(512 * 1024 + 1).toString("base64");
  assert.match((await check(large))[0]!.message, /512/);
  const half = Buffer.alloc(512 * 1024).toString("base64");
  assert.match((await check(half, half, pixel))[0]!.message, /1 MiB/);
});

test("widget images must be decodable static rasters within both side limits", async () => {
  for (const format of ["png", "jpeg", "gif", "webp"] as const) {
    const image = sharp({ create: { width: 2049, height: 1, channels: 3, background: "green" } });
    const wide = await image.toFormat(format).toBuffer();
    assert.ok((await check(wide.toString("base64"))).length);
    const small = await image.resize(16, 16).toFormat(format).toBuffer();
    assert.deepEqual(await check(small.toString("base64")), []);
    assert.ok((await check(small.subarray(0, 20).toString("base64"))).length);
  }
});

test("a small declared GIF canvas cannot hide an oversized frame", async () => {
  const forged = Buffer.from(pixel, "base64");
  forged.writeUInt16LE(65535, forged.indexOf(0x2c) + 5);
  assert.ok((await check(forged.toString("base64"))).length);
});
