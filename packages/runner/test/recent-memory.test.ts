import assert from "node:assert/strict";
import { test } from "node:test";

import { recentMemoryFiles } from "../src/recent-memory.ts";

test("local Monday includes the week that just ended, even across New Year", () => {
  const midnight = Date.parse("2027-01-03T15:00:00Z");
  const monday = recentMemoryFiles(midnight, "Asia/Tokyo");
  assert.deepEqual(monday.days.map(({ day }) => day), [
    "2027-01-04", "2027-01-03", "2027-01-02", "2027-01-01", "2026-12-31", "2026-12-30", "2026-12-29",
  ]);
  assert.deepEqual(monday.weeks.map(({ start, end }) => [start, end]), [
    ["2026-12-28", "2027-01-03"], ["2026-12-21", "2026-12-27"],
    ["2026-12-14", "2026-12-20"], ["2026-12-07", "2026-12-13"],
  ]);
  const sunday = recentMemoryFiles(midnight - 1, "Asia/Tokyo");
  assert.equal(sunday.weeks[0]?.end, "2026-12-27");
});

test("midweek the days span the short daylight saving day but weeks still end on Sunday", () => {
  const files = recentMemoryFiles(Date.parse("2027-03-17T04:15:00Z"), "America/New_York");
  assert.equal(files.days.at(-1)?.day, "2027-03-11");
  assert.equal(files.weeks[0]?.end, "2027-03-14");
});
