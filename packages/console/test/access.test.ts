import assert from "node:assert/strict";
import { Readable } from "node:stream";
import { test } from "node:test";

import { runAccess } from "../src/access.ts";

test("list keeps JSON values but escapes terminal controls and text direction on stdout", async () => {
  const body = { requests: [{ reason: "\n\u001b\u0085\u202e\u2066" }] };
  const result = await runAccess(["list"], Readable.from([]), async () => ({ status: 200, body }));
  assert.equal(result.code, 0);
  assert.ok(result.stdout.includes("\\u000a\\u001b\\u0085\\u202e\\u2066"));
  assert.deepEqual(JSON.parse(result.stdout), body);
  assert.equal(result.stderr, "");
});

test("only a closed request, not a pause, has exit code 4; failures never print JSON", async () => {
  for (const [status, error, code] of [[409, "paused", 1], [409, "closed", 4], [404, "not-found", 3], [400, "invalid-response", 2], [503, "not-enabled", 1]] as const) {
    const result = await runAccess(["show", "id"], Readable.from([]), async () => ({ status, body: { error } }));
    assert.equal(result.code, code);
    assert.equal(result.stdout, "");
    assert.match(result.stderr, /^[^\n]+\n$/);
  }
});

test("respond preserves the exact input and leaves reconciliation to the caller on disconnect", async () => {
  const sent: string[] = [];
  const result = await runAccess(["respond", "id"], Readable.from([" {} "]), async (path, body) => {
    sent.push(path + ":" + body);
    throw new Error("disconnected");
  });
  assert.equal(result.code, 1);
  assert.equal(result.stdout, "");
  assert.deepEqual(sent, ["access/requests/id/response: {} "]);
});

test("invalid IDs and oversized input do not send anything", async () => {
  for (const id of ["../id", "id"]) {
    const result = await runAccess(["respond", id], Readable.from([id === "id" ? " ".repeat(65537) : "{}"]), assert.fail);
    assert.equal(result.code, 2);
  }
});
