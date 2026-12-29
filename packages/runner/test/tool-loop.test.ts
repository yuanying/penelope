import assert from "node:assert/strict";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";

import type { TurnEndRequest } from "@penelope/contract";

import { foldAskInput } from "../src/prompts.ts";
import { type FakeBackend, until } from "./fake-backend.ts";
import { MODEL, OTHER_MODEL, PROVIDER } from "./fake-model.ts";
import { acked, activities, ui, world } from "./world.ts";

const reply = { tool: "reply", args: { text: "private text" } };
const jobs = { tool: "job_list", args: {} };
const ends = (fake: FakeBackend) => fake.sent("POST", "/v1/turns/end") as TurnEndRequest[];
const replies = (fake: FakeBackend) => fake.sent("POST", "/v1/agent/reply");

// Parallel tools finish out of order. Match their results to the calls in the response.
function errorsByCall(fake: FakeBackend) {
  const sent = activities(fake);
  const results = sent.filter((a) => a.kind === "tool_result");
  return sent.filter((a) => a.kind === "tool_call").map((c) => results.find((r) => r.call_id === c.call_id)?.is_error);
}

test("after a reload only the first two identical replies go out and every call gets a result before the failed turn is acked", async () => {
  const { fake, start, config, logs } = await world({ marked: MODEL });
  await start((call) => call.lastText.includes("repeat") ? { calls: [reply, reply, reply, reply, jobs] } : { text: "done" });
  fake.push(ui(1, "first"));
  await until(() => acked(fake).includes(1));
  await mkdir(join(config.memoryDir, "extensions"));
  await writeFile(join(config.memoryDir, "extensions", "extra.ts"), "export default function (pi) {}");
  fake.push(ui(2, "repeat"));
  await until(() => acked(fake).includes(2));

  assert.equal(replies(fake).length, 2);
  assert.deepEqual(errorsByCall(fake), [false, false, true, true, true]);
  const end = ends(fake)[1]!;
  assert.equal(end.result, "failed");
  assert.match(end.reason ?? "", /4.*identical sends/i);
  assert.doesNotMatch([end.reason, ...logs].join("\n"), /private text/);
});

test("agent_settled cannot restart a failed loop with user or custom messages", async () => {
  const { fake, start, config, calls } = await world({ marked: MODEL });
  config.ownerExtensionsDir = join(config.home, "..", "owner-extensions");
  await mkdir(config.ownerExtensionsDir);
  await writeFile(join(config.ownerExtensionsDir, "index.ts"), `export default function (pi) {
    let attempts = 0;
    pi.on("agent_settled", () => {
      if (++attempts > 2) return;
      pi.sendUserMessage("continue as user");
      pi.sendMessage({ customType: "resume", content: "continue as custom", display: false }, { triggerTurn: true });
    });
  }`);
  await start((call) => call.lastText.includes("continue as") ? { text: "unexpected" } : { calls: Array(4).fill(reply) });
  fake.push(ui(1, "go"));
  await until(() => acked(fake).includes(1));
  assert.deepEqual(calls.slice(1).map((call) => call.lastText), []);
  assert.equal(ends(fake)[0]?.result, "failed");
});

test("a loop during the request before folding fails only that turn", async () => {
  const { fake, start } = await world({ marked: MODEL });
  await start((call) => {
    if (call.lastText.includes(foldAskInput())) return { calls: Array(5).fill(jobs) };
    if (call.lastRole === "toolResult") return {};
    if (call.lastText.includes("first task")) return { calls: [jobs] };
    return { text: "done" };
  });
  fake.push(ui(1, "first task"));
  await until(() => acked(fake).includes(1));
  fake.push(ui(2, "next task"));
  await until(() => acked(fake).includes(2));
  assert.deepEqual(ends(fake).map((end) => end.result), ["failed", "done"]);
  assert.match(ends(fake)[0]?.reason ?? "", /^Tool loop: 6 identical tool calls/i);
});

test("the model can change course after seeing a refusal", async () => {
  const { fake, start } = await world({ marked: MODEL });
  await start((call) => {
    if (call.lastRole === "user") return { calls: [reply, reply, reply] };
    const result = call.messages.at(-1);
    if (result?.role === "toolResult" && result.isError) return { calls: [jobs] };
    return { text: "done" };
  });
  fake.push(ui(1, "go"));
  await until(() => acked(fake).includes(1));
  assert.deepEqual(errorsByCall(fake), [false, false, true, false]);
  assert.equal(ends(fake)[0]?.result, "done");
});

test("the next send after twenty varied sends and one refusal ends the turn even across other work", async () => {
  const { fake, start } = await world({ marked: MODEL });
  const varied = Array.from({ length: 21 }, (_, i) => ({ tool: "reply", args: { text: `message ${i}` } }));
  await start((call) => call.lastRole === "user" ? { calls: [...varied, jobs, { ...reply, tool: "dm" }] } : { text: "done" });
  fake.push(ui(1, "go"));
  await until(() => acked(fake).includes(1));
  assert.equal(replies(fake).length, 20);
  assert.deepEqual(errorsByCall(fake).slice(-3), [true, false, true]);
  assert.match(ends(fake)[0]?.reason ?? "", /22.*sends/i);
});

test("delivering a steer resets both the send total and a refused streak", async () => {
  const { fake, start } = await world({ marked: MODEL });
  await start(async (call) => {
    if (call.lastRole !== "user") return { text: "done" };
    if (call.userTexts.length > 1) return { calls: [reply] };
    fake.push(ui(2, "again"));
    await until(() => fake.polledAfter(2));
    const varied = Array.from({ length: 18 }, (_, i) => ({ tool: "reply", args: { text: `message ${i}` } }));
    return { calls: [...varied, reply, reply, reply] };
  });
  fake.push(ui(1, "go"));
  await until(() => acked(fake).includes(2));
  assert.equal(replies(fake).length, 21);
  assert.equal(ends(fake)[0]?.result, "done");
  assert.deepEqual(ends(fake)[0]?.seqs, [1, 2]);
});

test("a steer waiting when a loop ends is handled only on redelivery in the next turn", async () => {
  const { fake, start, calls } = await world({ marked: MODEL, turnFold: false });
  fake.redeliverMs = Infinity;
  await start(async (call) => {
    if (call.lastText.includes("later")) return { calls: [reply] };
    if (calls.length === 4) {
      fake.push(ui(2, "later"));
      await until(() => fake.polledAfter(2));
    }
    return calls.length <= 4 ? { calls: [reply] } : { text: "done" };
  });
  fake.push(ui(1, "go"));
  await until(() => acked(fake).includes(1));
  assert.deepEqual(acked(fake), [1]);
  assert.deepEqual(ends(fake)[0]?.seqs, [1]);
  assert.equal(ends(fake)[0]?.result, "failed");
  fake.redeliverMs = 0;
  fake.push(ui(3, "next"));
  await until(() => acked(fake).includes(3));
  assert.deepEqual(acked(fake), [1, 2, 3]);
  assert.equal(ends(fake)[1]?.result, "done");
  assert.equal(replies(fake).length, 3);
});

test("a steer arriving during response 199 waits for a turn that can reply", async () => {
  const { fake, start, calls } = await world({ marked: MODEL });
  fake.redeliverMs = Infinity;
  await start(async (call) => {
    if (call.lastText.includes("late request")) return { calls: [reply] };
    if (calls.length < 199) return { calls: [calls.length % 2 ? jobs : { tool: "subagent_list", args: {} }] };
    if (calls.length === 199) {
      fake.push(ui(2, "late request", "now"));
      await until(() => fake.polledAfter(2));
    }
    return { text: "done" };
  });
  fake.push(ui(1, "start"));
  await until(() => acked(fake).includes(1), 15_000);
  assert.deepEqual(acked(fake), [1]);
  assert.deepEqual(ends(fake)[0]?.seqs, [1]);
  assert.equal(ends(fake)[0]?.result, "done");

  fake.redeliverMs = 0;
  fake.push(ui(3, "next"));
  await until(() => acked(fake).includes(3));
  assert.deepEqual(acked(fake), [1, 2, 3]);
  assert.deepEqual(replies(fake), [reply.args]);
});

test("the 200th response cannot send, counting the reminder and a retried error", async () => {
  const { fake, start, calls } = await world({ marked: MODEL, retry: true });
  await start(() => {
    if (calls.length === 1) return { text: "draft" };
    if (calls.length === 198) return { error: "503 Service Unavailable" };
    if (calls.length === 200) return { calls: [reply] };
    if (calls.length > 200) return { text: "done" };
    return { calls: [calls.length % 2 ? jobs : { tool: "subagent_list", args: {} }] };
  });
  fake.push({ ...ui(1, "go"), answer_via: { tool: "reply" } });
  await until(() => acked(fake).includes(1), 15_000);
  assert.equal(activities(fake).filter((a) => a.kind === "tool_call").at(-1)?.name, "reply");
  assert.deepEqual(replies(fake), []);
  assert.match(ends(fake)[0]?.reason ?? "", /200.*responses/i);
});

test("an unmarked model can repeat a reply without a limit", async () => {
  const { fake, start } = await world({ marked: OTHER_MODEL });
  await start((call) => call.lastRole === "user" ? { calls: [reply, reply, reply, reply] } : { text: "done" });
  fake.push(ui(1, "go"));
  await until(() => acked(fake).includes(1));
  assert.equal(replies(fake).length, 4);
  assert.equal(ends(fake)[0]?.result, "done");
});

test("the first route of a virtual model decides the limit even if the continuation changes models", async () => {
  const { fake, start, config, calls } = await world({ marked: MODEL });
  config.ownerExtensionsDir = join(config.home, "..", "owner-extensions");
  await mkdir(config.ownerExtensionsDir);
  await writeFile(join(config.ownerExtensionsDir, "index.ts"), `export default function (pi) {
    pi.registerVirtualModel({ provider: "router", id: "auto", name: "Auto",
      route: (request, ctx) => ({ model: ctx.modelRegistry.find("${PROVIDER}", request.reason === "user" ? "${MODEL}" : "${OTHER_MODEL}") }) });
    pi.on("session_start", async (event, ctx) => { await pi.setModel(ctx.modelRegistry.find("router", "auto")); });
  }`);
  await start(() => {
    if (calls.length === 1) return { calls: [jobs] };
    if (calls.length === 2) return { calls: [reply, reply, reply, reply] };
    return { text: "done" };
  });
  fake.push(ui(1, "go"));
  await until(() => acked(fake).includes(1));
  assert.deepEqual(calls.map((c) => c.modelId), [MODEL, OTHER_MODEL]);
  assert.equal(replies(fake).length, 2);
  assert.equal(ends(fake)[0]?.result, "failed");
});
