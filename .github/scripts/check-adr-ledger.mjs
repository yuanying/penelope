// Fails when the ledger of the ADRs (docs/adr/) disagrees with itself.
//
//   node .github/scripts/check-adr-ledger.mjs [repository]
//
// What has to agree:
//
//   - docs/adr/README.md has one row per ADR file, and no row without a file.
//     The row's link names the file, its title is the file's title, and its
//     Status says what the file's `- Status:` says: the same first word
//     (Accepted, Superseded, ...), the same ADR numbers, and 未実装 in both or
//     in neither. 未実装 marks an Accepted decision, or a point of it, that
//     the code does not have yet.
//   - A replacement is written on both sides: `Supersedes: ADR-X` in one ADR
//     and `Superseded by: ADR-Y` in the other, both with （一部） when only a
//     part is replaced. The first ADR number of the line is the other side.
//   - The `- Status:` names every ADR that replaces this one. It is
//     Superseded exactly when a whole replacement is written. A part replaced
//     by an ADR that is itself superseded has lapsed with it, and the Status
//     need not name it.

import { readdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";

const root = resolve(process.argv[2] ?? ".");
const dir = join(root, "docs/adr");
const failures = [];
const fail = (where, message) => failures.push(`docs/adr/${where}: ${message}`);

const numbers = (text) => [...new Set([...text.matchAll(/ADR-(\d{4})/g)].map((match) => match[1]))].sort();
const kindOf = (status) => status.split(/[（( ]/)[0];
const same = (a, b) => a.length === b.length && a.every((x, i) => x === b[i]);
const unbuilt = (status) => status.includes("未実装");

const label = (superseded, part) => `${superseded ? "Superseded by" : "Supersedes"}${part ? "（一部）" : ""}`;

const MARK = /^- (Supersedes|Superseded by)(（一部）)?: (.*)$/;
const LOOSE_MARK = /^- [^:：]*supersed[^:：]*[:：]/i;

const adrs = new Map();
for (const file of readdirSync(dir).filter((name) => /^\d{4}-.+\.md$/.test(name)).sort()) {
  const number = file.slice(0, 4);
  const lines = readFileSync(join(dir, file), "utf8").split("\n");
  const title = lines[0].match(/^# (\d{4})\. (.+)$/);
  if (!title || title[1] !== number) fail(`${file}:1`, `the first line is not \`# ${number}. <title>\``);
  const statusLine = lines.findIndex((line) => line.startsWith("- Status: "));
  if (statusLine < 0) fail(file, "has no `- Status:` line");
  const status = statusLine < 0 ? "" : lines[statusLine].slice("- Status: ".length);
  const marks = [];
  lines.forEach((line, i) => {
    const mark = line.match(MARK);
    if (mark) {
      const other = mark[3].match(/ADR-(\d{4})/)?.[1];
      if (!other) fail(`${file}:${i + 1}`, `\`${mark[1]}\` names no ADR-NNNN`);
      else marks.push({ superseded: mark[1] === "Superseded by", part: Boolean(mark[2]), other, line: i + 1 });
    } else if (LOOSE_MARK.test(line)) {
      fail(`${file}:${i + 1}`, "write a replacement as `- Supersedes: ` or `- Superseded by: `, with （一部） before " +
        "the colon for a part");
    }
  });
  adrs.set(number, { file, title: title?.[2], status, statusLine: statusLine + 1, marks });
}

const rows = new Map();
readFileSync(join(dir, "README.md"), "utf8").split("\n").forEach((line, i) => {
  if (!/^\| \d{4} \|/.test(line)) return;
  const row = line.match(/^\| (\d{4}) \| \[(.+)\]\((\d{4}-[^)]+\.md)\) \| (.+) \|$/);
  if (!row) return fail(`README.md:${i + 1}`, "a row is not `| NNNN | [<title>](<file>) | <Status> |`");
  rows.set(row[1], { title: row[2], file: row[3], status: row[4], line: i + 1 });
});

for (const [number, row] of rows) {
  const where = `README.md:${row.line}`;
  const adr = adrs.get(number);
  if (!adr) {
    fail(where, `ADR-${number} has no file: add it, or drop the row and say in a note why the number is skipped`);
    continue;
  }
  if (row.file !== adr.file) fail(where, `the link is ${row.file}, but ADR-${number}'s file is ${adr.file}`);
  if (row.title !== adr.title) fail(where, `the title is not ADR-${number}'s: ${adr.title}`);
  if (kindOf(row.status) !== kindOf(adr.status) || !same(numbers(row.status), numbers(adr.status)) ||
    unbuilt(row.status) !== unbuilt(adr.status)) {
    fail(where, `the Status disagrees with ${adr.file}'s \`- Status: ${adr.status}\`: write the same state, ` +
      "the same ADRs and the same 未実装 in both");
  }
}
for (const [number, adr] of adrs) {
  if (!rows.has(number)) fail(adr.file, `ADR-${number} has no row in README.md`);
}

for (const [number, adr] of adrs) {
  for (const mark of adr.marks) {
    const where = `${adr.file}:${mark.line}`;
    const other = adrs.get(mark.other);
    if (!other) {
      fail(where, `ADR-${mark.other} has no file`);
      continue;
    }
    const back = other.marks.find((m) => m.other === number && m.superseded !== mark.superseded);
    if (!back) {
      fail(where, `${other.file} has no \`- ${label(!mark.superseded, mark.part)}: ADR-${number}\` for this ` +
        `\`${label(mark.superseded, mark.part)}\`: write it on both sides` +
        (mark.part ? ", saying which point of which Decision" : ""));
    } else if (back.part !== mark.part) {
      fail(where, `this says ${label(mark.superseded, mark.part)}, but ${other.file}:${back.line} says ` +
        `${label(back.superseded, back.part)}: both sides say whether the whole or a part is replaced`);
    }
  }

  const where = `${adr.file}:${adr.statusLine}`;
  const named = numbers(adr.status);
  const whole = adr.marks.filter((m) => m.superseded && !m.part);
  if ((kindOf(adr.status) === "Superseded") !== (whole.length > 0)) {
    fail(where, whole.length
      ? `ADR-${whole[0].other} replaces the whole ADR, so the Status is \`Superseded by ADR-${whole[0].other}\``
      : "the Status is Superseded, but no `- Superseded by: ` line says by which ADR");
  }
  for (const mark of adr.marks.filter((m) => m.superseded)) {
    const lapsed = mark.part && kindOf(adrs.get(mark.other)?.status ?? "") === "Superseded";
    if (!lapsed && !named.includes(mark.other)) {
      fail(where, `the Status does not name ADR-${mark.other}, which replaces ${mark.part ? "a part of " : ""}it ` +
        `(line ${mark.line})`);
    }
  }
}

if (failures.length) {
  for (const failure of failures) console.log(failure);
  console.log(`${failures.length} disagreement(s) in the ADR ledger. Fix the ADR files and README.md together.`);
  process.exit(1);
}
console.log(`ADR ledger: ${adrs.size} ADRs agree with README.md and with each other`);
