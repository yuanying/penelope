import assert from "node:assert/strict";
import { test } from "node:test";

import { jsonTimesIn, timeIn } from "@penelope/contract";

test("timeIn leaves a non-string timestamp unchanged", () => {
  assert.equal(timeIn("Asia/Tokyo")(JSON.parse("null")), null);
});

test("only complete, representable RFC 3339 instants in JSON values change time zone", () => {
  const fields = {
    otherZone: "2026-12-05T06:00:00+01:00",
    prose: "Measured at 2026-12-05T05:00:00Z",
    date: "2026-12-05",
    invalid: "2026-02-30T05:00:00Z",
    notRfc3339: "2026-12-05 05:00:00Z",
    historical: "0001-01-01T00:00:00Z",
    number: 1796446800,
  };
  const value = {
    "2026-12-05T05:00:00Z": ["2026-12-05T05:00:00.123456789Z", fields],
    after: null,
  };
  const original = JSON.stringify(value);
  const output = jsonTimesIn("Asia/Tokyo")(value);
  assert.equal(JSON.stringify(output), JSON.stringify({
    ...value,
    "2026-12-05T05:00:00Z": ["2026-12-05T14:00:00.123456789+09:00", { ...fields, otherZone: "2026-12-05T14:00:00+09:00" }],
  }));
  assert.equal(JSON.stringify(value), original);
});
