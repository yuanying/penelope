import assert from "node:assert/strict";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import { modelRef, type DeliveredEvent, type ModelCatalog, type SessionRotatedRequest, type TurnEndRequest } from "@penelope/contract";

import { claudeLimits } from "../src/claude-bridge.ts";
import { readConfig } from "../src/config.ts";
import { readState } from "../src/pi.ts";
import { type FakeBackend, until } from "./fake-backend.ts";
import { MODEL, OTHER_MODEL, PROVIDER } from "./fake-model.ts";
import { acked, activities, type World, ui, world } from "./world.ts";

const OPUS = "claude-bridge/claude-opus-5-5";
const OPUS_56 = "claude-bridge/claude-opus-5-6";
const SONNET = "claude-bridge/claude-sonnet-5-5";
const SONNET_56 = "claude-bridge/claude-sonnet-5-6";
const fixture = fileURLToPath(new URL("./fixtures/claude-bridge.ts", import.meta.url));
const safeAnswer = () => ({ text: "ordinary answer" });

async function deployment({ config }: World, env: Record<string, string | undefined> = {}, entrypoint = fixture): Promise<void> {
  const claudeDir = join(config.home, ".penelope", "claude-bridge");
  await mkdir(claudeDir, { recursive: true });
  await mkdir(config.agentDir, { recursive: true });
  await writeFile(join(claudeDir, "settings.json"), "{}\n");
  await writeFile(join(config.agentDir, "claude-bridge.json"), JSON.stringify({
    provider: { plan: "max", systemPromptPreset: false, strictMcpConfig: true, autoMemoryEnabled: false, longContextExtraUsage: false },
  }));
  const { claudeBridge } = readConfig({
    HOME: config.home, PI_CODING_AGENT_DIR: config.agentDir,
    PENELOPE_BACKEND_URL: config.backend.url, PENELOPE_BACKEND_TOKEN: config.backend.token,
    PENELOPE_NAME: "Example", PENELOPE_ROLE: "Example role", PENELOPE_OWNER: "Owner",
    PENELOPE_CLAUDE_BRIDGE: "on", CLAUDE_CONFIG_DIR: claudeDir, CLAUDE_CODE_OAUTH_TOKEN: "sk-ant-oat01-test-surrogate",
    NODE_EXTRA_CA_CERTS: "/example/ca.pem", SSL_CERT_FILE: "/example/ca.pem", ...env,
  });
  if (claudeBridge) config.claudeBridge = "entrypoint" in claudeBridge ? { ...claudeBridge, entrypoint } : claudeBridge;
}

async function catalog(fake: FakeBackend): Promise<string[]> {
  await until(() => fake.sent("PUT", "/v1/model-settings").length > 0);
  const { models } = fake.sent("PUT", "/v1/model-settings").at(-1) as ModelCatalog;
  return models.filter(({ provider }) => provider === PROVIDER || provider === "claude-bridge").map(modelRef).sort();
}

function nightly(): DeliveredEvent {
  return {
    seq: 1, source: "control", id: "nightly-1", summary: "nightly", delivery: "now", inline: true, payload: { kind: "nightly" },
    occurred_at: "2026-11-14T23:00:00Z", received_at: "2026-11-14T23:00:00Z",
    appended: { path: "/sources/control/2026-11-14.jsonl", lines: [1, 1] },
  };
}

const observed = Date.parse("2026-12-01T00:00:00Z");
const reset = String(observed / 1000 + 3600);

test("the bridge sends only complete pairs from this response and caps moderate overuse", () => {
  assert.deepEqual(claudeLimits({
    "anthropic-ratelimit-unified-5h-utilization": "1.5",
    "anthropic-ratelimit-unified-5h-reset": reset,
    "anthropic-ratelimit-unified-7d-utilization": "0.25",
    "anthropic-ratelimit-unified-7d-reset": String(observed / 1000 + 604800),
  }, observed), [
    { window: "5h", observed_at: "2026-12-01T00:00:00.000Z", utilization: 1, reset_at: "2026-12-01T01:00:00.000Z" },
    { window: "7d", observed_at: "2026-12-01T00:00:00.000Z", utilization: 0.25, reset_at: "2026-12-08T00:00:00.000Z" },
  ]);
});

test("a bad ratio does not become zero or suppress the other window", () => {
  for (const bad of ["", " ", "NaN", "0x1", "-0.1", "1.501", "Infinity", "80%"]) {
    assert.deepEqual(claudeLimits({
      "anthropic-ratelimit-unified-5h-utilization": bad,
      "anthropic-ratelimit-unified-5h-reset": reset,
      "anthropic-ratelimit-unified-7d-utilization": "0",
      "anthropic-ratelimit-unified-7d-reset": reset,
    }, observed), [
      { window: "7d", observed_at: "2026-12-01T00:00:00.000Z", utilization: 0, reset_at: "2026-12-01T01:00:00.000Z" },
    ]);
  }
});

test("an absent, expired, fractional or out-of-window reset is not reported", () => {
  for (const bad of ["", String(observed / 1000), reset + ".5", String(observed / 1000 + 5 * 3600 + 301)]) {
    assert.deepEqual(claudeLimits({
      "anthropic-ratelimit-unified-5h-utilization": "0.1",
      "anthropic-ratelimit-unified-5h-reset": bad,
      "anthropic-ratelimit-unified-7d-utilization": "0.4",
    }, observed), []);
  }
});

test("a stuck limit report does not hold the turn or ack and is cancelled on shutdown", async (t) => {
  const w = await world();
  await deployment(w);
  w.fake.modelSelection = { model: OPUS, thinking: "off" };
  const { fetch } = globalThis;
  let pending: AbortSignal | undefined;
  let body: unknown;
  t.mock.method(globalThis, "fetch", (url: string, init: RequestInit) => {
    if (url !== `${w.config.backend.url}/v1/claude-limits`) return fetch(url, init);
    body = JSON.parse(String(init.body));
    pending = init.signal!;
    return new Promise<Response>((_, reject) => pending!.addEventListener("abort", () => reject(pending!.reason)));
  });
  const stop = await w.start(safeAnswer);
  w.fake.push(ui(1, "simulate-limit"));
  await until(() => acked(w.fake).includes(1));
  const [turn] = w.fake.sent("POST", "/v1/turns/end") as TurnEndRequest[];
  assert.equal(turn?.result, "done");
  assert.equal(pending?.aborted, false);
  await stop();
  assert.equal(pending.aborted, true);
  assert.doesNotMatch(JSON.stringify(body) + w.logs.join("\n"), /private-response/);
});

test("a day loop reports bridge limits and returns only the safe failure", async () => {
  const w = await world();
  await deployment(w);
  w.config.ownerExtensionsDir = join(w.config.home, "owner");
  await mkdir(w.config.ownerExtensionsDir);
  await writeFile(join(w.config.ownerExtensionsDir, "index.ts"), `
    export default pi => pi.on("before_agent_start", async () => {
      let run;
      pi.events.emit("penelope:day-loop", accept => { run = accept; });
      if (!run) return;
      const model = { provider: "claude-bridge", id: "claude-opus-5-5" };
      await run({ model, systemPrompt: "Separate instructions", input: "simulate-limit" });
      const result = await run({ model, systemPrompt: "Separate instructions", input: "simulate-401" });
      return { message: { customType: "test", content: JSON.stringify(result.messages.at(-1)), display: false } };
    });
  `);
  await w.start(safeAnswer);
  w.fake.push(ui(1, "start"));
  await until(() => acked(w.fake).includes(1));
  assert.match(w.calls[0]!.lastText, /authentication failed/);
  assert.doesNotMatch(w.calls[0]!.lastText + w.logs.join("\n"), /private-response/);
  assert.equal(w.fake.sent("POST", "/v1/claude-limits").length, 1);
});

test("Claude bridge can repeat replies even when its model is marked", async () => {
  const w = await world();
  await deployment(w);
  await writeFile(join(w.config.agentDir, "models.json"), JSON.stringify({
    providers: { "claude-bridge": { models: [{ id: "claude-opus-5-5", promptGuidance: true }] } },
  }));
  w.fake.modelSelection = { model: OPUS, thinking: "off" };
  await w.start(safeAnswer);
  w.fake.push(ui(1, "simulate-repeated-replies"));
  await until(() => acked(w.fake).includes(1));
  assert.equal(w.fake.sent("POST", "/v1/agent/reply").length, 4);
  const [end] = w.fake.sent("POST", "/v1/turns/end") as TurnEndRequest[];
  assert.equal(end?.result, "done");
});

test("the bridge offers only undated Opus and Sonnet versions alongside the ordinary models", async () => {
  const w = await world();
  await deployment(w);
  await w.start(safeAnswer);
  assert.deepEqual(await catalog(w.fake), [OPUS, OPUS_56, SONNET, SONNET_56, `${PROVIDER}/${OTHER_MODEL}`, `${PROVIDER}/${MODEL}`].sort(), w.logs.join("\n"));
});

test("the first report after a bridge upgrade keeps all saved choices and the waiting job alongside the newest two versions per family", async () => {
  const w = await world();
  await deployment(w);
  const stop = await w.start(call => call.lastRole === "user"
    ? { calls: [{ tool: "subagent_start", args: { name: "helper", purpose: "Check", prompt: "check", model: OPUS } }] }
    : safeAnswer());
  w.fake.push(ui(1, "start"));
  await until(() => acked(w.fake).includes(1) && w.fake.selfEvents.length > 0);
  await stop();

  const path = join(w.config.home, "upgrade.ts");
  await writeFile(path, `
    import { bridge } from ${JSON.stringify(fixture)};
    export default bridge([
      "claude-opus-5-9", "claude-opus-5-5", "claude-opus-6-0", "claude-opus-5-6", "claude-opus-5-10",
      "claude-sonnet-5-6", "claude-sonnet-5-7", "claude-sonnet-5-5", "claude-sonnet-5-8", "claude-sonnet-4-6",
    ]);
  `);
  await deployment(w, {}, path);
  w.fake.modelSelection = { model: SONNET_56, thinking: "off" };
  w.fake.nightModelSelection = { model: OPUS_56, thinking: "off" };
  w.fake.subAgentSelection = { model: SONNET, thinking: "off" };
  const reports = () => w.fake.sent("PUT", "/v1/model-settings") as ModelCatalog[];
  const before = reports().length;
  await w.start(safeAnswer);
  await until(() => reports().length > before);
  const bridge = reports()[before]!.models.filter(model => model.provider === "claude-bridge");
  assert.deepEqual(bridge.map(modelRef).sort(), [
    OPUS, OPUS_56, SONNET, SONNET_56,
    "claude-bridge/claude-opus-6-0", "claude-bridge/claude-opus-5-10",
    "claude-bridge/claude-sonnet-5-8", "claude-bridge/claude-sonnet-5-7",
  ].sort());
});

for (const [label, env] of [
  ["disabled", { PENELOPE_CLAUDE_BRIDGE: "off" }],
  ["missing the surrogate", { CLAUDE_CODE_OAUTH_TOKEN: undefined }],
] as const) {
  test(`a bridge ${label} does not appear in the model catalog`, async () => {
    const w = await world();
    await deployment(w, env);
    await w.start(safeAnswer);
    assert.deepEqual(await catalog(w.fake), [`${PROVIDER}/${OTHER_MODEL}`, `${PROVIDER}/${MODEL}`].sort());
  });
}

for (const missing of [true, false]) {
  test(`a ${missing ? "missing" : "throwing"} bridge entry leaves other models available and logs a safe diagnostic`, async () => {
    const w = await world();
    const path = join(w.config.home, "bridge.ts");
    if (!missing) await writeFile(path, 'export default () => { throw new Error("private-response"); };\n');
    await deployment(w, {}, path);
    await w.start(safeAnswer);
    assert.deepEqual(await catalog(w.fake), [`${PROVIDER}/${OTHER_MODEL}`, `${PROVIDER}/${MODEL}`].sort());
    assert.match(w.logs.join("\n"), missing ? /Claude bridge.*entrypoint.*not found/i : /Claude bridge.*could not load/i);
    assert.doesNotMatch(w.logs.join("\n"), /private-response/);
  });
}

test("the bridge stays in the model catalog after the main session reloads a memory extension", async () => {
  const w = await world();
  await deployment(w);
  await w.start(safeAnswer);
  await catalog(w.fake);
  const dir = join(w.config.memoryDir, "extensions");
  await mkdir(dir);
  await writeFile(join(dir, "index.ts"), `
    export default function (pi) {
      pi.on("before_agent_start", ({ systemPrompt }) => ({ systemPrompt: systemPrompt + "\\nMemory extension loaded." }));
    }
  `);
  w.fake.push(ui(1, "hello"));
  await until(() => acked(w.fake).includes(1));
  assert.match(w.calls.at(-1)?.systemPrompt ?? "", /Memory extension loaded\./);
  assert.deepEqual((await catalog(w.fake)).filter((ref) => ref.startsWith("claude-bridge/")), [OPUS, OPUS_56, SONNET, SONNET_56]);
});

test("when Opus 5.6 is missing, 5.5 stays available but never replaces the saved 5.6 choice", async () => {
  const w = await world();
  const path = join(w.config.home, "bridge.ts");
  await writeFile(path, `
    import { bridge } from ${JSON.stringify(fixture)};
    export default bridge(["claude-opus-5-5", "claude-sonnet-5-5"]);
  `);
  await deployment(w, {}, path);
  w.fake.modelSelection = { model: OPUS_56, thinking: "off" };
  await w.start(safeAnswer);
  assert.deepEqual((await catalog(w.fake)).filter((ref) => ref.startsWith("claude-bridge/")), [OPUS, SONNET]);
  assert.doesNotMatch(w.logs.join("\n"), /Claude bridge.*did not register/);
  w.fake.push(ui(1, "hello"));
  await until(() => acked(w.fake).includes(1));
  const [turn] = w.fake.sent("POST", "/v1/turns/end") as TurnEndRequest[];
  assert.equal(turn?.result, "failed");
  assert.match(turn?.reason ?? "", /claude-bridge\/claude-opus-5-6.*deployment configuration/i);
  assert.deepEqual(w.calls, []);
});

test("an unavailable saved night bridge fails the workers rather than running the daytime model", async () => {
  const w = await world();
  w.fake.nightModelSelection = { model: SONNET, thinking: "off" };
  await w.start(safeAnswer);
  w.fake.push(nightly());
  await until(() => acked(w.fake).includes(1));
  const [rotation] = w.fake.sent("POST", "/v1/sessions/rotated") as SessionRotatedRequest[];
  const stages = rotation?.stages;
  assert.equal(stages?.reflection.result, "done");
  for (const report of [stages?.verifier, stages?.curator]) {
    assert.equal(report?.result, "failed");
    assert.match(report?.reason ?? "", /claude-bridge\/claude-sonnet-5-5.*deployment configuration/i);
  }
  assert.equal(stages?.session.result, "done");
  assert.equal(w.calls.length, 1);
});

test("the night stages fail without a fallback when they inherit an unavailable daytime bridge", async () => {
  const w = await world();
  w.fake.modelSelection = { model: OPUS, thinking: "off" };
  await w.start(safeAnswer);
  w.fake.push(nightly());
  await until(() => acked(w.fake).includes(1));
  const [rotation] = w.fake.sent("POST", "/v1/sessions/rotated") as SessionRotatedRequest[];
  for (const stage of [rotation?.stages?.reflection, rotation?.stages?.verifier, rotation?.stages?.curator]) {
    assert.equal(stage?.result, "failed");
    assert.ok(stage?.reason?.includes(OPUS), stage?.reason);
  }
  assert.deepEqual(w.calls, []);
});

test("an ordinary night default runs the night workers even if the saved daytime bridge is unavailable", async () => {
  const w = await world();
  w.fake.modelSelection = { model: OPUS, thinking: "off" };
  w.config.nightModel = { provider: PROVIDER, id: OTHER_MODEL };
  await w.start(safeAnswer);
  w.fake.push(nightly());
  await until(() => acked(w.fake).includes(1));
  const [rotation] = w.fake.sent("POST", "/v1/sessions/rotated") as SessionRotatedRequest[];
  assert.equal(rotation?.stages?.reflection.result, "failed");
  assert.deepEqual([rotation?.stages?.verifier.result, rotation?.stages?.curator.result], ["done", "done"]);
  assert.deepEqual(w.calls.map(({ modelId }) => modelId), [OTHER_MODEL, OTHER_MODEL]);
});

test("the night workers use the saved bridge override with only their file tools", async () => {
  const w = await world();
  await deployment(w);
  w.fake.modelSelection = { model: OPUS_56, thinking: "off" };
  w.fake.nightModelSelection = { model: SONNET, thinking: "off" };
  await w.start(safeAnswer);
  w.fake.push(nightly());
  await until(() => acked(w.fake).includes(1));
  const lines = activities(w.fake).flatMap((entry) => entry.kind === "message" ? [entry.text] : []);
  assert.match(lines[0] ?? "", /^claude-opus-5-6: .*\bbash\b/);
  assert.deepEqual(lines.slice(1), ["claude-sonnet-5-5: edit find grep ls read write", "claude-sonnet-5-5: edit find grep ls move read remove write"]);
});

test("a sub-agent sends the safe bridge failure both to the backend and to the main agent", async () => {
  const w = await world();
  await deployment(w);
  await w.start((call) => {
    if (call.lastRole !== "user") return safeAnswer();
    w.fake.modelSelection = { model: OPUS, thinking: "off" };
    return { calls: [{ tool: "subagent_start", args: { name: "helper", purpose: "Check", prompt: "simulate-401" } }] };
  });
  w.fake.push(ui(1, "start a helper"));
  await until(() => w.fake.selfEvents.length > 0);
  const turns = w.fake.sent("POST", "/v1/turns/end") as TurnEndRequest[];
  const helper = turns.find(({ agent }) => agent === "helper");
  assert.equal(helper?.result, "failed");
  assert.match(helper?.reason ?? "", /claude-bridge\/claude-opus-5-5.*authentication failed/i);
  assert.doesNotMatch(JSON.stringify(w.fake.received) + w.logs.join("\n"), /private-response/);
  assert.ok(JSON.stringify(w.fake.selfEvents[0]).includes(helper!.reason!));
});

for (const [input, reason] of [
  ["simulate-429", "temporarily rate-limited"],
  ["simulate-401", "authentication failed"],
  ["simulate-plan-window", "subscription usage limit was reached"],
] as const) {
  test(`the bridge reports ${reason} without exposing the provider response`, async () => {
    const w = await world();
    await deployment(w);
    w.fake.modelSelection = { model: OPUS, thinking: "off" };
    await w.start(safeAnswer);
    w.fake.push(ui(1, input));
    await until(() => acked(w.fake).includes(1));
    const [turn] = w.fake.sent("POST", "/v1/turns/end") as TurnEndRequest[];
    assert.equal(turn?.result, "failed");
    assert.ok(turn?.reason?.includes(OPUS) && turn.reason.includes(reason), turn?.reason);
    assert.doesNotMatch(JSON.stringify(w.fake.received) + w.logs.join("\n"), /private-response/);
    assert.doesNotMatch(await readFile((await readState(w.config))!.file, "utf8"), /private-response/);
  });
}
