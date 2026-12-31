import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";

import type { AgentSession, AgentSessionEvent } from "@earendil-works/pi-coding-agent";
import type { Activity, PartialsRequest } from "@penelope/contract";
import { Backend } from "@penelope/sandbox-client";

import { OUTPUT_LIMIT, TurnRecorder, toolOutput } from "../src/activities.ts";
import { Activities, Turn } from "../src/turn.ts";
import { FakeBackend, TOKEN, until } from "./fake-backend.ts";

const at = "2026-11-14T09:00:00.000Z";

function recorder() {
  const sent: Activity[] = [];
  const turn = new TurnRecorder("t-1", () => at, (activity) => sent.push(activity));
  return { sent, turn };
}

// Only the fields the recorder reads; the rest of Pi's events are not needed.
// These are the shapes of Pi's session events: when a version of Pi changes
// them, these tests are meant to fail, since the runner reads the same shapes.
function update(assistantMessageEvent: unknown): AgentSessionEvent {
  return { type: "message_update", message: {}, assistantMessageEvent } as unknown as AgentSessionEvent;
}

test("a turn starts and ends", () => {
  const { sent, turn } = recorder();
  turn.start();
  turn.end();
  assert.deepEqual(sent, [
    { kind: "turn_start", at, turn_id: "t-1" },
    { kind: "turn_end", at, turn_id: "t-1" },
  ]);
});

test("each closed block becomes one activity", () => {
  const { sent, turn } = recorder();
  turn.handle(update({ type: "thinking_delta", delta: "hm" }));
  turn.handle(update({ type: "thinking_end", content: "hmm" }));
  turn.handle(update({ type: "text_delta", delta: "do" }));
  turn.handle(update({ type: "text_end", content: "done" }));
  turn.handle(
    update({ type: "toolcall_end", toolCall: { type: "toolCall", id: "c-1", name: "bash", arguments: { command: "ls" } } }),
  );
  turn.handle({
    type: "tool_execution_end",
    toolCallId: "c-1",
    toolName: "bash",
    result: { content: [{ type: "text", text: "a\nb\n" }], details: undefined },
    isError: false,
  } as AgentSessionEvent);
  assert.deepEqual(sent, [
    { kind: "thinking", at, turn_id: "t-1", text: "hmm" },
    { kind: "message", at, turn_id: "t-1", text: "done" },
    { kind: "tool_call", at, turn_id: "t-1", call_id: "c-1", name: "bash", arguments: { command: "ls" } },
    { kind: "tool_result", at, turn_id: "t-1", call_id: "c-1", is_error: false, output: "a\nb\n" },
  ]);
});

test("a call added at message_end does not reorder or retime streamed blocks", () => {
  const sent: Activity[] = [];
  let time = at;
  const turn = new TurnRecorder("t", () => time, activity => sent.push(activity));
  const first = { type: "toolCall", id: "a", name: "job_list", arguments: {} };
  const text = { type: "text", text: "done" };
  const added = { type: "toolCall", id: "b", name: "reply", arguments: { text: "hi" } };
  turn.handle({ type: "message_start", message: { role: "assistant" } } as AgentSessionEvent, { hasHandlers: () => true });
  turn.handle(update({ type: "toolcall_end", toolCall: first }));
  time = "2026-11-14T09:00:01.000Z";
  turn.handle(update({ type: "text_end", content: text.text }));
  time = "2026-11-14T09:00:02.000Z";
  turn.handle({ type: "message_end", message: { role: "assistant", content: [first, text, added] } } as AgentSessionEvent);

  assert.deepEqual(sent, [
    { at, turn_id: "t", kind: "tool_call", call_id: "a", name: "job_list", arguments: {} },
    { at: "2026-11-14T09:00:01.000Z", turn_id: "t", kind: "message", text: "done" },
    { at: time, turn_id: "t", kind: "tool_call", call_id: "b", name: "reply", arguments: { text: "hi" } },
  ]);
});

test("an error that clears the final response keeps the tool call that already closed", () => {
  const { sent, turn } = recorder();
  turn.handle({ type: "message_start", message: { role: "assistant" } } as AgentSessionEvent, { hasHandlers: () => true });
  turn.handle(update({ type: "toolcall_end", toolCall: { type: "toolCall", id: "a", name: "job_list", arguments: {} } }));
  turn.handle({ type: "message_end", message: { role: "assistant", stopReason: "error", content: [] } } as unknown as AgentSessionEvent);

  assert.deepEqual(sent, [{ at, turn_id: "t-1", kind: "tool_call", call_id: "a", name: "job_list", arguments: {} }]);
});

test("removing the first call does not move the next call ahead of text or change its time", () => {
  const sent: Activity[] = [];
  let time = at;
  const turn = new TurnRecorder("t", () => time, activity => sent.push(activity));
  const first = { type: "toolCall", id: "a", name: "job_list", arguments: {} };
  const text = { type: "text", text: "done" };
  const second = { type: "toolCall", id: "b", name: "reply", arguments: { text: "hi" } };
  turn.handle({ type: "message_start", message: { role: "assistant" } } as AgentSessionEvent, { hasHandlers: () => true });
  turn.handle(update({ type: "toolcall_end", toolCall: first }));
  turn.handle(update({ type: "text_end", content: text.text }));
  time = "2026-11-14T09:00:01.000Z";
  turn.handle(update({ type: "toolcall_end", toolCall: second }));
  time = "2026-11-14T09:00:02.000Z";
  turn.handle({ type: "message_end", message: { role: "assistant", content: [text, second] } } as AgentSessionEvent);

  assert.deepEqual(sent, [
    { at, turn_id: "t", kind: "message", text: "done" },
    { at: "2026-11-14T09:00:01.000Z", turn_id: "t", kind: "tool_call", call_id: "b", name: "reply", arguments: { text: "hi" } },
  ]);
});

async function streaming(t: TestContext, enabled: boolean, activityDelay = Promise.resolve()) {
  const fake = new FakeBackend();
  fake.activityDelay = activityDelay;
  t.after(() => fake.close());
  t.mock.timers.enable({ apis: ["setInterval"] });
  const backend = new Backend({ url: await fake.url, token: TOKEN, agent: "main" });
  const logs: string[] = [];
  const activities = new Activities(backend, line => logs.push(line), { enabled });
  let emit!: (event: AgentSessionEvent) => void;
  const session = { subscribe(listener) { emit = listener; return () => {}; } } as AgentSession;
  const turn = new Turn("t", session, backend, activities, () => {}, new AbortController().signal);
  t.after(() => turn.stopRecording());
  emit(update({ type: "text_start", contentIndex: 0 }));
  const delta = (text: string) => emit(update({ type: "text_delta", contentIndex: 0, delta: text }));
  const batches = () => fake.sent("POST", "/v1/partials") as PartialsRequest[];
  return { fake, activities, turn, delta, batches, logs };
}

test("the first console batch waits until the backend answers turn_start", async (t) => {
  let release!: () => void;
  const held = new Promise<void>(resolve => { release = resolve; });
  const { fake, activities, delta, batches } = await streaming(t, true, held);
  delta("before");
  await until(() => fake.sent("POST", "/v1/activity").length > 0);
  t.mock.timers.tick(250);
  release();
  await activities.sent();
  delta(" after");
  t.mock.timers.tick(250);
  await until(() => batches().length > 0);
  assert.equal(batches()[0]!.parts[0]!.text, "before after");
});

test("a pending console batch holds later deltas together; a 503 skips its number without a retry", async (t) => {
  const { fake, activities, delta, batches, logs } = await streaming(t, true);
  let refuse!: (status: number) => void;
  fake.partialStatus = new Promise<number>(resolve => { refuse = resolve; });
  await activities.sent();
  delta("a");
  t.mock.timers.tick(250);
  await until(() => batches().length > 0);
  delta("b");
  t.mock.timers.tick(250);
  delta("c");
  refuse(503);
  await until(() => logs.length > 0);
  fake.partialStatus = 204;
  t.mock.timers.tick(250);
  await until(() => batches().length > 1);
  assert.deepEqual(batches().map(b => b.parts.map(p => [p.n, p.text])), [[[0, "a"]], [[1, "bc"]]]);
});

test("with the console disabled a block still open at the tick sends no partials", async (t) => {
  const { activities, turn, delta, batches } = await streaming(t, false);
  await activities.sent();
  delta("open");
  t.mock.timers.tick(250);
  await turn.end({ result: "done" });
  assert.deepEqual(batches(), []);
});

test("console batches count tool blocks but never send their arguments or a closed block's tail", () => {
  const sent: Activity[] = [];
  const turn = new TurnRecorder("t", () => at, (activity) => sent.push(activity), true);
  turn.handle(update({ type: "toolcall_start", contentIndex: 0 }));
  turn.handle(update({ type: "toolcall_delta", contentIndex: 0, delta: "args" }));
  turn.handle(update({ type: "thinking_start", contentIndex: 1 }));
  turn.handle(update({ type: "thinking_delta", contentIndex: 1, delta: "a" }));
  turn.handle(update({ type: "thinking_delta", contentIndex: 1, delta: "b" }));
  assert.deepEqual(turn.takeParts(), [{ turn_id: "t", block: 1, kind: "thinking", n: 0, text: "ab" }]);
  turn.handle(update({ type: "thinking_delta", contentIndex: 1, delta: "c" }));
  assert.deepEqual(turn.takeParts(), [{ turn_id: "t", block: 1, kind: "thinking", n: 1, text: "c" }]);
  turn.handle(update({ type: "thinking_delta", contentIndex: 1, delta: "d" }));
  turn.handle(update({ type: "thinking_end", contentIndex: 1, content: "abcd" }));
  turn.handle(update({ type: "text_start", contentIndex: 0 }));
  turn.handle(update({ type: "text_delta", contentIndex: 0, delta: "ok" }));
  assert.deepEqual(turn.takeParts(), [{ turn_id: "t", block: 2, kind: "message", n: 0, text: "ok" }]);
  assert.deepEqual(sent, [{ kind: "thinking", at, turn_id: "t", block: 1, text: "abcd" }]);
});

test("empty thinking and empty text are not sent", () => {
  const { sent, turn } = recorder();
  turn.handle(update({ type: "thinking_end", content: "" }));
  turn.handle(update({ type: "text_end", content: "  " }));
  assert.deepEqual(sent, []);
});

test("the limit of a tool's output is the spec's", () => {
  // Guards against: the 16,000 characters of docs/sandbox-api.md changed in the code alone.
  assert.equal(OUTPUT_LIMIT, 16_000);
});

test("a tool's output is its text, with images named and long output cut", () => {
  assert.equal(
    toolOutput({ content: [{ type: "text", text: "a" }, { type: "image", data: "...", mimeType: "image/png" }, { type: "text", text: "b" }] }),
    "a\n[image/png]\nb",
  );
  const long = toolOutput({ content: [{ type: "text", text: "x".repeat(OUTPUT_LIMIT + 10) }] });
  assert.ok(long.startsWith("x".repeat(OUTPUT_LIMIT)));
  assert.match(long, /\[10 more characters\]$/);
  assert.equal(toolOutput(undefined), "");
  assert.equal(toolOutput("plain"), "plain");
});
