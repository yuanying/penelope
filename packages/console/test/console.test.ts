import assert from "node:assert/strict";
import { test } from "node:test";

import type { AgentStatus } from "@penelope/contract";
import { submit } from "../src/client.ts";
import { safeText } from "../src/screen.ts";

const awake: AgentStatus = { sleep: { state: "awake" }, mood: null, sleepiness: 0, awake_seconds: 0 };

test("a pause racing with Enter leaves the message ready to edit", async () => {
  const result = await submit("hello", awake, async () => ({ status: 409, body: { error: "paused" } }));
  assert.equal(result.clear, false);
  assert.match(result.notice, /停止/);
});

test("losing the reply leaves the words in the editor with no claim of acceptance", async () => {
  const result = await submit("hello", awake, async () => { throw new Error("reset"); });
  assert.equal(result.clear, false);
  assert.match(result.notice, /受理不明/);
});

test("a wake request uses the schedule the owner saw", async () => {
  const wake_at = "2026-12-01T12:00:00Z";
  let sent;
  await submit("/wake", { ...awake, sleep: { state: "asleep", wake_at } }, async (path, body) => {
    sent = { path, body };
    return { status: 200, body: awake };
  });
  assert.deepEqual(sent, { path: "wake", body: { wake_at } });
});

test("terminal commands, BEL, DEL and C1 become visible text, preserving line breaks", () => {
  const output = safeText("\x1b]52;c;data\x07\r\x7f\x9b2J\nnext");
  assert.doesNotMatch(output, /[\x00-\x08\x0b-\x1f\x7f-\x9f]/);
  assert.match(output, /^.\]52;c;data.{4}2J\nnext$/u);
});
