import assert from "node:assert/strict";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, test } from "node:test";
import { setImmediate } from "node:timers/promises";

import type { UsageReportRequest } from "@penelope/contract";
import { Backend } from "@penelope/sandbox-client";

import type { DayLoopResult, RunDayLoop } from "../src/day-loop.ts";
import { readState } from "../src/pi.ts";
import { collectUsage } from "../src/usage.ts";
import { until } from "./fake-backend.ts";
import { MODEL, OTHER_MODEL, PROVIDER } from "./fake-model.ts";
import { acked, activities, ui, world, type World } from "./world.ts";

const request = { model: { provider: PROVIDER, id: OTHER_MODEL }, systemPrompt: "Separate instructions", input: "Separate input" };
const reply = { id: "same-id", tool: "reply", args: { text: "hello" } };

afterEach(() => {
  for (const key of ["results", "runs", "reused", "late", "signal", "interrupt", "checkpoints"]) Reflect.deleteProperty(globalThis, key);
});

async function install({ config }: World, body: string) {
  config.ownerExtensionsDir = join(config.home, "..", "owner");
  await mkdir(config.ownerExtensionsDir, { recursive: true });
  await writeFile(join(config.ownerExtensionsDir, "index.ts"), `
    export default function (pi) {
      function getRun() {
        let run;
        pi.events.emit("penelope:day-loop", accept => { run = accept; });
        return run;
      }
      const request = ${JSON.stringify(request)};
      ${body}
    }
  `);
}

test("even before the first main response, direct and nested tools run once with the main hooks and separate history", async () => {
  const w = await world();
  const { fake, calls } = w;
  const results: DayLoopResult[] = [];
  const checkpoints: string[] = [];
  Object.assign(globalThis, { results, checkpoints });
  await install(w, `
    pi.on("tool_execution_start", e => globalThis.checkpoints.push(e.toolName));
    pi.registerTool({ name: "probe", label: "Probe", description: "Check a value", exposure: "codemode",
      parameters: { type: "object", properties: {} },
      async execute() { return { content: [{ type: "text", text: "raw" }] }; } });
    pi.on("tool_result", e => {
      if (e.toolName === "probe") return { content: [{ type: "text", text: e.content[0].text + " checked" }] };
    });
    pi.on("tool_call", e => {
      if (e.toolName === "dm") return { block: true, reason: "Denied by the owner" };
    });
    pi.on("before_agent_start", async () => {
      const run = getRun();
      if (!run || globalThis.results.length) return;
      const result = await run({ ...request, tools: [{ name: "note", label: "Note", description: "Save a note",
        parameters: { type: "object", properties: {} },
        async execute() { return { content: [{ type: "text", text: "private note" }] }; } }] });
      globalThis.results.push(result);
      return { message: { customType: "example", content: result.calls.find(c => c.name === "reply").output, display: false } };
    });
  `);
  await w.start(c => {
    if (c.modelId === MODEL) return { text: "main answer" };
    if (c.lastRole === "toolResult") return { text: "side answer" };
    return { thinking: "private-thought-42", text: "side-monologue-42", calls: [
      { tool: "codemode", args: { code: 'return [await tools.probe({}), ALL_TOOLS.some(t => t.name === "reply")]' } },
      { tool: "dm", args: { text: "blocked" } }, { tool: "reply_to_agent", args: {} }, reply, { tool: "note", args: {} },
    ] };
  });
  fake.push({ ...ui(1, "main input"), answer_via: { tool: "reply" } });
  await until(() => acked(fake).includes(1));
  assert.equal(results[0]?.end, "done");
  assert.deepEqual(results[0].calls.map(c => [c.name, c.state]), [
    ["codemode", "ok"], ["probe", "ok"], ["dm", "error"], ["reply_to_agent", "error"], ["reply", "ok"], ["note", "ok"],
  ]);
  assert.deepEqual(checkpoints, ["codemode", "probe", "dm", "reply_to_agent", "reply"]);
  assert.match(results[0].calls[0]!.output, /raw checked.*false/s);
  assert.equal(results[0].calls[1]!.parentId, results[0].calls[0]!.id);
  assert.match(results[0].calls[2]!.output, /Denied by the owner/);
  assert.deepEqual(fake.sent("POST", "/v1/agent/reply"), [{ text: "hello" }]);
  assert.deepEqual(fake.sent("POST", "/v1/agent/dm"), []);
  assert.deepEqual(fake.sent("POST", "/v1/a2a/replies"), []);
  assert.deepEqual(calls.map(c => c.modelId), [OTHER_MODEL, OTHER_MODEL, MODEL]);
  assert.deepEqual(calls[0]!.userTexts, [request.input]);
  assert.equal(calls[0]!.systemPrompt, request.systemPrompt);
  assert.deepEqual(calls[0]!.tools, [...calls[2]!.tools, "note"].sort());
  assert.match(calls[2]!.lastText, /Sent to Living/);
  assert.doesNotMatch(JSON.stringify(calls[2]), /Separate input|private note|side answer|private-thought-42|side-monologue-42/);
  const recorded = activities(fake);
  assert.equal(new Set(recorded.map(a => a.turn_id)).size, 1);
  assert.deepEqual(recorded.filter(a => a.kind === "tool_call").map(a => a.name), ["codemode", "probe", "dm", "reply_to_agent", "reply"]);
  for (const call of results[0].calls.slice(0, -1)) {
    assert.deepEqual(recorded.filter(a => "call_id" in a && a.call_id === call.id).map(a => a.kind), ["tool_call", "tool_result"]);
  }
  assert.equal(recorded.filter(a => a.kind === "house_reply").length, 1);
  assert.doesNotMatch(JSON.stringify(recorded), /private-thought-42|side-monologue-42|private note|side answer/);
  fake.push(ui(2, "tomorrow"));
  await until(() => acked(fake).includes(2));
  assert.match(JSON.stringify(calls.at(-1)!.messages), /Sent to Living/);
});

test("codemode stores values only for one run, not in the shared history or the main store", async () => {
  const w = await world();
  const results: DayLoopResult[] = [];
  Object.assign(globalThis, { results });
  await install(w, `
    pi.on("before_agent_start", async () => {
      const run = getRun();
      const first = await run(request);
      globalThis.results.push(first, await run({ ...request, messages: first.messages }));
    });
  `);
  const load = { tool: "codemode", args: { code: 'return load("key") ?? "absent"' } };
  await w.start(c => {
    if (c.lastRole === "toolResult") return { text: "done" };
    if (c.modelId === MODEL || c.userTexts.length > 1) return { calls: [load] };
    return { calls: [{ tool: "codemode", args: { code: 'store("key", "local")' } }, load] };
  });
  w.fake.push(ui(1, "start"));
  await until(() => acked(w.fake).includes(1));
  assert.match(results[0]!.calls[1]!.output, /local/);
  assert.match(results[1]!.calls[0]!.output, /absent/);
  assert.match(w.calls.find(c => c.modelId === MODEL && c.lastRole === "toolResult")!.lastText, /absent/);
});

test("codemode can call a namespace that finishes connecting during the script", async () => {
  const w = await world();
  const results: DayLoopResult[] = [];
  Object.assign(globalThis, { results });
  await install(w, `
    const namespace = { name: "remote", description: "Remote" };
    const { promise, resolve } = Promise.withResolvers();
    pi.registerPendingNamespace(namespace, promise);
    const base = { label: "Probe", description: "Probe", exposure: "codemode", parameters: { type: "object", properties: {} } };
    pi.registerTool({ ...base, name: "connect", async execute() {
      pi.registerTool({ ...base, name: "remote__read", namespace,
        async execute() { return { content: [{ type: "text", text: "connected" }] }; } });
      resolve();
      return { content: [] };
    } });
    pi.on("before_agent_start", async () => { globalThis.results.push(await getRun()(request)); });
  `);
  await w.start(c => c.modelId === OTHER_MODEL && c.lastRole === "user"
    ? { calls: [{ tool: "codemode", args: { code: "await tools.connect({}); return await tools.remote__read({})" } }] }
    : { text: "done" });
  w.fake.push(ui(1, "start"));
  await until(() => acked(w.fake).includes(1));
  assert.match(results[0]!.calls[0]!.output, /connected/);
  assert.deepEqual(results[0]!.calls.map(c => c.name), ["codemode", "connect", "remote__read"]);
});

test("the provider image limit applies to the request, not the returned history", async () => {
  const w = await world();
  await mkdir(w.config.agentDir, { recursive: true });
  await writeFile(join(w.config.agentDir, "models.json"), JSON.stringify({ providers: { [PROVIDER]: { maxImagesPerRequest: 1 } } }));
  const results: DayLoopResult[] = [];
  Object.assign(globalThis, { results });
  await install(w, `
    pi.on("before_agent_start", async () => {
      const image = { type: "image", data: "YQ==", mimeType: "image/png" };
      const messages = [{ role: "user", timestamp: 1, content: [image, image] }];
      globalThis.results.push(await getRun()({ ...request, messages }));
    });
  `);
  await w.start(() => ({ text: "done" }));
  w.fake.push(ui(1, "start"));
  await until(() => acked(w.fake).includes(1));
  assert.equal(JSON.stringify(w.calls[0]!.messages).match(/image\/png/g)?.length, 1);
  assert.equal(JSON.stringify(results[0]!.messages).match(/image\/png/g)?.length, 2);
});

test("the session does not retry a failed request but keeps the provider's retry and timeout options", async () => {
  const w = await world({ retry: true, providerRetry: { timeoutMs: 1234, maxRetries: 2 } });
  await install(w, `pi.on("before_agent_start", async () => { await getRun()(request); });`);
  await w.start(c => c.modelId === OTHER_MODEL ? { error: "503 Service Unavailable" } : { text: "done" });
  w.fake.push(ui(1, "start"));
  await until(() => acked(w.fake).includes(1));
  assert.deepEqual(w.calls.filter(c => c.modelId === OTHER_MODEL).map(c => [c.timeoutMs, c.maxRetries]), [[1234, 2]]);
});

test("a terminating tool completes the loop without asking for another response", async () => {
  const w = await world();
  const results: DayLoopResult[] = [];
  Object.assign(globalThis, { results });
  await install(w, `
    pi.on("before_agent_start", async () => {
      const finish = { name: "finish", label: "Finish", description: "Finish", parameters: { type: "object", properties: {} },
        async execute() { return { content: [], terminate: true }; } };
      globalThis.results.push(await getRun()({ ...request, tools: [finish] }));
    });
  `);
  await w.start(c => c.modelId === OTHER_MODEL && c.lastRole === "user" ? { calls: [{ tool: "finish", args: {} }] } : { text: "done" });
  w.fake.push(ui(1, "start"));
  await until(() => acked(w.fake).includes(1));
  assert.equal(results[0]!.end, "done");
  assert.deepEqual(w.calls.map(c => c.modelId), [OTHER_MODEL, MODEL]);
});

test("only new usage reaches the daily totals, even when the second run is aborted", async () => {
  const w = await world();
  const controller = new AbortController();
  Object.assign(globalThis, { signal: controller.signal, interrupt: () => controller.abort() });
  await install(w, `
    pi.registerTool({ name: "classify", label: "Classify", description: "Classify", exposure: "codemode",
      parameters: { type: "object", properties: {} }, async execute() {
        const usage = { input: 7, output: 0, totalTokens: 7, cacheRead: 0, cacheWrite: 0,
          cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } };
        return { content: [], usage };
      } });
    pi.on("before_agent_start", async () => {
      const run = getRun();
      const first = await run(request);
      await run({ ...request, messages: first.messages, signal: globalThis.signal });
    });
    pi.on("tool_call", e => { if (e.toolName === "job_list") globalThis.interrupt(); });
  `);
  await w.start(c => {
    if (c.modelId === MODEL) return { text: "done" };
    if (c.lastRole === "toolResult") return { thinking: "private thought", text: "private text", tokens: 321 };
    if (c.userTexts.length === 1) return { tokens: 42, calls: [{ tool: "codemode", args: { code: "await tools.classify({})" } }] };
    return { tokens: 123, calls: [{ tool: "job_list", args: {} }] };
  });
  w.fake.push(ui(1, "start"));
  await until(() => acked(w.fake).includes(1));
  await collectUsage(w.config, new Backend({ ...w.config.backend, agent: "main" }), line => w.logs.push(line));
  const reports = w.fake.sent("POST", "/v1/usage") as UsageReportRequest[];
  const model = PROVIDER + "/" + OTHER_MODEL;
  assert.deepEqual(reports.flatMap(r => r.entries.map(e => [e.model, e.purpose, e.tokens.input])), [
    [model, "turn", 42], ["unknown", "turn", 7], [model, "turn", 321], [model, "turn", 123],
  ]);
  assert.doesNotMatch(await readFile((await readState(w.config))!.file, "utf8"), /Separate input|private thought|private text/);
});

test("cancelling a script interrupts its current nested tool and prevents the next one", async () => {
  const w = await world();
  const controller = new AbortController();
  const results: DayLoopResult[] = [];
  Object.assign(globalThis, { results, signal: controller.signal, interrupt: () => controller.abort() });
  await install(w, `
    pi.registerTool({ name: "cancel", label: "Cancel", description: "Cancel", exposure: "codemode",
      parameters: { type: "object", properties: {} }, async execute() {
        globalThis.interrupt();
        return { content: [] };
      } });
    pi.on("before_agent_start", async () => {
      globalThis.results.push(await getRun()({ ...request, signal: globalThis.signal }));
    });
  `);
  await w.start(c => c.modelId === OTHER_MODEL && c.lastRole === "user"
    ? { calls: [{ tool: "codemode", args: { code: "await tools.cancel({}); await tools.job_list({})" } }] }
    : { text: "done" });
  w.fake.push(ui(1, "start"));
  await until(() => acked(w.fake).includes(1));
  assert.equal(results[0]?.end, "aborted");
  assert.deepEqual(results[0].calls.map(c => [c.name, c.state]), [["codemode", "unknown"], ["cancel", "unknown"]]);
});

test("an unconfirmed send suppresses the reminder but does not count as success", async () => {
  const w = await world();
  w.fake.houseReplyResult = { id: "incomplete" };
  w.fake.reactionResult = {};
  w.fake.a2aReplyResult = {};
  const results: DayLoopResult[] = [];
  Object.assign(globalThis, { results });
  await install(w, `pi.on("agent_before_settle", async () => {
    const run = getRun(); if (run) globalThis.results.push(await run(request));
  });`);
  await w.start(c => c.modelId === OTHER_MODEL && c.lastRole === "user" ? { calls: [
    reply,
    { tool: "react", args: { id: "da7ce5a8-b133-4622-9d03-58f74ca79149", emoji: "coffee" } },
    { tool: "reply_to_agent", args: { in_reply_to: 1, state: "completed" } },
  ] } : { text: "finished" });
  w.fake.push({ ...ui(1, "send"), answer_via: { tool: "reply" } });
  await until(() => acked(w.fake).includes(1));
  assert.deepEqual(results[0]?.calls.map(c => c.state), ["unknown", "unknown", "unknown"]);
  assert.equal(w.fake.sent("POST", "/v1/agent/reply").length, 1);
  assert.equal(w.calls.filter(c => c.modelId === MODEL).length, 1);
});

test("re-entering the loop or reusing a previous turn's function cannot execute a tool", async () => {
  const w = await world();
  const runs: RunDayLoop[] = [];
  Object.assign(globalThis, { runs });
  await install(w, `pi.on("before_agent_start", async () => {
    const run = getRun(); if (!run) return;
    globalThis.runs.push(run);
    if (globalThis.runs.length === 1) await run(request);
    else globalThis.reused = await globalThis.runs[0](request);
  });`);
  let reentered: DayLoopResult | undefined;
  await w.start(async c => {
    if (c.modelId === OTHER_MODEL && w.calls.length === 1) reentered = await runs[0]!(request);
    return { text: "finished" };
  });
  w.fake.push(ui(1, "one"));
  await until(() => acked(w.fake).includes(1));
  w.fake.push(ui(2, "two"));
  await until(() => acked(w.fake).includes(2));
  assert.equal(reentered?.end, "busy");
  assert.equal((Reflect.get(globalThis, "reused") as DayLoopResult).end, "aborted");
  assert.deepEqual(w.calls.map(c => c.modelId), [OTHER_MODEL, MODEL, MODEL]);
});

test("a repeated send across rounds ends only the extra loop, even on an unmarked model", async () => {
  const w = await world({ marked: MODEL });
  const results: DayLoopResult[] = [];
  Object.assign(globalThis, { results });
  await install(w, `pi.on("agent_before_settle", async () => {
    const run = getRun(); if (!run) return;
    for (let i = 0; i < 5; i++) {
      globalThis.results.push(await run({ ...request, messages: globalThis.results.at(-1)?.messages }));
    }
  });`);
  await w.start(c => c.lastRole === "user" ? { calls: [reply] } : { text: "done" });
  w.fake.push(ui(1, "send"));
  await until(() => acked(w.fake).includes(1));
  assert.deepEqual(results.map(r => r.end), ["done", "done", "done", "limit", "limit"]);
  assert.deepEqual(results.flatMap(r => r.calls.map(c => c.state)), ["ok", "ok", "error", "error"]);
  assert.equal(w.fake.sent("POST", "/v1/agent/reply").length, 3);
  assert.equal(w.calls.at(-1)?.userTexts.length, 4);
  const ids = activities(w.fake).filter(a => a.kind === "tool_call").map(a => a.call_id);
  assert.equal(new Set(ids).size, 5);
});

test("the answer reminder shares the extra loop's send budget with the first prompt", async () => {
  const w = await world();
  const results: DayLoopResult[] = [];
  Object.assign(globalThis, { results });
  await install(w, `
    pi.on("agent_before_settle", async () => {
      const run = getRun(); if (run) globalThis.results.push(await run(request));
    });
  `);
  await w.start(c => {
    if (c.modelId === MODEL || c.lastRole !== "user") return { text: "done" };
    if (results.length) return { calls: [{ tool: "dm", args: { text: "one" } }, reply] };
    return { calls: Array.from({ length: 20 }, (_, i) => ({ tool: "reply", args: { text: String(i) } })) };
  });
  w.fake.push({ ...ui(1, "first"), answer_via: { tool: "dm" } });
  await until(() => acked(w.fake).includes(1));
  assert.deepEqual(results.map(r => r.end), ["done", "limit"]);
  assert.deepEqual(w.fake.sent("POST", "/v1/agent/dm"), []);
  assert.equal(w.fake.sent("POST", "/v1/agent/reply").length, 20);
});

test("after reloading the main extension only its current tools and guards apply", async () => {
  const w = await world();
  const results: DayLoopResult[] = [];
  Object.assign(globalThis, { results });
  const extension = (allowed: boolean) => `
    pi.on("tool_call", e => {
      if (e.toolName === "reply" && !${allowed}) return { block: true, reason: "no" };
    });
    pi.on("before_agent_start", async () => {
      const run = getRun(); if (run) globalThis.results.push(await run(request));
    });
  `;
  await install(w, extension(true));
  await w.start(c => c.modelId === OTHER_MODEL && c.lastRole === "user" ? { calls: [reply] } : { text: "done" });
  w.fake.push(ui(1, "first"));
  await until(() => acked(w.fake).includes(1));
  await install(w, extension(false));
  w.fake.push(ui(2, "second"));
  await until(() => acked(w.fake).includes(2));
  assert.deepEqual(results.map(r => r.calls[0]?.state), ["ok", "error"]);
  assert.equal(w.fake.sent("POST", "/v1/agent/reply").length, 1);
});

test("a now event queued during preparation leaves the extra loop available on the first turn", async t => {
  const w = await world();
  t.mock.method(Backend.prototype, "status", async () => {
    w.fake.push(ui(2, "next message"));
    await until(() => w.fake.polledAfter(2));
    return { sleep: { state: "awake" }, sleepiness: 0, awake_seconds: 0 };
  }, { times: 1 });
  await install(w, `pi.on("before_agent_start", async () => { await getRun()(request); });`);
  await w.start(() => ({ text: "done" }));
  w.fake.push(ui(1, "first"));
  await until(() => acked(w.fake).includes(2));
  assert.deepEqual(w.calls.map(c => c.modelId), [OTHER_MODEL, MODEL, OTHER_MODEL, MODEL]);
  assert.doesNotMatch(w.calls[1]!.lastText, /next message/);
  assert.match(w.calls[3]!.lastText, /next message/);
});

test("a steer during the answer reminder prevents a send and goes to the next turn", async () => {
  const w = await world();
  const results: DayLoopResult[] = [];
  Object.assign(globalThis, { results });
  await install(w, `
    let prompts = 0;
    pi.on("agent_before_settle", async () => {
      if (++prompts === 2) globalThis.results.push(await getRun()(request));
    });
  `);
  await w.start(async c => {
    if (c.modelId === OTHER_MODEL && c.lastRole === "user") {
      w.fake.push(ui(2, "cancel"));
      await until(() => w.fake.polledAfter(2));
      return { calls: [reply] };
    }
    return { text: "done" };
  });
  w.fake.push({ ...ui(1, "start"), answer_via: { tool: "reply" } });
  await until(() => acked(w.fake).includes(2));
  assert.equal(results[0]?.end, "steered");
  assert.deepEqual(w.fake.sent("POST", "/v1/agent/reply"), []);
  assert.match(w.calls.at(-1)!.lastText, /cancel/);
});

test("a steer finishes the running script but skips the next tool and request, then the main model decides", async () => {
  const w = await world();
  const results: DayLoopResult[] = [];
  Object.assign(globalThis, { results, interrupt: async () => {
    w.fake.push(ui(2, "cancel"));
    await until(() => w.fake.polledAfter(2));
  } });
  await install(w, `
    pi.registerTool({ name: "wait", label: "Wait", description: "Wait", exposure: "codemode",
      parameters: { type: "object", properties: {} }, async execute() {
        await globalThis.interrupt(); return { content: [{ type: "text", text: "finished" }] };
      } });
    pi.on("agent_before_settle", async () => {
      const run = getRun(); if (!run || globalThis.results.length) return;
      globalThis.results.push(await run(request));
    });
  `);
  await w.start(c => c.modelId === OTHER_MODEL && c.lastRole === "user"
    ? { calls: [{ tool: "codemode", args: { code: "await tools.wait({}); return await tools.job_list({})" } }, reply] } : { text: "done" });
  w.fake.push(ui(1, "start"));
  await until(() => acked(w.fake).includes(1));
  assert.equal(results[0]?.end, "steered");
  assert.deepEqual(results[0].calls.map(c => [c.name, c.state]), [["codemode", "ok"], ["wait", "ok"], ["job_list", "ok"]]);
  assert.deepEqual(w.fake.sent("POST", "/v1/agent/reply"), []);
  assert.deepEqual(w.calls.map(c => c.modelId), [MODEL, OTHER_MODEL, MODEL]);
  assert.match(w.calls.at(-1)!.lastText, /cancel/);
  assert.deepEqual(acked(w.fake), [1, 2]);
});

test("the main model receiving a new event resets the send count, not the response limit", async () => {
  const w = await world();
  const results: DayLoopResult[] = [];
  Object.assign(globalThis, { results });
  await install(w, `
    pi.on("before_agent_start", async () => {
      const run = getRun(); if (run && !globalThis.results.length) globalThis.results.push(await run(request));
    });
    pi.on("agent_before_settle", async () => {
      const run = getRun(); if (run) globalThis.results.push(await run({ ...request,
        tools: [{ name: "local", label: "Local", description: "Count", parameters: { type: "object", properties: { n: { type: "number" } } },
          async execute() { return { content: [{ type: "text", text: "done" }] }; } }] }));
    });
  `);
  let responses = 0;
  await w.start(async c => {
    if (c.modelId === MODEL) {
      if (c.lastText.includes("first")) {
        w.fake.push(ui(2, "second"));
        await until(() => w.fake.polledAfter(2));
      }
      return { text: "done" };
    }
    responses++;
    if (responses === 1) return { calls: [reply, reply] };
    if (responses === 2) return { text: "finished" };
    if (responses === 3 || responses === 200) return { calls: [reply] };
    if (responses > 200) return { text: "too late" };
    return { calls: [{ tool: "local", args: { n: responses } }] };
  });
  w.fake.push(ui(1, "first"));
  await until(() => acked(w.fake).includes(2));
  assert.deepEqual(results.map(r => r.end), ["done", "limit"]);
  assert.deepEqual(w.fake.sent("POST", "/v1/agent/reply"), [{ text: "hello" }, { text: "hello" }, { text: "hello" }]);
  assert.equal(responses, 200);
});

test("sleep queued with the first event rules out even a pre-prompt round", async () => {
  const w = await world();
  const results: DayLoopResult[] = [];
  Object.assign(globalThis, { results });
  await install(w, `pi.on("before_agent_start", async () => {
    const run = getRun(); if (run) globalThis.results.push(await run(request));
  });`);
  w.fake.push(ui(1, "start"));
  const night = ui(2, "nightly");
  assert.ok(night.inline);
  w.fake.push({ ...night, source: "control", payload: { kind: "nightly" } });
  await w.start(() => ({ text: "done" }));
  await until(() => acked(w.fake).includes(2));
  assert.deepEqual(results.map(r => r.end), ["sleep"]);
});

test("sleep completes the current work but disallows a new round and leaves an unseen input unacked", async () => {
  const w = await world();
  w.fake.redeliverMs = Infinity;
  const results: DayLoopResult[] = [];
  const checkpoints: boolean[] = [];
  Object.assign(globalThis, { results, checkpoints });
  await install(w, `
    pi.on("agent_before_settle", async () => {
      const run = getRun();
      globalThis.checkpoints.push(!!run);
      if (!run) return;
      globalThis.results.push(await run(request));
      globalThis.results.push(await run(request));
    });
  `);
  await w.start(async c => {
    if (c.modelId === OTHER_MODEL && c.lastRole === "user") {
      w.fake.push(ui(2, "tomorrow"));
      await until(() => w.fake.polledAfter(2));
      const night = ui(3, "nightly");
      assert.ok(night.inline);
      w.fake.push({ ...night, source: "control", payload: { kind: "nightly" } });
      await until(() => w.fake.polledAfter(3));
      return { calls: [{ tool: "job_list", args: {} }] };
    }
    return { text: "finished" };
  });
  w.fake.push(ui(1, "today"));
  await until(() => acked(w.fake).includes(3));
  assert.deepEqual(results.map(r => r.end), ["done", "sleep"]);
  assert.equal(results[0]?.calls[0]?.state, "ok");
  assert.deepEqual(checkpoints, [true, false]);
  assert.deepEqual(acked(w.fake), [1, 3]);
});

test("the extension has no day loop in the child it starts or the request before folding", async () => {
  const w = await world();
  const checkpoints: boolean[] = [];
  Object.assign(globalThis, { checkpoints });
  await install(w, `pi.on("before_agent_start", () => { globalThis.checkpoints.push(!!getRun()); });`);
  await w.start(c => {
    if (c.lastRole === "user" && c.tools.includes("subagent_start")) {
      return { calls: [{ tool: "subagent_start", args: { name: "child", purpose: "look", prompt: "inspect" } }] };
    }
    return c.lastRole === "toolResult" ? {} : { text: "done" };
  });
  w.fake.push(ui(1, "work"));
  await until(() => acked(w.fake).includes(1) && w.fake.selfEvents.length === 1);
  assert.deepEqual(checkpoints, [true, false, false]);
});

test("a requested tool cannot replace an ordinary one, and an unavailable model has no fallback", async () => {
  const w = await world();
  const results: DayLoopResult[] = [];
  Object.assign(globalThis, { results });
  await install(w, `
    pi.on("before_agent_start", async () => {
      const run = getRun(); if (!run) return;
      globalThis.results.push(await run({ ...request, tools: [{ name: "reply" }] }));
      globalThis.results.push(await run({ ...request, model: { ...request.model, id: "missing" } }));
    });
  `);
  await w.start(() => ({ text: "finished" }));
  w.fake.push(ui(1, "start"));
  await until(() => acked(w.fake).includes(1));
  assert.deepEqual(results.map(r => r.end), ["error", "error"]);
  assert.match(w.logs.join("\n"), /duplicate tool/i);
  assert.match(w.logs.join("\n"), /unavailable model/i);
  assert.deepEqual(w.calls.map(c => c.modelId), [MODEL]);
});

for (const stop of ["pause", "timeout", "shutdown"] as const) {
  test(`${stop} during a send leaves one unknown result, no later tool or late continuation`, async () => {
    const w = await world();
    const controller = new AbortController();
    const results: DayLoopResult[] = [];
    let release!: () => void;
    const late = { promise: new Promise<void>(resolve => { release = resolve; }), cancelled: false };
    Object.assign(globalThis, { results, late, signal: controller.signal });
    await install(w, `
      pi.registerTool({ name: "slow_send", label: "Send", description: "Slow send", exposure: "model-only",
        parameters: { type: "object", properties: { text: { type: "string" } } },
        async execute(id, args, signal) {
          signal.addEventListener("abort", () => { globalThis.late.cancelled = true; });
          await globalThis.late.promise;
          return { content: [{ type: "text", text: "late success" }] };
        } });
      pi.on("before_agent_start", async () => {
        const run = getRun(); if (run) globalThis.results.push(await run({ ...request, signal: globalThis.signal }));
      });
    `);
    const shutdown = await w.start(c => c.modelId === OTHER_MODEL && c.lastRole === "user"
      ? { calls: [{ tool: "slow_send", args: { text: "one" } }, { tool: "dm", args: { text: "never" } }] } : { text: "done" });
    w.fake.push({ ...ui(1, "start"), answer_via: { tool: "slow_send" } });
    await until(() => activities(w.fake).some(a => a.kind === "tool_call") || acked(w.fake).length > 0);
    if (stop === "pause") w.fake.pause();
    else if (stop === "shutdown") await shutdown();
    else controller.abort();
    await until(() => stop === "timeout" ? acked(w.fake).includes(1) : activities(w.fake).some(a => a.kind === "turn_end"));
    release();
    await setImmediate();
    assert.equal(results[0]?.end, "aborted");
    assert.equal(late.cancelled, true);
    assert.deepEqual(results[0].calls.map(c => c.state), ["unknown"]);
    assert.deepEqual(w.fake.sent("POST", "/v1/agent/dm"), []);
    assert.deepEqual(acked(w.fake), stop === "timeout" ? [1] : []);
    assert.deepEqual(w.calls.map(c => c.modelId), stop === "timeout" ? [OTHER_MODEL, MODEL] : [OTHER_MODEL]);
    assert.deepEqual(activities(w.fake).filter(a => a.kind === "tool_result").map(a => a.is_error), [true]);
  });
}
