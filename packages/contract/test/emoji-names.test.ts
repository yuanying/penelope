import assert from "node:assert/strict";
import { test } from "node:test";

import { isEmojiName } from "@penelope/contract/emoji-names";

test("either Slack name for a thumbs-up is accepted", () => {
  assert.equal(isEmojiName("+1"), true);
  assert.equal(isEmojiName("thumbsup"), true);
});

test("emoji names are matched as written, without case folding or colons", () => {
  assert.equal(isEmojiName("Coffee"), false);
  assert.equal(isEmojiName(":coffee:"), false);
});

test("inherited object properties are not emoji names", () => {
  assert.equal(isEmojiName("constructor"), false);
});
