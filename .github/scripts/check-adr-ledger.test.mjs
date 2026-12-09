// Checks when check-adr-ledger.mjs fails a build, on a throwaway docs/adr/
// of two ADRs, the second replacing a part of the first.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const script = join(dirname(fileURLToPath(import.meta.url)), "check-adr-ledger.mjs");

const consistent = {
  "0001-first.md": [
    "# 0001. First",
    "",
    "- Date: 2026-01-01",
    "- Status: Accepted（一部を ADR-0002 で置き換え）",
    "",
    "## Related ADRs",
    "",
    "- Superseded by（一部）: ADR-0002 Second（Decision 項 1 の一部）",
  ],
  "0002-second.md": [
    "# 0002. Second",
    "",
    "- Date: 2026-01-02",
    "- Status: Accepted",
    "",
    "## Related ADRs",
    "",
    "- Supersedes（一部）: ADR-0001 First（Decision 項 1 の一部）",
  ],
  "README.md": [
    "| 番号 | タイトル | Status |",
    "| --- | --- | --- |",
    "| 0001 | [First](0001-first.md) | Accepted（一部を ADR-0002 で置き換え） |",
    "| 0002 | [Second](0002-second.md) | Accepted |",
  ],
};

// A docs/adr/ of the consistent files, with some of them replaced.
function ledgerWith(changes) {
  const dir = mkdtempSync(join(tmpdir(), "adr-ledger-"));
  mkdirSync(join(dir, "docs/adr"), { recursive: true });
  for (const [name, lines] of Object.entries({ ...consistent, ...changes })) {
    if (lines) writeFileSync(join(dir, "docs/adr", name), `${lines.join("\n")}\n`);
  }
  return dir;
}

function check(dir) {
  return spawnSync(process.execPath, [script, dir], { encoding: "utf8" });
}

test("a ledger that agrees passes", (t) => {
  const dir = ledgerWith({});
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  assert.equal(check(dir).status, 0);
});

// The README is what a reader scans: a Status there that the file does not
// say misleads them.
test("a README Status that names another ADR than the file's fails", (t) => {
  const dir = ledgerWith({
    "README.md": consistent["README.md"].map((line) => line.replace("| Accepted（一部を ADR-0002 で置き換え） |", "| Accepted |")),
  });
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const { status, stdout } = check(dir);
  assert.notEqual(status, 0);
  assert.match(stdout, /^docs\/adr\/README\.md:3: /m);
});

// An Accepted decision with no code yet reads as built unless the README
// says so where the reader scans.
test("a README Status that drops the file's 未実装 fails", (t) => {
  const dir = ledgerWith({
    "0002-second.md": consistent["0002-second.md"].map((line) =>
      line.startsWith("- Status:") ? "- Status: Accepted（未実装）" : line),
  });
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const { status, stdout } = check(dir);
  assert.notEqual(status, 0);
  assert.match(stdout, /^docs\/adr\/README\.md:4: /m);
});

test("an ADR file without a README row fails", (t) => {
  const dir = ledgerWith({ "README.md": consistent["README.md"].slice(0, 3) });
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const { status, stdout } = check(dir);
  assert.notEqual(status, 0);
  assert.match(stdout, /^docs\/adr\/0002-second\.md: /m);
});

// A replacement written on one side only leaves the replaced ADR reading as
// if it were still whole.
test("a Supersedes without the other side's Superseded by fails", (t) => {
  const dir = ledgerWith({
    "0001-first.md": [...consistent["0001-first.md"].slice(0, 3), "- Status: Accepted"],
    "README.md": consistent["README.md"].map((line) => line.replace("Accepted（一部を ADR-0002 で置き換え）", "Accepted")),
  });
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const { status, stdout } = check(dir);
  assert.notEqual(status, 0);
  assert.match(stdout, /^docs\/adr\/0002-second\.md:8: /m);
});

test("a Superseded by that the Status does not name fails", (t) => {
  const dir = ledgerWith({
    "0001-first.md": consistent["0001-first.md"].map((line) => line.startsWith("- Status:") ? "- Status: Accepted" : line),
    "README.md": consistent["README.md"].map((line) => line.replace("Accepted（一部を ADR-0002 で置き換え）", "Accepted")),
  });
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const { status, stdout } = check(dir);
  assert.notEqual(status, 0);
  assert.match(stdout, /^docs\/adr\/0001-first\.md:4: /m);
});

// A part replaced by an ADR that is superseded itself is no longer in force,
// so the replaced ADR's Status does not have to carry it.
test("a part replaced by a superseded ADR need not be in the Status", (t) => {
  const dir = ledgerWith({
    "0001-first.md": consistent["0001-first.md"].map((line) => line.startsWith("- Status:") ? "- Status: Accepted" : line),
    "0002-second.md": [
      ...consistent["0002-second.md"].map((line) => line.startsWith("- Status:") ? "- Status: Superseded by ADR-0003" : line),
      "- Superseded by: ADR-0003 Third",
    ],
    "0003-third.md": [
      "# 0003. Third", "", "- Date: 2026-01-03", "- Status: Accepted", "", "## Related ADRs", "",
      "- Supersedes: ADR-0002 Second",
    ],
    "README.md": [
      ...consistent["README.md"].slice(0, 2),
      "| 0001 | [First](0001-first.md) | Accepted |",
      "| 0002 | [Second](0002-second.md) | Superseded by ADR-0003 |",
      "| 0003 | [Third](0003-third.md) | Accepted |",
    ],
  });
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  assert.equal(check(dir).status, 0, check(dir).stdout);
});
