import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { housePlaceOf, isHousePersonStatusNote } from "../src/index.ts";

// The house takes a place and a status note by these, and the house's plugin and screen check them again.
describe("a place's name", () => {
  it("is kept trimmed", () => {
    assert.equal(housePlaceOf("  Harbor "), "Harbor");
  });

  it("is refused with a control or format character, even one that trimming would drop", () => {
    for (const place of ["\tHarbor", "Harbor\n", "\ufeffHarbor", "Har\u200bbor", "Harbor\u2028"]) {
      assert.equal(housePlaceOf(place), undefined, JSON.stringify(place));
    }
  });
});

describe("a person's status note", () => {
  it("counts code points up to the limit", () => {
    assert.equal(isHousePersonStatusNote("\u{1fad6}".repeat(100)), true);
    assert.equal(isHousePersonStatusNote("\u{1fad6}".repeat(101)), false);
  });

  it("needs something visible and has no line break or bidi control", () => {
    for (const text of [" \u200b ", "a\nb", "a\u2028b", "a\u202eb", "a\u2066b"]) {
      assert.equal(isHousePersonStatusNote(text), false, JSON.stringify(text));
    }
  });
});
