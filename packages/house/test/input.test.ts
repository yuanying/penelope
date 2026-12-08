import assert from "node:assert/strict";
import { test } from "node:test";

import { sampleBytesOf } from "../src/input.ts";

test("a wardrobe sample needs the WebP signature but not a complete image", () => {
  const header = Buffer.from("RIFF\0\0\0\0WEBP");
  assert.deepEqual(sampleBytesOf({ data: header.toString("base64") }), header);
});
