import assert from "node:assert/strict";
import { test } from "node:test";

import { isAccessSubmission, isAccessResponse } from "../src/access.ts";

const key = "ssh-ed25519 " + Buffer.concat([Buffer.from("\x00\x00\x00\x0bssh-ed25519\x00\x00\x00 "), Buffer.alloc(32, 1)]).toString("base64");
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

test("a denial cannot carry a second payload or an unknown secret", () => {
  const denied = { version: 1, id: "id", kind: "ssh", decision: "denied", reason: "later" };
  assert.ok(isAccessResponse(denied));
  assert.ok(!isAccessResponse({ ...denied, ssh }));
  assert.ok(!isAccessResponse({ ...denied, secret: "x" }));
});
