import assert from "node:assert/strict";
import { test } from "node:test";
import { stripVTControlCharacters } from "node:util";

import type { ConsoleApproval } from "@penelope/contract";
import { Approvals } from "../src/approvals.ts";

const request: ConsoleApproval = {
  origin: "access", id: "20260102-7f3a9c", title: "ssh: node-a（120 分）", status: "pending", answer: "elsewhere",
  requested_at: "2026-01-02T06:00:00Z", expires_at: "2026-01-03T06:00:00Z",
  fields: [{ label: "理由", value: "復旧作業", claimed: true }, { label: "対象", value: "node-a", claimed: false }],
};

function screen(view: Approvals): string {
  return stripVTControlCharacters(view.render(100, 24).join("\n"));
}

test("the badge counts only pending requests and disappears with the last one", () => {
  const closed = { ...request, id: "old", status: "expired" } as const;
  const view = new Approvals([request, closed]);
  assert.equal(view.badge, "承認待ち 1");
  view.replace([closed]);
  assert.equal(view.badge, "");
  view.replace(null);
  assert.equal(view.badge, "");
});

test("details separate claims from request fields and direct the owner to answer elsewhere with the ID", () => {
  const kube = {
    ...request, id: "other", title: "kube: example-repair（60 分）",
    fields: [{ label: "権限", value: "example-repair", claimed: false }, { label: "理由", value: "復旧作業", claimed: true }],
  };
  const view = new Approvals([kube, request]);
  assert.match(screen(view), /kube: example-repair.*ssh: node-a/s);
  view.handleInput("\r");
  assert.match(screen(view), /権限.*example-repair.*住人の説明（確かめていない）.*理由.*復旧作業.*ここでは答えられません。手元の penelope-grant で答えてください.*other/s);
});

test("a replacement keeps the selected request in the list and refreshes its outcome in the open detail", () => {
  const other = { ...request, id: "other", title: "another request" };
  const view = new Approvals([other, request]);
  view.handleInput("\x1b[B");
  view.replace([request, other]);
  view.handleInput("\r");
  assert.match(screen(view), /20260102-7f3a9c/);
  view.replace([other, { ...request, status: "granted", outcome: { at: request.requested_at, until: "2026-01-02T08:05:37Z" } }]);
  assert.match(screen(view), /渡した許可の期限.*:37.*取り消したかはここからは分からない.*20260102-7f3a9c/s);
  view.replace([other]);
  assert.match(screen(view), /Enter 詳細/);
});

test("an unfamiliar origin, answer and kind stay read-only even if they share an ID with a known request", () => {
  const future = { ...request, origin: "future", answer: "here", title: "new-kind: example" } as unknown as ConsoleApproval;
  const view = new Approvals([future]);
  view.replace([request, future]);
  view.handleInput("\r");
  view.handleInput("\r");
  assert.match(screen(view), /new-kind: example.*ここでは答えられません/s);
  assert.doesNotMatch(screen(view), /penelope-grant/);
});

test("terminal controls and direction overrides cannot alter the list or disguise a second line of a claim", () => {
  const view = new Approvals([{
    ...request, title: "title\u202e\x1b[2J\nnext",
    fields: [{ label: "理由\u2066", value: "first\x9b\nID: fake\u2069", claimed: true }],
  }]);
  assert.match(screen(view), /title��\[2J next/);
  view.handleInput("\r");
  assert.match(screen(view), /理由�.*first�\n.*│.*ID: fake�/);
});

test("long claims can be paged to the end without leaving the detail or losing the ID", () => {
  const view = new Approvals([{ ...request, fields: [{ label: "理由", value: "長文".repeat(100), claimed: true }] }]);
  view.handleInput("\r");
  assert.doesNotMatch(view.render(32, 8).join("\n"), /penelope-grant/);
  for (let i = 0; i < 10; i++) view.handleInput("\x1b[6~");
  assert.match(view.render(32, 8).join("\n"), /20260102-7f3a9c/);
  view.handleInput("\x1b");
  assert.match(screen(view), /Enter 詳細/);
});
