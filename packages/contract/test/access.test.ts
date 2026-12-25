import assert from "node:assert/strict";
import { test } from "node:test";

import { isAccessApprovals, isAccessSubmission, isAccessResponse } from "../src/access.ts";

const key = "ssh-ed25519 " + Buffer.concat([Buffer.from("\x00\x00\x00\x0bssh-ed25519\x00\x00\x00 "), Buffer.alloc(32, 1)]).toString("base64");

test("display copies exclude response data, extra fields and ambiguous request IDs", () => {
  const item = {
    origin: "access", answer: "elsewhere", id: "r1", agent: "iris", title: "ssh", status: "pending",
    requested_at: "2026-01-02T06:00:00Z", expires_at: "2026-01-03T06:00:00Z", fields: [],
  };
  const denied = { ...item, status: "denied", outcome: { at: item.expires_at } };
  assert.ok(isAccessApprovals({ items: [denied] }));
  for (const invalid of [
    { ...item, id: "-option" }, { ...item, expires_at: "2026-02-31T06:00:00Z" }, { ...item, response: {} },
    { ...item, fields: [{ label: "a", value: "b", claimed: false, secret: true }] },
    { ...denied, outcome: { ...denied.outcome, reason: "private" } }, { ...denied, status: "granted" },
    { ...denied, fields: [{ label: "a", value: "b", claimed: true }] },
  ]) assert.ok(!isAccessApprovals({ items: [invalid] }));
  assert.ok(!isAccessApprovals({ items: [item, denied] }));
});

const ssh = { public_key: key, targets: ["node-a"] };
const request = { agent: "main", kind: "ssh", duration_minutes: 60, review: "none", plan: null, reason: "repair", ssh };

test("submission bounds count code points and reject malformed keys, duplicate targets and extra fields", () => {
  assert.ok(isAccessSubmission({ ...request, reason: "😀".repeat(2000) }));
  for (const change of [
    { reason: "😀".repeat(2001) }, { reason: " " }, { reason: "a\0b" }, { duration_minutes: 10.5 },
    { plan: "http://example.com" }, { status: "granted" }, { ssh: { ...ssh, secret: "x" } },
    { ssh: { ...ssh, targets: ["a", "a"] } }, { ssh: { ...ssh, public_key: key + " comment" } },
    { ssh: { ...ssh, public_key: key.slice(0, -4) } },
  ]) assert.ok(!isAccessSubmission({ ...request, ...change }));
});

const kube = { permission: "example-repair" };
const submission = { agent: "main", kind: "kube", duration_minutes: 60, review: "none", plan: null, reason: "repair", kube };
const grant = {
  version: 1, id: "id", kind: "kube", decision: "granted", valid_before: "2026-01-02T08:00:00Z",
  kube: { ...kube, context: "demo-repair" },
};

test("a kube request names one permission, starting with a letter or digit and at most 40 characters long", () => {
  assert.ok(isAccessSubmission({ ...submission, kube: { permission: "1".repeat(40) } }));
  for (const permission of ["", "-repair", "Repair", "a_b", "a".repeat(41), ["repair"]]) {
    assert.ok(!isAccessSubmission({ ...submission, kube: { permission } }));
  }
});

test("a submission cannot mix ssh and kube fields or supply its own context", () => {
  assert.ok(!isAccessSubmission({ ...request, kube }));
  assert.ok(!isAccessSubmission({ ...submission, ssh }));
  assert.ok(!isAccessSubmission({ ...submission, kube: grant.kube }));
});

test("a kube grant must name a context and cannot carry ssh data or a token", () => {
  assert.ok(isAccessResponse(grant));
  assert.ok(!isAccessResponse({ ...grant, ssh }));
  assert.ok(!isAccessResponse({ ...grant, kube: { ...kube, context: "" } }));
  assert.ok(!isAccessResponse({ ...grant, kube: { ...grant.kube, token: "unexpected" } }));
  assert.ok(!isAccessResponse({ ...grant, token: "unexpected" }));
});

test("a denial cannot carry a second payload or an unknown secret", () => {
  const denied = { version: 1, id: "id", kind: "ssh", decision: "denied", reason: "later" };
  assert.ok(isAccessResponse(denied));
  assert.ok(!isAccessResponse({ ...denied, ssh }));
  assert.ok(!isAccessResponse({ ...denied, secret: "x" }));
});
