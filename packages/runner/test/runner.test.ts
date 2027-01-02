import assert from "node:assert/strict";
import { chmod, link, mkdir, readFile, readdir, stat, symlink, unlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { before, test } from "node:test";

import { SessionManager, SettingsManager } from "@earendil-works/pi-coding-agent";
import { Backend } from "@penelope/sandbox-client";
import type { DeliveredEvent, MemoryRepairRequest, SessionRotatedRequest, TurnEndRequest, TurnLine } from "@penelope/contract";

import type { Config } from "../src/config.ts";
import { TurnModels } from "../src/model-settings.ts";
import { newSessionFile, openSession, readState, writeState } from "../src/pi.ts";
import { FOLDING, foldAskInput } from "../src/prompts.ts";
import { type FakeBackend, until } from "./fake-backend.ts";
import { fakeRuntime, MODEL, OTHER_MODEL, PROVIDER, type Answer, type Call, type Script } from "./fake-model.ts";
import { acked, activities, closers, heartbeat, posts, ui, world } from "./world.ts";

before(() => { process.env.TZ = "UTC"; });

function slack(seq: number, delivery: "now" | "batch"): DeliveredEvent {
  return {
    seq,
    source: "slack",
    id: `s-${seq}`,
    stream: "ops",
    occurred_at: "2026-11-14T09:00:00Z",
    received_at: "2026-11-14T09:00:00Z",
    summary: `slack message ${seq}`,
    delivery,
    inline: false,
    appended: { path: "/sources/slack/ops/2026-11-14.jsonl", lines: [seq, seq] },
  };
}

function nightly(seq: number, reviewDate?: string): DeliveredEvent {
  return {
    seq,
    source: "control",
    id: `nightly-${seq}`,
    occurred_at: "2026-11-14T23:00:00Z",
    received_at: "2026-11-14T23:00:00Z",
    summary: "nightly",
    delivery: "now",
    inline: true,
    payload: { kind: "nightly", ...(reviewDate ? { review_date: reviewDate } : {}) },
    appended: { path: "/sources/control/2026-11-14.jsonl", lines: [1, 1] },
  };
}

/** The lines of an input's `<events>`, read back as JSON; none when the input is not one. */
function events(input: string): (TurnLine & Record<string, unknown>)[] {
  const block = /^<events>\n([\s\S]*)\n<\/events>$/.exec(input)?.[1];
  return block === undefined ? [] : block.split("\n").map((line) => JSON.parse(line) as TurnLine & Record<string, unknown>);
}

/** The `day` of the one rotation's reads, checked to be a UTC date between `startDay` and now. */
function readsDay(fake: FakeBackend, startDay: string): string {
  const endDay = new Date().toISOString().slice(0, 10);
  const [rotation] = fake.sent("POST", "/v1/sessions/rotated") as SessionRotatedRequest[];
  const day = rotation?.memory_reads?.day;
  assert.ok(day && [startDay, endDay].includes(day));
  return day;
}

test("the main session does not advertise a disabled console", async () => {
  const { fake, start, calls } = await world();
  await start(() => ({ text: "Here." }));
  fake.push(ui(1, "hello"));
  await until(() => acked(fake).includes(1));
  assert.doesNotMatch(calls[0]!.systemPrompt, /\bconsole\b/i);
});

test("the main session waits for the console answer and opens with its reply route", async () => {
  const { config, fake, start, calls } = await world();
  let enable!: (enabled: boolean) => void;
  fake.consoleEnabled = new Promise<boolean>((resolve) => { enable = resolve; });
  await start(() => ({ text: "Here." }));
  fake.push({ ...ui(1, "hello"), source: "console" });
  try {
    await until(() => fake.received.some(({ path }) => path === "/v1/console" || path === "/v1/events"));
    assert.equal(await readState(config), undefined);
  } finally {
    enable(true);
  }
  await until(() => acked(fake).includes(1));
  assert.match(calls[0]!.systemPrompt, /`console`[^\n]*plain turn text[^\n]*`dm`/);
  assert.equal(events(calls[0]!.lastText)[0]!.text, "hello");
});

const speechId = "f8871a4c-108b-4aa4-8753-a38c7d1c41e4";
const houseEvent = {
  seq: 12, source: "house", stream: "living", delivery: "batch", inline: true,
  occurred_at: "2026-11-14T09:00:00Z", received_at: "2026-11-14T09:00:00Z", summary: "In the living room",
  appended: { path: "/sources/house/living/2026-11-14.jsonl", lines: [1, 1] },
} satisfies Omit<DeliveredEvent, "id" | "payload">;

for (const { id, payload } of [
  { id: 12, payload: { kind: "speech", id: speechId, text: "Hello" } },
  { id: "12", payload: { kind: "reaction", id: "78b40287-102c-40a3-8990-03dc297c2fc5", target: { id: speechId } } },
]) {
  test(`react resolves a batched ${payload.kind} seq to the speech UUID`, async () => {
    const { fake, start } = await world();
    fake.reactionResult = { id: speechId, emoji: "coffee", added: true, changed: true };
    await start(call => call.lastRole === "user" ? { calls: [{ tool: "react", args: { id, emoji: "coffee" } }] } : { text: "Done" });
    fake.push({ ...houseEvent, id: payload.id, payload });
    await until(() => acked(fake).includes(12));
    assert.deepEqual(fake.sent("POST", "/v1/agent/react"), [{ id: speechId, emoji: "coffee" }]);
  });
}

test("react rejects non-speech, missing and malformed targets without sending to the house", async () => {
  const { fake, start } = await world();
  const ids = [12, "13", "1e1"];
  await start(call => call.lastRole === "user" ? { calls: ids.map(id => ({ tool: "react", args: { id, emoji: "coffee" } })) } : { text: "Done" });
  fake.push({ ...houseEvent, delivery: "now", id: speechId, payload: { kind: "entry", id: speechId } });
  await until(() => acked(fake).includes(12));
  assert.deepEqual(fake.sent("POST", "/v1/agent/react"), []);
  const results = activities(fake).filter(a => a.kind === "tool_result");
  assert.equal(results.length, ids.length);
  for (const result of results) {
    assert.ok(result.is_error);
    assert.match(result.output, /house speech or reaction event seq.*speech UUID/);
  }
});

/** Answers the owner with a reply, then stops. */
const replying: Script = (call) =>
  call.lastRole === "user" ? { thinking: "they said hello", calls: [{ tool: "reply", args: { text: "hi" } }] } : { text: "replied" };

test("an event becomes a turn; the reply, the activities, the turn's end and the ack follow", async () => {
  const { fake, start, calls } = await world();
  await start(replying);
  fake.push(ui(1, "hello"));
  await until(() => acked(fake).includes(1));

  // Guards against: the owner's message not reaching the turn as the event it was.
  assert.deepEqual(
    events(calls[0]!.userTexts.at(-1)!).map((line) => [line.seq, line.source, line.text]),
    [[1, "ui", "hello"]],
  );
  const sent = activities(fake);
  const turnId = sent[0]!.turn_id;
  assert.deepEqual(fake.sent("POST", "/v1/agent/reply"), [{ text: "hi" }]);
  assert.deepEqual(sent.filter((activity) => activity.kind === "house_reply").map((activity) => activity.speech_id), ["r-1"]);

  assert.deepEqual(
    sent.map((a) => a.kind),
    ["turn_start", "thinking", "tool_call", "house_reply", "tool_result", "message", "turn_end"],
  );
  assert.ok(sent.every((a) => a.turn_id === turnId));
  assert.deepEqual(fake.sent("POST", "/v1/turns/end"), [{ agent: "main", turn_id: turnId, result: "done", seqs: [1] }]);

  const order = fake.order().filter((r) => r === "POST /v1/turns/end" || r === "POST /v1/events/ack");
  assert.deepEqual(order, ["POST /v1/turns/end", "POST /v1/events/ack"]);
});

test("the system prompt reports moving out only while the agent lives outside the house", async () => {
  const { fake, start, calls } = await world();
  fake.resident = false;
  await start(() => ({ text: "ok" }));
  fake.push(ui(1, "first"));
  await until(() => acked(fake).includes(1));
  fake.resident = true;
  fake.push(ui(2, "second"));
  await until(() => acked(fake).includes(2));
  assert.match(calls[0]!.systemPrompt, /You live outside the house/);
  assert.doesNotMatch(calls[1]!.systemPrompt, /You live outside the house/);
});

// Guards against: a day turn sending the backend something else, or in another order.
test("a day turn sends the backend its activities, the request before folding's, its end and the ack, in that order", async () => {
  const { fake, start } = await world();
  await start((call) => {
    if (call.lastRole !== "user") return {};
    if (call.lastText.includes(foldAskInput())) return { text: "noted", tokens: 12_345 };
    return { thinking: "they said hello", calls: [{ tool: "dm", args: { text: "hi" } }], tokens: 8_000 };
  });
  fake.push({ ...ui(1, "hello"), answer_via: { tool: "dm" } });
  await until(() => acked(fake).includes(1));

  // The reply itself goes to the backend beside the activities, in no fixed order with them.
  assert.deepEqual(posts(fake).filter((line) => !line.startsWith("/v1/agent/dm ")), [
    '/v1/activity {"agent":"main","activities":[{"kind":"turn_start","at":"<at>","turn_id":"turn-1"}]}',
    '/v1/activity {"agent":"main","activities":[{"at":"<at>","turn_id":"turn-1","kind":"thinking","text":"they said hello"}]}',
    '/v1/activity {"agent":"main","activities":[{"at":"<at>","turn_id":"turn-1","kind":"tool_call","call_id":"call-1","name":"dm","arguments":{"text":"hi"}}]}',
    '/v1/activity {"agent":"main","activities":[{"kind":"house_reply","turn_id":"turn-1","at":"<at>","speech_id":"r-1"}]}',
    '/v1/activity {"agent":"main","activities":[{"at":"<at>","turn_id":"turn-1","kind":"tool_result","call_id":"call-1","is_error":false,'
      + '"output":"Sent, id r-1.\\nDestination: direct message to lee"}]}',
    '/v1/activity {"agent":"main","activities":[{"at":"<at>","turn_id":"turn-1","kind":"message","text":"noted"}]}',
    '/v1/activity {"agent":"main","activities":[{"kind":"turn_end","at":"<at>","turn_id":"turn-1"}]}',
    '/v1/turns/end {"agent":"main","turn_id":"turn-1","result":"done","seqs":[1],"context":{"tokens":12345,"context_window":200000}}',
    '/v1/events/ack {"agent":"main","seqs":[1]}',
  ]);
});

// Guards against: Pi's run that an extension starts after a turn ended being recorded into that turn.
test("a run an extension starts while the ended turn settles its trial is not recorded in that turn", async () => {
  const { fake, start, config, calls } = await world({ turnFold: false });
  await mkdir(join(config.memoryDir, "extensions"));
  // Once the turn is done, the extension starts a run of its own when the trial's result is being written.
  await writeFile(join(config.memoryDir, "extensions", "index.ts"), `
    import { watch } from "node:fs";
    export default function (pi) {
      let armed = false;
      pi.on("agent_settled", () => {
        if (armed) return;
        armed = true;
        const watcher = watch(${JSON.stringify(config.home)}, { persistent: false }, (_, name) => {
          if (name !== ".penelope-extension-trials.json.tmp") return;
          watcher.close();
          pi.sendUserMessage("the extension's input");
        });
      });
    }
  `);
  await start((call) => call.lastText === "the extension's input"
    ? { text: "the extension's answer", tokens: 9_000 }
    : { text: "the answer to hello", tokens: 1_000 });
  fake.push(ui(1, "hello"));
  await until(() => acked(fake).includes(1));
  await until(() => calls.length === 2);

  assert.deepEqual(activities(fake).filter((a) => a.kind === "message").map((a) => a.text), ["the answer to hello"]);
  assert.deepEqual((fake.sent("POST", "/v1/turns/end") as TurnEndRequest[]).map((end) => end.context?.tokens), [1_000]);
});

/** A promise and the function that resolves it. */
function opened(): { promise: Promise<void>; resolve: () => void } {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => (resolve = done));
  return { promise, resolve };
}

// Guards against: a turn's start reaching the backend before an activity of the turn before it.
test("the next turn's start waits for a late house reply of the turn before", async (t) => {
  const { fake, start, config, calls } = await world({ turnFold: false });
  const url = await fake.url;
  const fetch = globalThis.fetch;
  const replyHeld = opened();
  const runDone = opened();
  const firstEnding = opened();
  let first: string | undefined;
  let secondStart: Promise<Response> | undefined;
  // The extension reaches the test through a global: it runs in the runner's process.
  const globals = globalThis as typeof globalThis & { lateReply?: EventTarget };
  const signals = globals.lateReply = new EventTarget();
  signals.addEventListener("done", () => runDone.resolve(), { once: true });
  t.after(() => {
    delete globals.lateReply;
    runDone.resolve();
    replyHeld.resolve();
  });
  // The first turn's turn_end is answered only after the extension's run replied; that reply's activity is held.
  t.mock.method(globalThis, "fetch", async (input: string, init?: RequestInit) => {
    if (input === `${url}/v1/activity` && typeof init?.body === "string") {
      const [activity] = (JSON.parse(init.body) as { activities: { kind: string; turn_id: string }[] }).activities;
      if (activity!.kind === "turn_start") {
        if (first === undefined) first = activity!.turn_id;
        else return secondStart = fetch(input, init);
      }
      if (activity!.kind === "turn_end" && activity!.turn_id === first) {
        firstEnding.resolve();
        await runDone.promise;
      }
      if (activity!.kind === "house_reply") await replyHeld.promise;
    }
    return fetch(input, init);
  });
  await mkdir(join(config.memoryDir, "extensions"));
  await writeFile(join(config.memoryDir, "extensions", "index.ts"), `
    export default function (pi) {
      let settled = 0;
      pi.on("agent_settled", () => {
        settled++;
        if (settled === 1) globalThis.lateReply.addEventListener("run", () => pi.sendUserMessage("the extension's input"), { once: true });
        if (settled === 2) globalThis.lateReply.dispatchEvent(new Event("done"));
      });
    }
  `);
  await start((call) => call.lastText === "the extension's input"
    ? { calls: [{ tool: "reply", args: { text: "a late message" } }] }
    : { text: "done" });
  fake.push(ui(1, "hello"));
  await firstEnding.promise;
  signals.dispatchEvent(new Event("run"));
  await until(() => acked(fake).includes(1));
  fake.push(ui(2, "next"));
  await until(() => calls.some((call) => call.lastText.includes("next")));
  await secondStart;
  replyHeld.resolve();
  await until(() => acked(fake).includes(2));
  await until(() => activities(fake).some((a) => a.kind === "house_reply"));

  assert.deepEqual(
    activities(fake).filter((a) => a.kind === "turn_start" || a.kind === "house_reply").map((a) => [a.kind, a.turn_id === first ? 1 : 2]),
    [["turn_start", 1], ["house_reply", 1], ["turn_start", 2]],
  );
});

test("mood without a face is rejected before reaching the backend", async () => {
  const { fake, start, calls } = await world();
  await start((call) => call.lastRole === "user"
    ? { calls: [{ tool: "mood", args: { mood: "Calm and curious." } }] }
    : { text: "Received" });
  fake.push(ui(1, "Set your mood."));
  await until(() => acked(fake).includes(1));

  const result = calls.find((call) => call.lastRole === "toolResult");
  assert.ok(result);
  assert.match(result.lastText, /Validation failed for tool "mood":.*\bface\b/s);
  assert.deepEqual(fake.sent("POST", "/v1/mood"), []);
});

test("turn-end permission repair leaves .git and aliases of HOME files private", async () => {
  const { fake, start, config, logs } = await world();
  await chmod(config.memoryDir, 0o2770);
  const note = join(config.home, "private.md");
  const git = join(config.memoryDir, ".git");
  await mkdir(git);
  await writeFile(join(git, "config"), "", { mode: 0o600 });
  await writeFile(note, "private", { mode: 0o600 });
  await symlink(note, join(config.memoryDir, "symlink.md"));
  await link(note, join(config.memoryDir, "hardlink.md"));

  await start(() => ({ text: "Received" }));
  fake.push(ui(1, "hello"));
  await until(() => acked(fake).includes(1));

  assert.equal((await stat(note)).mode & 0o777, 0o600);
  assert.equal((await stat(join(git, "config"))).mode & 0o777, 0o600);
  assert.ok(logs.includes("memory: permissions repaired=0 unrepaired=1"));
});

test("the owner's new model and thinking level apply on the next turn without losing the conversation", async () => {
  const { fake, start, calls } = await world({ turnFold: false });
  await start(() => ({ text: "Received" }));
  fake.push(ui(1, "first"));
  await until(() => acked(fake).includes(1));
  assert.equal(calls[0]?.modelId, MODEL);

  fake.modelSelection = { model: `${PROVIDER}/${OTHER_MODEL}`, thinking: "low" };
  fake.push(ui(2, "second"));
  await until(() => acked(fake).includes(2));
  assert.equal(calls[1]?.modelId, OTHER_MODEL);
  assert.equal(calls[1]?.reasoning, "low");
  assert.deepEqual(calls[1]?.userTexts.flatMap((input) => events(input).map((line) => line.text)), ["first", "second"]);
});

test("a pause cancels compaction before a switch to a smaller model and leaves the previous model selected", { timeout: 5_000 }, async (t) => {
  const { config, fake } = await world();
  const modelRuntime = await fakeRuntime(config.home, () => ({ text: "done", tokens: 100_000 }));
  const turnModels = new TurnModels(modelRuntime, new Backend({ ...config.backend, agent: "main" }), () => {});
  const { session, close } = await openSession({
    config, modelRuntime, turnModels, settings: () => SettingsManager.inMemory({ compaction: { keepRecentTokens: 1 } }),
    log: () => {}, tools: [], extensions: [],
  }, "Test", SessionManager.inMemory(config.home));
  t.after(close);
  await session.prompt("earlier");
  await session.prompt("recent");

  fake.modelSelection = { model: `${PROVIDER}/${OTHER_MODEL}`, thinking: "low" };
  const pause = new AbortController();
  let cancelled = false;
  session.subscribe((event) => {
    if (event.type === "compaction_start") pause.abort();
    if (event.type === "compaction_end") cancelled = event.aborted;
  });
  await turnModels.prepare(session, pause.signal);
  assert.ok(cancelled);
  assert.equal(session.model?.id, MODEL);
});

const guidanceHeading = /# Daytime guidance\b/g;

test("daytime guidance follows each model switch without changing across consecutive turns", async () => {
  const { fake, start, calls, config } = await world({ turnFold: false });
  await mkdir(config.agentDir, { recursive: true });
  await writeFile(join(config.agentDir, "models.json"), JSON.stringify({
    providers: { [PROVIDER]: { models: [{ id: OTHER_MODEL, promptGuidance: true }] } },
  }));
  await start(() => ({ text: "Received" }));

  for (const [index, model] of [MODEL, OTHER_MODEL, OTHER_MODEL, MODEL].entries()) {
    fake.modelSelection = { model: `${PROVIDER}/${model}`, thinking: "low" };
    fake.push(ui(index + 1, `turn ${index + 1}`));
    await until(() => acked(fake).includes(index + 1));
  }

  assert.deepEqual(calls.map((call) => [call.modelId, [...call.systemPrompt.matchAll(guidanceHeading)].length]), [
    [MODEL, 0], [OTHER_MODEL, 1], [OTHER_MODEL, 1], [MODEL, 0],
  ]);
  assert.equal(calls[1]!.systemPrompt, calls[2]!.systemPrompt);
});

test("the system prompt is hers, with her memory after it", async () => {
  const { fake, start, calls, config } = await world();
  await writeFile(join(config.memoryDir, "always.md"), "毎朝 CI を見る。");
  await writeFile(join(config.memoryDir, "INDEX.md"), "Watering rota");
  await mkdir(join(config.memoryDir, "recent"));
  await writeFile(join(config.memoryDir, "recent/routines.md"), "Morning watering");
  await start(replying);
  fake.push(ui(1, "hello"));
  await until(() => acked(fake).includes(1));
  // Guards against: a session started without who she is or without her memory.
  assert.ok(calls[0]!.systemPrompt.includes(config.identity.name));
  assert.ok(calls[0]!.systemPrompt.includes(config.identity.role));
  assert.ok(calls[0]!.systemPrompt.includes("毎朝 CI を見る。"));
  assert.doesNotMatch(calls[0]!.systemPrompt, /Watering rota|Morning watering|summarizer|available summaries/);
});

const greetingExtension = (name: string) => `
    export default function (pi) {
      pi.registerTool({
        name: ${JSON.stringify(name)},
        label: "Greet",
        description: "Say hello",
        parameters: { type: "object", properties: {} },
        async execute() {
          return { content: [{ type: "text", text: "Hello" }], details: {} };
        },
      });
    }
  `;

async function writeMemoryExtension(config: Config, source = greetingExtension("memory_greet")): Promise<void> {
  const dir = join(config.memoryDir, "extensions");
  await mkdir(dir, { recursive: true });
  await writeFile(join(dir, "index.ts"), source);
}

test("the main session reloads disk extensions between turns, keeping codemode", async () => {
  const { fake, start, calls, config } = await world();
  config.imageSkills = [];
  await skills(config.imageSkillsDir, { goals: "Goals of the image." });
  config.ownerExtensionsDir = join(config.home, "..", "owner-extensions");
  const ownerEntries = join(config.ownerExtensionsDir, "extensions");
  await mkdir(ownerEntries, { recursive: true });
  await writeFile(join(ownerEntries, "greet.ts"), greetingExtension("owner_greet"));
  await start((call) => {
    if (call.lastRole === "user" && call.lastText.includes('"text":"hello again"')) {
      return { calls: [{ tool: "codemode", args: { code: "return await tools.memory_greet({});" } }] };
    }
    return call.userTexts.length === 1 ? { thinking: "first turn thinking", text: "hello" } : { text: "hello" };
  });
  fake.push(ui(1, "hello"));
  await until(() => acked(fake).includes(1));
  assert.ok(calls[0]!.tools.includes("owner_greet"));
  assert.ok(calls[0]!.tools.includes("codemode"));

  await writeMemoryExtension(config);
  await skills(join(config.memoryDir, "skills"), { example: "A new skill in memory." });
  fake.push(ui(2, "hello again"));
  await until(() => acked(fake).includes(2));
  const afterReload = calls.at(-1)!;
  assert.ok(afterReload.tools.includes("owner_greet") && afterReload.tools.includes("memory_greet"));
  assert.equal(afterReload.lastRole, "toolResult");
  assert.match(afterReload.lastText, /Script completed[\s\S]*Hello/);
  assert.match(afterReload.systemPrompt, /A new skill in memory/);
  assert.doesNotMatch(afterReload.systemPrompt, /Goals of the image/, "reload keeps the empty image skill allow-list");
  assert.ok(afterReload.userTexts.some((text) => text.includes('"text":"hello"')), "reload preserves the current session");
  assert.ok(!JSON.stringify(afterReload.messages).includes("first turn thinking"), "folding still applies after reload");

  fake.push(nightly(3));
  await until(() => acked(fake).includes(3));
  const curator = calls.find((call) => isCurator(config, call));
  assert.ok(curator);
  assert.ok(!curator.tools.includes("owner_greet") && !curator.tools.includes("memory_greet"));
});

test("codemode cannot send replies that would be lost from the folded context", async () => {
  const { fake, start, calls } = await world();
  await start((call) => call.lastRole === "user"
    ? { calls: [{ tool: "codemode", args: {
      code: 'return ALL_TOOLS.some(({name}) => name === "reply" || name === "dm" || name === "reply_to_agent") ? "reply available" : "no reply tools";',
    } }] }
    : { text: "done" });
  fake.push(ui(1, "Check the script's available tools."));
  await until(() => acked(fake).includes(1));
  assert.match(calls.at(-1)!.lastText, /Script completed[\s\S]*no reply tools/);
});

test("an invalid owner extension is reported in the next turn without stopping the main session", async () => {
  const { fake, start, calls, config, logs } = await world();
  config.ownerExtensionsDir = join(config.home, "..", "owner-extensions");
  const entries = join(config.ownerExtensionsDir, "extensions");
  await mkdir(entries, { recursive: true });
  await writeFile(join(entries, "broken.ts"), "export default function (");

  await start(() => ({ text: "hello" }));
  fake.push(ui(1, "hello"));
  await until(() => acked(fake).includes(1));
  assert.equal(calls.length, 1);
  assert.match(calls[0]!.lastText, /broken\.ts/);
  assert.match(logs.join("\n"), /broken\.ts: Failed to load extension/);
});

test("a memory extension handler that throws does not end the turn and is reported in the next input", async () => {
  const { fake, start, calls, config } = await world();
  const dir = join(config.memoryDir, "extensions");
  await mkdir(dir);
  await writeFile(join(dir, "index.ts"), `
    export default function (pi) {
      pi.on("before_agent_start", () => { throw new Error("broken handler"); });
    }
  `);
  await start(() => ({ text: "hello" }));
  fake.push(ui(1, "hello"));
  await until(() => acked(fake).includes(1));
  assert.equal((fake.sent("POST", "/v1/turns/end").at(-1) as TurnEndRequest).result, "done");

  fake.push(ui(2, "hello again"));
  await until(() => acked(fake).includes(2));
  assert.match(calls.at(-1)!.lastText, /handler_error.*before_agent_start: broken handler/);
});

test("a failed first turn with changed memory extensions disables them for the next turn", async () => {
  const { fake, start, calls, config } = await world({ turnFold: false });
  config.ownerExtensionsDir = join(config.home, "..", "owner-extensions");
  await mkdir(config.ownerExtensionsDir);
  await writeFile(join(config.ownerExtensionsDir, "index.ts"), greetingExtension("owner_greet"));
  await start((call) => call.tools.includes("memory_greet") ? { error: "trial failed" } : { text: "hello" });
  fake.push(ui(1, "before change"));
  await until(() => acked(fake).includes(1));
  await writeMemoryExtension(config);
  fake.push(ui(2, "trial"));
  await until(() => acked(fake).includes(2));
  assert.ok(calls.at(-1)!.tools.includes("memory_greet"));
  assert.equal((fake.sent("POST", "/v1/turns/end").at(-1) as TurnEndRequest).result, "failed");

  fake.push(ui(3, "after failure"));
  await until(() => acked(fake).includes(3));
  const recovered = calls.at(-1)!;
  assert.ok(!recovered.tools.includes("memory_greet") && recovered.tools.includes("owner_greet"));
  assert.match(recovered.lastText, /memory_extensions_disabled.*failed/);
});

test("a restart without a completed trial does not load the same memory extensions", async () => {
  const { fake, start, calls, config } = await world();
  await writeMemoryExtension(config);
  const stop = await start(() => ({ text: "hello" }));
  await until(() => fake.received.some((r) => r.path === "/v1/events"));
  await stop();

  await start(() => ({ text: "hello" }));
  fake.push(ui(1, "after restart"));
  await until(() => acked(fake).includes(1));
  assert.ok(!calls[0]!.tools.includes("memory_greet"));
  assert.match(calls[0]!.lastText, /memory_extensions_disabled.*before the first turn finished/);
});

/** Writes skills/<name>/SKILL.md under `dir`, one for each name. */
async function skills(dir: string, described: Record<string, string>): Promise<void> {
  for (const [name, description] of Object.entries(described)) {
    await mkdir(join(dir, name), { recursive: true });
    await writeFile(join(dir, name, "SKILL.md"), `---\nname: ${name}\ndescription: ${description}\n---\n\n# ${name}\n`);
  }
}

test("the owner's skills are listed beside the memory's, and the owner's wins a name in both", async () => {
  const { fake, start, calls, config } = await world({ ownerSkills: true });
  await skills(config.ownerSkillsDir!, { porkadot: "Porkadot of the owner." });
  await skills(join(config.memoryDir, "skills"), { porkadot: "Her own porkadot.", diary: "Her own diary." });
  await start(replying);
  fake.push(ui(1, "hello"));
  await until(() => acked(fake).includes(1));
  const prompt = calls[0]!.systemPrompt;
  // Guards against: the owner's skills not reaching her, or her own copy of one taking its place.
  assert.ok(prompt.includes(join(config.ownerSkillsDir!, "porkadot", "SKILL.md")));
  assert.ok(prompt.includes("Porkadot of the owner."));
  assert.ok(!prompt.includes("Her own porkadot."));
  assert.ok(prompt.includes("Her own diary."), "the memory's skills are still listed");
});

test("the image's skills are listed, and a name the owner or the memory also has is theirs", async () => {
  const { fake, start, calls, config } = await world({ ownerSkills: true });
  await skills(config.imageSkillsDir, { goals: "Goals of the image.", portrait: "Portrait of the image.", drawing: "Drawing of the image." });
  await skills(config.ownerSkillsDir!, { goals: "Goals of the owner." });
  await skills(join(config.memoryDir, "skills"), { portrait: "Her own portrait." });
  await start(replying);
  fake.push(ui(1, "hello"));
  await until(() => acked(fake).includes(1));
  const prompt = calls[0]!.systemPrompt;
  // Guards against: the image's skills not reaching her, or taking the place of a copy the deployment gives or she wrote.
  assert.ok(prompt.includes("Drawing of the image."));
  assert.ok(prompt.includes("Goals of the owner."));
  assert.ok(!prompt.includes("Goals of the image."));
  assert.ok(prompt.includes("Her own portrait."));
  assert.ok(!prompt.includes("Portrait of the image."));
});

test("an image skill allow-list selects only the named image skills in the main session", async () => {
  const { fake, start, calls, config, logs } = await world({ ownerSkills: true });
  config.imageSkills = ["goals", "missing"];
  await skills(config.imageSkillsDir, { goals: "Goals of the image.", slack: "Slack of the image." });
  await skills(config.ownerSkillsDir!, { example: "A skill of the owner." });
  await skills(join(config.memoryDir, "skills"), { diary: "Her own diary." });
  await start(() => ({ text: "hello" }));
  fake.push(ui(1, "hello"));
  await until(() => acked(fake).includes(1));
  const prompt = calls[0]!.systemPrompt;
  assert.match(prompt, /Goals of the image/);
  assert.doesNotMatch(prompt, /Slack of the image/);
  assert.match(prompt, /A skill of the owner/);
  assert.match(prompt, /Her own diary/);
  assert.match(logs.join("\n"), /image skill "missing"/);
});

test("a read-only directory of the owner's skills is read and left as it was", async () => {
  const { fake, start, calls, config } = await world({ ownerSkills: true });
  const dir = config.ownerSkillsDir!;
  await skills(dir, { vmapi: "Vmapi of the owner." });
  const file = join(dir, "vmapi", "SKILL.md");
  const before = { content: await readFile(file, "utf8"), mtime: (await stat(file)).mtimeMs };
  await chmod(file, 0o444);
  await chmod(join(dir, "vmapi"), 0o555);
  await chmod(dir, 0o555);
  closers.push(async () => {
    await chmod(dir, 0o755);
    await chmod(join(dir, "vmapi"), 0o755);
  });
  await start(replying);
  fake.push(ui(1, "hello"));
  await until(() => acked(fake).includes(1));
  // Guards against: a runner that needs to write where the owner's skills are mounted read-only.
  assert.ok(calls[0]!.systemPrompt.includes("Vmapi of the owner."));
  assert.deepEqual(await readdir(dir), ["vmapi"]);
  assert.deepEqual(await readdir(join(dir, "vmapi")), ["SKILL.md"]);
  assert.deepEqual({ content: await readFile(file, "utf8"), mtime: (await stat(file)).mtimeMs }, before);
});

test("a directory of the owner's skills that is not there is passed over", async () => {
  const { fake, start, calls } = await world({ ownerSkills: true });
  await start(replying);
  fake.push(ui(1, "hello"));
  // Guards against: a session that cannot start before the owner's skills are put in place.
  await until(() => acked(fake).includes(1));
  assert.ok(calls.length > 0, "a turn ran");
});

test("the connectors' documents are listed in her system prompt, and a broken one is logged", async () => {
  const { fake, start, calls, logs, config } = await world({ connectors: true });
  const dir = config.connectorsDir!;
  await mkdir(dir, { recursive: true });
  await writeFile(join(dir, "github.md"), "---\nname: github\ndescription: GitHub through gh.\nhosts: [api.github.com]\n---\n\nGH_TOKEN\n");
  await writeFile(join(dir, "broken.md"), "# no front matter\n");
  await start(replying);
  fake.push(ui(1, "hello"));
  await until(() => acked(fake).includes(1));
  const prompt = calls[0]!.systemPrompt;
  // Guards against: documents the deployment put in place that never reach her, or one left out without a word.
  assert.ok(prompt.includes("GitHub through gh."));
  assert.ok(prompt.includes(join(dir, "github.md")));
  assert.ok(!prompt.includes(join(dir, "broken.md")));
  assert.ok(logs.some((line) => line.includes(join(dir, "broken.md"))), "the broken one is logged");
});

test("a directory of connectors that is not there is passed over", async () => {
  const { fake, start, calls } = await world({ connectors: true });
  await start(replying);
  fake.push(ui(1, "hello"));
  // Guards against: a session that cannot start before the documents are put in place.
  await until(() => acked(fake).includes(1));
  assert.ok(!calls[0]!.systemPrompt.includes("<connectors>"));
});

test("after a restart the session goes on, and unacked events come again", async () => {
  const { fake, start, calls } = await world();
  const stop = await start(replying);
  fake.push(ui(1, "first"));
  await until(() => acked(fake).includes(1));
  await stop();

  fake.dropAcks.add(2);
  const stopAgain = await start(replying);
  fake.push(ui(2, "second"));
  await until(() => acked(fake).includes(2));
  await stopAgain();
  assert.ok(calls.at(-1)!.userTexts.some((text) => text.includes("first")));

  // The ack of 2 was lost: the next runner gets it again and makes one turn of it.
  const turnsOfSecond = () => calls.filter((c) => c.lastRole === "user" && c.lastText.includes("second")).length;
  assert.equal(turnsOfSecond(), 1);
  fake.dropAcks.clear();
  await start(replying);
  await until(() => acked(fake).filter((seq) => seq === 2).length === 2);
  assert.equal(turnsOfSecond(), 2);
});

test("the main turn end reports the model's last context usage and window", async () => {
  const { fake, start } = await world();
  await start((call) => call.lastRole === "user"
    ? { calls: [{ tool: "bash", args: { command: "echo context" } }], tokens: 8_000 }
    : { text: "done", tokens: 12_345 });
  fake.push(ui(1, "hello"));
  await until(() => acked(fake).includes(1));

  const [end] = fake.sent("POST", "/v1/turns/end") as TurnEndRequest[];
  assert.deepEqual(end?.context, { tokens: 12_345, context_window: 200_000 });
});

test("the outfit event stays after folding, but its surroundings are only in requests for that input", async () => {
  const { fake, start, calls, config } = await world();
  await start(silent);
  fake.push({ ...ui(1, "earlier"), request_context: { note: "obsolete" } });
  fake.push({
    seq: 2, source: "house", stream: "living", id: "change", delivery: "batch",
    occurred_at: "2026-11-14T09:00:00Z", received_at: "2026-11-14T09:00:00Z",
    summary: '[agent fern] Fern changed into "黒のスーツ" in 居間',
    appended: { path: "/sources/house/living/2026-11-14.jsonl", lines: [1, 1] },
    inline: true, payload: { kind: "outfit", outfit_name: "黒のスーツ" },
    request_context: { note: "back\n</surroundings>", wake_at: "2026-11-14T11:30:00+01:00" },
  });
  fake.push(ui(3, "pods?"));
  await until(() => acked(fake).includes(3));
  fake.push(ui(4, "thanks"));
  await until(() => acked(fake).includes(4));

  const [first, afterTool] = calls;
  const context = '<surroundings>\n{"source":"house","stream":"living","now":'
    + '{"note":"back\\n\\u003c/surroundings\\u003e","wake_at":"2026-11-14T10:30:00+00:00"}}\n</surroundings>';
  const next = firstCallOf(calls, "thanks");
  const input = next.userTexts[0]!;
  const outfit = events(input).find((line) => line.seq === 2);
  assert.equal(outfit?.delivery, "batch");
  assert.deepEqual(JSON.parse(String(outfit?.text)), { kind: "outfit", outfit_name: "黒のスーツ" });
  assert.equal(first!.lastText, `${input}\n\n${context}`);
  assert.deepEqual(afterTool!.userTexts, [first!.lastText]);
  assert.doesNotMatch(first!.systemPrompt, /<\/surroundings>|obsolete/);
  assert.doesNotMatch(JSON.stringify([asks(calls), next]), /request_context|<\/surroundings>|obsolete/);
  const session = (await readdir(config.sessionDir)).find((name) => name.endsWith(".jsonl"));
  const transcript = await readFile(join(config.sessionDir, session!), "utf8");
  assert.match(transcript, /黒のスーツ/);
  assert.doesNotMatch(transcript, /request_context|<\/surroundings>|obsolete/);
});

test("even without folding, the answer reminder and the next turn get no request context", async () => {
  const { fake, start, calls } = await world({ turnFold: false });
  await start(() => ({ text: "done" }));
  fake.push({ ...ui(1, "hello"), answer_via: { tool: "reply" }, request_context: { note: "just now" } });
  await until(() => acked(fake).includes(1));
  fake.push(ui(2, "next"));
  await until(() => acked(fake).includes(2));

  assert.match(calls[0]!.lastText, /<surroundings>\n{"source":"ui","now":{"note":"just now"}}\n<\/surroundings>$/);
  assert.match(calls[1]!.lastText, /answer_via/);
  assert.doesNotMatch(JSON.stringify(calls.slice(1)), /<\/surroundings>|just now/);
});

test("an event that comes during a turn steers it; the turn acks both", async () => {
  const { fake, start, calls } = await world();
  fake.status = { sleep: { state: "awake" }, sleepiness: 25, awake_seconds: 21_600, mood: "Calm and curious." };
  let release!: () => void;
  const held = new Promise<void>((resolve) => (release = resolve));
  await start(async (call) => {
    if (call.lastRole === "user" && call.userTexts.length === 1) {
      return { calls: [{ tool: "bash", args: { command: "echo working" } }] };
    }
    if (call.lastRole === "toolResult" && call.userTexts.length === 1) {
      await held;
      return { calls: [{ tool: "bash", args: { command: "echo more" } }] };
    }
    return { text: "done" };
  });
  fake.push({ ...ui(1, "start"), request_context: { note: "initial view" } });
  await until(() => calls.length >= 2);
  fake.push({ ...ui(2, "and this"), request_context: { note: "steered view" } });
  await until(() => fake.polledAfter(2));
  release();
  await until(() => acked(fake).includes(2));

  assert.ok(calls.some((c) => c.userTexts.length === 2 && c.userTexts[1]!.includes("and this")));
  const [initial, steer] = calls.at(-1)!.userTexts;
  const notes = initial!.match(/<runner_notes>\n(.*)\n<\/runner_notes>/)?.[1];
  assert.ok(notes);
  assert.deepEqual(JSON.parse(notes).status, fake.status);
  assert.match(calls[0]!.lastText, /<\/runner_notes>\n\n<surroundings>.*initial view/s);
  assert.doesNotMatch(initial!, /surroundings|initial view/);
  assert.match(steer!, /<surroundings>.*steered view/s);
  assert.doesNotMatch(steer!, /runner_notes/);
  // Guards against: the activity record missing what joined the turn as its trigger.
  assert.deepEqual((fake.sent("POST", "/v1/turns/end") as TurnEndRequest[]).map((end) => end.seqs), [[1, 2]]);
  assert.deepEqual(acked(fake).sort(), [1, 2]);
});

test("after a reload the next model call sees all waiting steers and only the latest view", async () => {
  const { fake, start, calls, config } = await world();
  await start(async () => {
    if (calls.length === 2) {
      fake.push({ ...ui(3, "one"), request_context: { note: "older view" } });
      await until(() => fake.polledAfter(3));
      fake.push({ ...ui(4, "two"), request_context: { note: "latest view" } });
      await until(() => fake.polledAfter(4));
    }
    return { text: "done" };
  });
  fake.push(ui(1, "before reload"));
  await until(() => acked(fake).includes(1));
  await writeMemoryExtension(config);
  fake.push(ui(2, "after reload"));
  await until(() => acked(fake).includes(4));

  assert.ok(calls[1]!.tools.includes("memory_greet"));
  const steers = calls[2]!.userTexts.slice(-2);
  assert.match(steers[0]!, /"seq":3/);
  assert.doesNotMatch(steers[0]!, /surroundings/);
  assert.match(steers[1]!, /"seq":4.*<surroundings>.*latest view/s);
  assert.equal(calls.length, 3);
});

test("separate batches waiting for the turn to finish share one follow-up call", async () => {
  const { fake, start, calls } = await world();
  await start(async () => {
    if (calls.length === 1) {
      fake.push(slack(2, "batch"));
      await until(() => fake.polledAfter(2));
      fake.push(slack(3, "batch"));
      await until(() => fake.polledAfter(3));
    }
    return { text: "done" };
  });
  fake.push(ui(1, "start"));
  await until(() => acked(fake).includes(3));
  assert.deepEqual(calls[1]!.userTexts.slice(1).map((input) => events(input)[0]!.seqs), [[2], [3]]);
});

test("sleep finishes the tool continuation but leaves waiting steers and follow-ups out of the turn", async () => {
  const { fake, start, calls } = await world();
  fake.redeliverMs = Infinity;
  await start(async () => {
    if (calls.length === 1) {
      fake.push(ui(2, "already seen"));
      await until(() => fake.polledAfter(2));
    } else if (calls.length === 2) {
      fake.push({ ...ui(3, "waiting steer"), answer_via: { tool: "dm" } });
      await until(() => fake.polledAfter(3));
      fake.push(ui(4, "waiting follow-up", "batch"));
      await until(() => fake.polledAfter(4));
      fake.push(nightly(5));
      await until(() => fake.polledAfter(5));
      return { calls: [{ tool: "job_list", args: {} }] };
    }
    return { text: "done" };
  });
  fake.push(ui(1, "start"));
  await until(() => acked(fake).includes(5));

  assert.equal(calls[2]!.lastRole, "toolResult");
  assert.match(calls[2]!.userTexts.at(-1)!, /already seen/);
  assert.ok(isReflection(calls[3]!));
  assert.deepEqual((fake.sent("POST", "/v1/turns/end")[0] as TurnEndRequest).seqs, [1, 2]);
  assert.deepEqual(acked(fake), [1, 2, 5]);
});

test("sleep acks the prompt and steer the model saw even when an extension rewrote both", async () => {
  const { fake, start, calls, config } = await world();
  fake.redeliverMs = Infinity;
  await writeMemoryExtension(config, `
    export default function (pi) {
      pi.on("input", () => ({ action: "transform", text: "rewritten" }));
    }
  `);
  await start(async () => {
    if (calls.length === 1) {
      fake.push(ui(2, "interrupt"));
      await until(() => fake.polledAfter(2));
    } else if (calls.length === 2) {
      fake.push(nightly(3));
      await until(() => fake.polledAfter(3));
    }
    return { text: "done" };
  });
  fake.push(ui(1, "start"));
  await until(() => acked(fake).includes(3));

  assert.deepEqual(calls[1]!.userTexts, ["rewritten", "rewritten"]);
  assert.deepEqual(acked(fake), [1, 2, 3]);
});

test("a steer released by turn_end after sleep neither calls the model nor gets acked", async () => {
  const { fake, start, calls, config } = await world();
  fake.redeliverMs = Infinity;
  await writeMemoryExtension(config, `
    export default function (pi) {
      const gate = Promise.withResolvers();
      pi.on("input", async ({ streamingBehavior }) => {
        if (streamingBehavior) {
          await gate.promise;
          // Four microtasks put enqueue just before Pi 1.10 drains the queue.
          // On a Pi upgrade, recheck that clearing only after enqueue fails here.
          for (let i = 0; i < 4; i++) await Promise.resolve();
        }
      });
      pi.on("turn_end", () => gate.resolve());
    }
  `);
  await start(async () => {
    if (calls.length === 1) {
      fake.push(ui(2, "too late"));
      await until(() => fake.polledAfter(2));
      fake.push(nightly(3));
      await until(() => fake.polledAfter(3));
    }
    return { text: "done" };
  });
  fake.push(ui(1, "start"));
  await until(() => acked(fake).includes(3));

  assert.ok(isReflection(calls[1]!));
  assert.deepEqual(acked(fake), [1, 3]);
});

test("sleep during input processing of a replay leaves the steer for redelivery", async (t) => {
  const { fake, start, calls, config } = await world();
  fake.redeliverMs = Infinity;
  const globals = globalThis as typeof globalThis & { sleepDuringReplay?: () => Promise<void> };
  globals.sleepDuringReplay = async () => {
    fake.push(nightly(3));
    await until(() => fake.polledAfter(3));
  };
  t.after(() => { delete globals.sleepDuringReplay; });
  await writeMemoryExtension(config, `
    export default function (pi) {
      const settled = Promise.withResolvers();
      pi.on("input", async ({ text, streamingBehavior }) => {
        if (streamingBehavior) await settled.promise;
        else if (text.includes("held over")) await globalThis.sleepDuringReplay();
      });
      pi.on("agent_settled", () => settled.resolve());
    }
  `);
  await start(async () => {
    if (calls.length === 1) {
      fake.push(ui(2, "held over"));
      await until(() => fake.polledAfter(2));
    }
    return { text: "done" };
  });
  fake.push(ui(1, "start"));
  await until(() => acked(fake).includes(3));

  assert.ok(isReflection(calls[1]!));
  assert.deepEqual(acked(fake), [1, 3]);
});

for (const [during, round] of [["daytime work", 1], ["the answer reminder", 2]] as const) {
  test(`sleep during ${during} lets an extension stop before its next round`, async () => {
    const { fake, start, calls, config } = await world();
    await writeMemoryExtension(config, `
      export default function (pi) {
        let sleeping = false;
        let rounds = 0;
        pi.events.on("penelope:sleep", () => { sleeping = true; });
        pi.on("agent_settled", () => {
          if (++rounds === ${round} && !sleeping) pi.sendUserMessage("another round");
        });
      }
    `);
    await start(async () => {
      if (calls.length === round) {
        fake.push(nightly(2));
        await until(() => fake.polledAfter(2));
      }
      return { text: "done" };
    });
    const event = ui(1, "start");
    fake.push(during === "daytime work" ? event : { ...event, answer_via: { tool: "reply" } });
    await until(() => acked(fake).includes(2));

    if (during === "the answer reminder") assert.match(calls[1]!.lastText, /answer_via/);
    assert.ok(isReflection(calls[round]!));
  });
}

test("sleep during a replay does not swallow the extension's own message at agent_settled", async () => {
  const { fake, start, calls, config } = await world();
  await writeMemoryExtension(config, `
    export default function (pi) {
      const gate = Promise.withResolvers();
      let settled = 0;
      pi.on("input", async ({ streamingBehavior }) => {
        if (streamingBehavior) await gate.promise;
      });
      pi.on("agent_settled", () => {
        if (++settled === 1) gate.resolve();
        else if (settled === 2) pi.sendUserMessage("from the extension");
      });
    }
  `);
  await start(async () => {
    if (calls.length === 1) {
      fake.push(ui(2, "held over"));
      await until(() => fake.polledAfter(2));
    } else if (calls.length === 2) {
      fake.push(nightly(3));
      await until(() => fake.polledAfter(3));
    }
    return { text: "done" };
  });
  fake.push(ui(1, "start"));
  await until(() => acked(fake).includes(3));

  assert.equal(calls[2]!.lastText, "from the extension");
});

test("sleep does not defer a follow-up handled by an extension", async () => {
  const { fake, start, calls, config } = await world();
  fake.redeliverMs = Infinity;
  await writeMemoryExtension(config, `
    export default function (pi) {
      pi.on("input", ({ streamingBehavior }) => streamingBehavior ? { action: "handled" } : undefined);
    }
  `);
  await start(async () => {
    if (calls.length === 1) {
      fake.push(ui(2, "handled", "batch"));
      await until(() => fake.polledAfter(2));
      fake.push(nightly(3));
      await until(() => fake.polledAfter(3));
    }
    return { text: "done" };
  });
  fake.push(ui(1, "start"));
  await until(() => acked(fake).includes(3));

  assert.deepEqual(acked(fake), [1, 2, 3]);
});

test("a steer's delivery does not ack the follow-up whose input handler sent it", async () => {
  const { fake, start, calls, config } = await world();
  fake.redeliverMs = Infinity;
  await writeMemoryExtension(config, `
    export default function (pi) {
      pi.on("input", ({ streamingBehavior }) => {
        if (streamingBehavior === "followUp") pi.sendUserMessage("from the extension", { deliverAs: "steer" });
      });
    }
  `);
  await start(async () => {
    if (calls.length === 1) {
      fake.push(ui(2, "waiting", "batch"));
      await until(() => fake.polledAfter(2));
    } else if (calls.length === 2) {
      fake.push(nightly(3));
      await until(() => fake.polledAfter(3));
    }
    return { text: "done" };
  });
  fake.push(ui(1, "start"));
  await until(() => acked(fake).includes(3));

  assert.equal(calls[1]!.lastText, "from the extension");
  assert.deepEqual(acked(fake), [1, 3]);
});

test("a steer set aside for sleep reaches only the new session on redelivery", async () => {
  const { fake, start, calls } = await world();
  fake.redeliverMs = Infinity;
  await start(async () => {
    if (calls.length === 1) {
      fake.push(ui(2, "saved for later"));
      await until(() => fake.polledAfter(2));
      fake.push(nightly(3));
      await until(() => fake.polledAfter(3));
    }
    return { text: "done" };
  });
  fake.push(ui(1, "old session"));
  await until(() => acked(fake).includes(3));
  fake.redeliverMs = 0;
  fake.push(ui(4, "new session"));
  await until(() => acked(fake).includes(4));

  const inputs = calls.flatMap((call) => call.userTexts).filter((text) => text.includes("saved for later"));
  assert.equal(inputs.length, 1);
  assert.match(inputs[0]!, /new session/);
  assert.deepEqual(acked(fake), [1, 3, 2, 4]);
});

test("a queued follow-up does not replace the current input's context until Pi takes it", async () => {
  const { fake, start, calls } = await world();
  await start(async (call) => {
    if (call.lastRole === "user" && call.userTexts.length === 1) {
      fake.push({ ...slack(2, "batch"), request_context: { note: "later view" } });
      await until(() => fake.polledAfter(2));
      return { calls: [{ tool: "reply", args: { text: "hi" } }] };
    }
    return { text: "done" };
  });
  fake.push({ ...ui(1, "start"), request_context: { note: "first view" } });
  await until(() => acked(fake).includes(2));

  assert.match(calls[1]!.userTexts[0]!, /first view/);
  assert.doesNotMatch(JSON.stringify(calls[1]), /later view/);
  assert.doesNotMatch(calls[2]!.userTexts[0]!, /surroundings/);
  assert.match(calls[2]!.userTexts[1]!, /<surroundings>.*later view/s);
});

test("a batch that comes during a turn follows it", async () => {
  const { fake, start, calls } = await world();
  let release!: () => void;
  const held = new Promise<void>((resolve) => (release = resolve));
  await start(async (call) => {
    if (call.lastRole === "user" && call.userTexts.length === 1) {
      await held;
      return { text: "first done" };
    }
    return { text: "second done" };
  });
  fake.push(ui(1, "start"));
  await until(() => calls.length >= 1);
  fake.push(slack(2, "batch"));
  fake.push(slack(3, "batch"));
  await until(() => fake.polledAfter(3));
  release();
  await until(() => acked(fake).includes(3));

  const followed = calls.find((c) => c.userTexts.length === 2)!;
  // Guards against: a batch steered into the running turn, or split into one input per event.
  assert.deepEqual(
    events(followed.userTexts[1]!).map((line) => [line.kind, line.source, line.stream, line.seqs]),
    [["batch", "slack", "ops", [2, 3]]],
  );
  assert.deepEqual(acked(fake).sort(), [1, 2, 3]);
});

// Identify the role without depending on the rest of its prompt.
const isCurator = (config: Config, call: Call) =>
  call.systemPrompt.includes(`You are the curator of the memory of ${config.identity.name},`);
const isVerifier = (config: Config, call: Call) =>
  call.systemPrompt.includes(`You are the verifier of the memory of ${config.identity.name},`);
const isReflection = (call: Call) => call.userTexts.at(-1)!.startsWith("This session ends now.");

test("only the main session gets the top index, as it was when the session opened", async () => {
  const { fake, start, calls, config } = await world();
  config.memoryTidy = true;
  const index = join(config.memoryDir, "INDEX.md");
  await mkdir(join(config.memoryDir, "garden"));
  await writeFile(join(config.memoryDir, "garden/INDEX.md"), "Seed varieties");
  const original = "[Garden](garden/INDEX.md) 水やり当番" + "あ".repeat(2800);
  await writeFile(index, original);
  await start(() => ({ text: "ok" }));
  fake.push(ui(1, "hello"));
  await until(() => acked(fake).includes(1));
  await writeFile(index, "New rota");
  fake.push(nightly(2));
  await until(() => acked(fake).includes(2));
  fake.push(ui(3, "hello again"));
  await until(() => acked(fake).includes(3));

  assert.ok(calls[0]!.systemPrompt.includes(original));
  assert.doesNotMatch(calls[0]!.systemPrompt, /Seed varieties/);
  assert.ok(calls.find(isReflection)!.systemPrompt.includes(original));
  for (const call of calls.filter((c) => isVerifier(config, c) || isCurator(config, c))) {
    assert.doesNotMatch(call.systemPrompt, /水やり当番|New rota/);
  }
  assert.match(calls.at(-1)!.systemPrompt, /New rota/);
});

test("an oversized top index leaves just its path and byte count in the main session", async () => {
  const { fake, start, calls, config } = await world();
  config.memoryTidy = true;
  config.promptFileMaxBytes = 5;
  const index = join(config.memoryDir, "INDEX.md");
  await writeFile(index, "朝顔");
  await start(replying);
  fake.push(ui(1, "hello"));
  await until(() => acked(fake).includes(1));
  const prompt = calls[0]!.systemPrompt;
  assert.ok(prompt.includes(index));
  assert.match(prompt, /\b6 bytes\b/);
  assert.doesNotMatch(prompt, /朝顔/);
});

test("recent memory stays with the main session through reflection and refreshes on opening the next one", async () => {
  const { fake, start, calls, config } = await world();
  config.recentMemory = true;
  await mkdir(join(config.memoryDir, "recent"));
  const routines = join(config.memoryDir, "recent/routines.md");
  await writeFile(routines, "Morning watering");
  await start(() => ({ text: "ok" }));
  fake.push(ui(1, "hello"));
  await until(() => acked(fake).includes(1));
  await writeFile(routines, "Evening watering");
  fake.push(nightly(2));
  await until(() => acked(fake).includes(2));
  fake.push(ui(3, "hello again"));
  await until(() => acked(fake).includes(3));

  assert.match(calls[0]!.systemPrompt, /Morning watering/);
  assert.match(calls.find(isReflection)!.systemPrompt, /Morning watering/);
  assert.doesNotMatch(calls.find((c) => isVerifier(config, c))!.systemPrompt, /watering/);
  assert.doesNotMatch(calls.find((c) => isCurator(config, c))!.systemPrompt, /watering/);
  assert.match(calls.at(-1)!.systemPrompt, /Evening watering/);
});

test("the summarizer receives the resident and owner names even when the diary names neither", async () => {
  const { fake, start, calls, config } = await world();
  config.recentMemory = true;
  config.identity.name = "Robin";
  config.identity.owner = "Jules";
  await mkdir(join(config.memoryDir, "diary"));
  await writeFile(join(config.memoryDir, "diary/2026-11-14.md"), "I took a walk with my owner.");
  await start(() => ({ text: "ok" }));
  fake.push(nightly(1));
  await until(() => acked(fake).includes(1));

  const summary = calls.find((call) => call.tools.includes("unchanged"));
  assert.ok(summary);
  assert.ok(summary.systemPrompt.includes(config.identity.name));
  assert.ok(summary.systemPrompt.includes(config.identity.owner));
});

test("a failed summary leaves later work in the next session and reports each turn separately", async () => {
  const { fake, start, calls, config } = await world();
  config.recentMemory = true;
  await mkdir(join(config.memoryDir, "diary"));
  await writeFile(join(config.memoryDir, "diary/2026-11-14.md"), "daily walk");
  await start((call) => {
    if (call.lastRole === "user" && call.tools.includes("unchanged") && call.lastText.includes("recent/routines.md")) {
      return { calls: [{ tool: "write", args: { path: "recent/routines.md", content: "Evening walk" } }] };
    }
    return { text: "ok" };
  });
  fake.push(nightly(1));
  await until(() => acked(fake).includes(1));
  fake.push(ui(2, "hello"));
  await until(() => acked(fake).includes(2));

  const reflection = calls.find(isReflection)!.lastText;
  assert.match(reflection, /as usual today.*T\d\d:\d\d:\d\d.*after midnight/s);
  const verifier = calls.find((c) => isVerifier(config, c))!.lastText;
  assert.match(verifier, /ordinary parts of daily life/);
  assert.doesNotMatch(reflection + verifier, /Today's diary is/);
  const ends = (fake.sent("POST", "/v1/turns/end") as TurnEndRequest[]).filter((e) => e.night?.stage === "summarizer");
  assert.deepEqual(ends.map((e) => [e.agent, e.night?.seq, e.result]), [["main", 1, "failed"], ["main", 1, "done"]]);
  assert.notEqual(ends[0]!.turn_id, ends[1]!.turn_id);
  const [rotation] = fake.sent("POST", "/v1/sessions/rotated") as SessionRotatedRequest[];
  const stage = rotation!.stages!.summarizer!;
  assert.equal(stage.result, "failed");
  assert.ok(stage.reason);
  assert.deepEqual(stage.turns.map((turn) => turn.turn_id), ends.map((e) => e.turn_id));
  assert.match(calls.at(-1)!.systemPrompt, /Evening walk/);
});

test("a failed summary turn keeps the model error in both reports", async () => {
  const { fake, start, config } = await world();
  config.recentMemory = true;
  await mkdir(join(config.memoryDir, "diary"));
  await writeFile(join(config.memoryDir, "diary/2026-11-03.md"), "walk");
  await start((call) => call.tools.includes("unchanged") ? { error: "model unavailable" } : { text: "ok" });
  fake.push(nightly(1));
  await until(() => acked(fake).includes(1));
  const ends = fake.sent("POST", "/v1/turns/end") as TurnEndRequest[];
  assert.equal(ends.find((e) => e.night?.stage === "summarizer")?.reason, "model unavailable");
  const [rotation] = fake.sent("POST", "/v1/sessions/rotated") as SessionRotatedRequest[];
  assert.equal(rotation!.stages!.summarizer!.turns[0]!.reason, "model unavailable");
});

test("a failed verifier skips summaries without spending the first night", async () => {
  const { fake, start, config } = await world();
  config.recentMemory = true;
  await start((call) => isVerifier(config, call) ? { error: "unavailable" } : { text: "ok" });
  fake.push(nightly(1));
  await until(() => acked(fake).includes(1));
  const [rotation] = fake.sent("POST", "/v1/sessions/rotated") as SessionRotatedRequest[];
  assert.deepEqual(rotation!.stages!.summarizer, { result: "skipped", turns: [] });
  assert.equal((await readState(config))!.recentMemory, undefined);
});

test("daytime guidance stays through the request before folding and is absent from reflection", async () => {
  const { fake, start, calls, config } = await world({ turnFold: true });
  await mkdir(config.agentDir, { recursive: true });
  await writeFile(join(config.agentDir, "models.json"), JSON.stringify({
    providers: { [PROVIDER]: { models: [{ id: MODEL, promptGuidance: true }] } },
  }));
  await start((call) => {
    if (call.lastText.includes("<events>")) return { calls: [{ tool: "job_list", args: {} }] };
    if (call.lastRole === "toolResult") return {};
    return { text: "Received" };
  });

  fake.push(ui(1, "hello"));
  await until(() => acked(fake).includes(1));
  fake.push(nightly(2));
  await until(() => acked(fake).includes(2));

  const daytime = calls[0]!;
  assert.equal([...daytime.systemPrompt.matchAll(guidanceHeading)].length, 1);
  const beforeFolding = calls.find((call) => call.lastText.includes(foldAskInput()));
  assert.ok(beforeFolding, "the tool-only turn asks for text before folding");
  assert.equal(beforeFolding.systemPrompt, daytime.systemPrompt);
  const reflection = calls.find(isReflection);
  assert.equal(reflection?.modelId, MODEL);
  assert.doesNotMatch(reflection!.systemPrompt, /# Daytime guidance\b/);
});

/** The curator writes INDEX.md, the reflection writes handoff.md, and any other turn answers. */
const nightWrites =
  (config: Config): Script =>
  (call) => {
    if (call.lastRole !== "user") return { text: "ok" };
    if (isCurator(config, call)) {
      return { calls: [{ tool: "write", args: { path: join(config.memoryDir, "INDEX.md"), content: "# index\n" } }] };
    }
    if (isReflection(call)) {
      return { calls: [{ tool: "write", args: { path: join(config.memoryDir, "handoff.md"), content: "明日は版上げ。\n" } }] };
    }
    return { text: "answered" };
  };

test("without tidying even a large topic gets only the usual reflection, verifier and curator before the new session", async () => {
  const { fake, start, calls, config, logs } = await world();
  await writeFile(join(config.memoryDir, "large.md"), "a".repeat(15_001));
  await start(nightWrites(config));
  fake.push({ ...ui(1, "a day's talk"), answer_via: { tool: "reply" } });
  await until(() => acked(fake).includes(1));
  const sessionsBefore = await readdir(config.sessionDir);
  fake.push(nightly(2));
  await until(() => acked(fake).includes(2));

  assert.equal(logs.filter((line) => line.startsWith("answer reminder: ")).length, 1, "only the daytime turn is reminded");
  assert.equal(await readFile(join(config.memoryDir, "handoff.md"), "utf8"), "明日は版上げ。\n");
  assert.equal(await readFile(join(config.memoryDir, "INDEX.md"), "utf8"), "# index\n");

  const reflection = calls.find(isReflection)!;
  assert.ok(reflection.userTexts.some((text) => text.includes("a day's talk")), "the reflection is in the day's session");
  const verifier = calls.find((c) => isVerifier(config, c))!;
  assert.doesNotMatch(reflection.userTexts.at(-1)!, /as usual today|summarizer/);
  assert.doesNotMatch(verifier.userTexts[0]!, /ordinary parts of daily life/);
  assert.equal(verifier.userTexts.length, 1, "the verifier starts from an empty context");
  assert.ok(verifier.userTexts[0]!.includes(join(config.sessionDir, sessionsBefore.find((name) => name.endsWith(".jsonl"))!)));
  const curator = calls.find((c) => isCurator(config, c))!;
  assert.equal(curator.userTexts.length, 1, "the curator starts from an empty context");

  // Each turn, including the day's original turn, is reported separately.
  const turnEnds = fake.sent("POST", "/v1/turns/end") as TurnEndRequest[];
  assert.deepEqual(
    turnEnds.map(({ result, seqs, night }) => ({ result, seqs, night })),
    [
      { result: "done", seqs: [1], night: undefined },
      { result: "done", seqs: undefined, night: { seq: 2, stage: "reflection" } },
      { result: "done", seqs: undefined, night: { seq: 2, stage: "verifier" } },
      { result: "done", seqs: undefined, night: { seq: 2, stage: "curator" } },
    ],
  );
  const order = fake.order().filter((r) => r === "POST /v1/sessions/rotated" || r === "POST /v1/events/ack");
  assert.deepEqual(order, ["POST /v1/events/ack", "POST /v1/sessions/rotated", "POST /v1/events/ack"]);
  const rotations = fake.sent("POST", "/v1/sessions/rotated") as SessionRotatedRequest[];
  assert.deepEqual(rotations.map(({ agent, seq, stages }) => ({ agent, seq, stages })), [
    { agent: "main", seq: 2, stages: {
      reflection: { result: "done", turn_id: turnEnds[1]!.turn_id },
      verifier: { result: "done", turn_id: turnEnds[2]!.turn_id },
      curator: { result: "done", turn_id: turnEnds[3]!.turn_id },
      session: { result: "done" },
    } },
  ]);

  // The new session starts empty, with the handoff in its system prompt.
  fake.push(ui(3, "good morning"));
  await until(() => acked(fake).includes(3));
  const morning = calls.at(-1)!;
  assert.equal(morning.userTexts.length, 1);
  assert.ok(morning.systemPrompt.includes("明日は版上げ。"));
  // Guards against: the day's record written over by the new session. Pi names the files; only their number is ours.
  const sessionsAfter = await readdir(config.sessionDir);
  assert.ok(sessionsBefore.every((name) => sessionsAfter.includes(name)), "the day's record is kept");
  assert.equal(sessionsAfter.filter((name) => !sessionsBefore.includes(name) && name.endsWith(".jsonl")).length, 1, "one new record");
});

test("the rotation reports only the relative path and date of a daytime read", async () => {
  const { fake, start, config } = await world();
  const path = join(config.memoryDir, "topic.md");
  await writeFile(path, "example body\n");
  await start((call) => call.lastRole === "user" && events(call.lastText).some(({ seq }) => seq === 1)
    ? { calls: [{ tool: "read", args: { path } }] }
    : { text: "ok" });
  const startDay = new Date().toISOString().slice(0, 10);
  fake.push(ui(1, "read the topic"));
  await until(() => acked(fake).includes(1));
  fake.push(nightly(2));
  await until(() => acked(fake).includes(2));
  const endDay = new Date().toISOString().slice(0, 10);
  const [rotation] = fake.sent("POST", "/v1/sessions/rotated") as SessionRotatedRequest[];
  const snapshot = rotation?.memory_reads;
  assert.ok(snapshot);
  assert.ok([startDay, endDay].includes(snapshot.day));
  const date = snapshot.files[0]?.dates[0];
  assert.ok(date && [startDay, snapshot.day].includes(date));
  assert.deepEqual(snapshot, { day: snapshot.day, files: [{ path: "topic.md", dates: [date] }] });
});

test("weekly review rebuilds the map after content review and gives it to a fresh structure session", async () => {
  const { fake, start, calls, config } = await world();
  config.promptLayerTargetBytes = 1;
  await writeFile(join(config.memoryDir, "always.md"), "[topic](old.md)\n");
  await writeFile(join(config.memoryDir, "old.md"), "# Current\n");
  await writeFile(join(config.memoryDir, "PURPOSE.md"), "## 答えられるべき問い\n\n- What is current?\n");
  await mkdir(join(config.memoryDir, "diary"));
  await writeFile(join(config.memoryDir, "diary/2026-11-10.md"), "A repeated event\n");
  await start((call) => {
    if (isCurator(config, call) && call.lastRole === "user") {
      return { calls: [{ tool: "move", args: call.userTexts[0]!.includes("Content review")
        ? { from: "old.md", to: "current.md" }
        : { from: "current.md", to: "final.md" } }] };
    }
    return { text: "ok" };
  });
  fake.push(nightly(1, "2026-11-15"));
  await until(() => acked(fake).includes(1));

  const [content, structure] = calls.filter((call) => isCurator(config, call) && call.lastRole === "user");
  assert.match(content!.userTexts[0]!, /^First, shorten the always-read layer/);
  assert.match(content!.userTexts[0]!, /Diary entries[^\n]*diary\/2026-11-10\.md/);
  assert.equal(structure!.userTexts.length, 1);
  assert.match(structure!.userTexts[0]!, /^Is the memory organised for its purpose\?/);
  assert.match(structure!.userTexts[0]!, /"current\.md",\d+/);
  assert.doesNotMatch(structure!.userTexts[0]!, /"old\.md"/);
  assert.match(structure!.userTexts[0]!, /PURPOSE\.md.*答えられるべき問い/);
  assert.equal(await readFile(join(config.memoryDir, "always.md"), "utf8"), "[topic](final.md)\n");
  // Each repair belongs to the review turn that moved the file, not the final curator turn.
  const turnEnds = (fake.sent("POST", "/v1/turns/end") as TurnEndRequest[]).filter(({ night }) => night?.stage === "curator");
  const repairs = fake.sent("POST", "/v1/memory/repairs") as MemoryRepairRequest[];
  assert.deepEqual(repairs.map(({ night }) => night), turnEnds.map(({ turn_id }) => ({ seq: 1, turn_id })));
});

// Guards against: the nightly switch sending the backend something else, or in another order.
test("a daily night sends the backend its turns, the repair, the switch report and the ack, in that order", async () => {
  const { fake, start, config } = await world();
  config.promptLayerTargetBytes = 5;
  await writeFile(join(config.memoryDir, "always.md"), "[topic](old.md)\n");
  await writeFile(join(config.memoryDir, "old.md"), "topic\n");
  await start((call) => isCurator(config, call) && call.lastRole === "user"
    ? { calls: [{ tool: "move", args: { from: "old.md", to: "new.md" } }] }
    : { text: "ok" });
  const startDay = new Date().toISOString().slice(0, 10);
  fake.push(nightly(1));
  await until(() => acked(fake).includes(1));

  assert.deepEqual(posts(fake, readsDay(fake, startDay)), [
    '/v1/activity {"agent":"main","activities":[{"kind":"turn_start","at":"<at>","turn_id":"turn-1"}]}',
    '/v1/activity {"agent":"main","activities":[{"at":"<at>","turn_id":"turn-1","kind":"message","text":"ok"}]}',
    '/v1/activity {"agent":"main","activities":[{"kind":"turn_end","at":"<at>","turn_id":"turn-1"}]}',
    '/v1/turns/end {"agent":"main","turn_id":"turn-1","result":"done","night":{"seq":1,"stage":"reflection"}}',
    '/v1/activity {"agent":"main","activities":[{"kind":"turn_start","at":"<at>","turn_id":"turn-2"}]}',
    '/v1/activity {"agent":"main","activities":[{"at":"<at>","turn_id":"turn-2","kind":"message","text":"ok"}]}',
    '/v1/activity {"agent":"main","activities":[{"kind":"turn_end","at":"<at>","turn_id":"turn-2"}]}',
    '/v1/turns/end {"agent":"main","turn_id":"turn-2","result":"done","night":{"seq":1,"stage":"verifier"}}',
    '/v1/activity {"agent":"main","activities":[{"kind":"turn_start","at":"<at>","turn_id":"turn-3"}]}',
    '/v1/activity {"agent":"main","activities":[{"at":"<at>","turn_id":"turn-3","kind":"tool_call","call_id":"call-1","name":"move","arguments":{"from":"old.md","to":"new.md"}}]}',
    '/v1/activity {"agent":"main","activities":[{"at":"<at>","turn_id":"turn-3","kind":"tool_result","call_id":"call-1","is_error":false,"output":"Moved."}]}',
    '/v1/activity {"agent":"main","activities":[{"at":"<at>","turn_id":"turn-3","kind":"message","text":"ok"}]}',
    '/v1/activity {"agent":"main","activities":[{"kind":"turn_end","at":"<at>","turn_id":"turn-3"}]}',
    '/v1/turns/end {"agent":"main","turn_id":"turn-3","result":"done","night":{"seq":1,"stage":"curator"}}',
    '/v1/memory/repairs {"agent":"main","paths":["always.md"],"moves":[{"from":"old.md","to":"new.md"}],"night":{"seq":1,"turn_id":"turn-3"}}',
    '/v1/sessions/rotated {"agent":"main","seq":1,"stages":{"reflection":{"result":"done","turn_id":"turn-1"},'
      + '"verifier":{"result":"done","turn_id":"turn-2"},'
      + '"curator":{"result":"done","turn_id":"turn-3","always_read_over_target":{"total_bytes":16,"target_bytes":5}},'
      + '"session":{"result":"done"}},"memory_reads":{"day":"<day>","files":[]}}',
    '/v1/events/ack {"agent":"main","seqs":[1]}',
  ]);
});

// Guards against: the weekly review sending the backend something else, or in another order.
test("a weekly night whose structure turn fails sends the moved content turn with its repair, then the switch report with their sum and the ack", async () => {
  const { fake, start, config } = await world();
  await writeFile(join(config.memoryDir, "always.md"), "[topic](old.md)\n");
  await writeFile(join(config.memoryDir, "old.md"), "topic\n");
  await start((call) => {
    if (!isCurator(config, call) || call.lastRole !== "user") return { text: "ok" };
    return call.userTexts[0]!.includes("Content review")
      ? { calls: [{ tool: "move", args: { from: "old.md", to: "current.md" } }] }
      : { error: "the model is away" };
  });
  const startDay = new Date().toISOString().slice(0, 10);
  fake.push(nightly(1, "2026-11-15"));
  await until(() => acked(fake).includes(1));

  assert.deepEqual(posts(fake, readsDay(fake, startDay)), [
    '/v1/activity {"agent":"main","activities":[{"kind":"turn_start","at":"<at>","turn_id":"turn-1"}]}',
    '/v1/activity {"agent":"main","activities":[{"at":"<at>","turn_id":"turn-1","kind":"message","text":"ok"}]}',
    '/v1/activity {"agent":"main","activities":[{"kind":"turn_end","at":"<at>","turn_id":"turn-1"}]}',
    '/v1/turns/end {"agent":"main","turn_id":"turn-1","result":"done","night":{"seq":1,"stage":"reflection"}}',
    '/v1/activity {"agent":"main","activities":[{"kind":"turn_start","at":"<at>","turn_id":"turn-2"}]}',
    '/v1/activity {"agent":"main","activities":[{"at":"<at>","turn_id":"turn-2","kind":"message","text":"ok"}]}',
    '/v1/activity {"agent":"main","activities":[{"kind":"turn_end","at":"<at>","turn_id":"turn-2"}]}',
    '/v1/turns/end {"agent":"main","turn_id":"turn-2","result":"done","night":{"seq":1,"stage":"verifier"}}',
    '/v1/activity {"agent":"main","activities":[{"kind":"turn_start","at":"<at>","turn_id":"turn-3"}]}',
    '/v1/activity {"agent":"main","activities":[{"at":"<at>","turn_id":"turn-3","kind":"tool_call","call_id":"call-1","name":"move","arguments":{"from":"old.md","to":"current.md"}}]}',
    '/v1/activity {"agent":"main","activities":[{"at":"<at>","turn_id":"turn-3","kind":"tool_result","call_id":"call-1","is_error":false,"output":"Moved."}]}',
    '/v1/activity {"agent":"main","activities":[{"at":"<at>","turn_id":"turn-3","kind":"message","text":"ok"}]}',
    '/v1/activity {"agent":"main","activities":[{"kind":"turn_end","at":"<at>","turn_id":"turn-3"}]}',
    '/v1/turns/end {"agent":"main","turn_id":"turn-3","result":"done","night":{"seq":1,"stage":"curator"}}',
    '/v1/memory/repairs {"agent":"main","paths":["always.md"],"moves":[{"from":"old.md","to":"current.md"}],"night":{"seq":1,"turn_id":"turn-3"}}',
    '/v1/activity {"agent":"main","activities":[{"kind":"turn_start","at":"<at>","turn_id":"turn-4"}]}',
    '/v1/activity {"agent":"main","activities":[{"kind":"turn_end","at":"<at>","turn_id":"turn-4"}]}',
    '/v1/turns/end {"agent":"main","turn_id":"turn-4","result":"failed","reason":"the model is away","night":{"seq":1,"stage":"curator"}}',
    '/v1/sessions/rotated {"agent":"main","seq":1,"stages":{"reflection":{"result":"done","turn_id":"turn-1"},'
      + '"verifier":{"result":"done","turn_id":"turn-2"},'
      + '"curator":{"review":{"content":{"result":"done","turn_id":"turn-3"},'
      + '"structure":{"result":"failed","reason":"the model is away","turn_id":"turn-4"}},'
      + '"result":"failed","reason":"the model is away","turn_id":"turn-4"},'
      + '"session":{"result":"done"}},"memory_reads":{"day":"<day>","files":[]}}',
    '/v1/events/ack {"agent":"main","seqs":[1]}',
  ]);
});

test("split failures do not stop later splits or a weekly review, even after verification failed", async () => {
  const { fake, start, config, calls } = await world();
  config.memoryTidy = true;
  await writeFile(join(config.memoryDir, "one.md"), "a".repeat(16_000));
  await writeFile(join(config.memoryDir, "two.md"), "b".repeat(15_001) + "\n# Tea\nSteep");
  await start((call) => {
    if (isVerifier(config, call)) return { error: "not available" };
    if (!call.tools.includes("split")) return { text: "ok" };
    if (call.lastRole === "toolResult") return { error: "lost after publication" };
    if (call.lastText.includes("one.md")) return { text: "no decision" };
    return { calls: [{ tool: "split", args: { parent: "[a](two/a.md) [tea](two/tea.md)",
      cuts: [{ start: 1, child: "a.md" }, { start: 2, child: "tea.md" }] } }] };
  });
  fake.push(nightly(1, "2026-11-15"));
  await until(() => acked(fake).includes(1));
  const [rotation] = fake.sent("POST", "/v1/sessions/rotated") as SessionRotatedRequest[];
  const curator = rotation!.stages!.curator;
  const ends = (fake.sent("POST", "/v1/turns/end") as TurnEndRequest[]).filter((e) => e.night?.stage === "curator");
  assert.deepEqual(curator.splits?.map(({ result, turn_id }) => [result, turn_id]),
    [["failed", ends[0]!.turn_id], ["done", ends[1]!.turn_id]]);
  assert.equal(curator.result, "done");
  assert.equal(curator.review?.content.turn_id, ends[2]!.turn_id);
  assert.ok(calls.find((c) => isCurator(config, c) && !c.tools.includes("split"))?.lastText.includes("two/tea.md"));
  assert.ok((await readState(config))?.curatorMemory?.some(({ path }) => path === "two/tea.md"));
});

test("after restart untried bodies come before failures and a kept body waits for 15 KB of growth", async () => {
  const { fake, start, config, calls } = await world();
  config.memoryTidy = true;
  await mkdir(join(config.memoryDir, "archive"));
  for (const [i, path] of ["agents.md", "archive/INDEX.md", "keep.md", "big.md", "old.md", "archive/new.md"].entries()) {
    await writeFile(join(config.memoryDir, path), "a".repeat(16_000 - i));
  }
  const answer = (call: Call) => call.tools.includes("keep") && call.lastRole === "user" && call.lastText.includes("keep.md")
    ? { calls: [{ tool: "keep", args: {} }] } : { text: "ok" };
  const stop = await start(answer);
  fake.push(nightly(1));
  await until(() => acked(fake).includes(1));
  await stop();
  const paths = () => calls.filter((c) => c.tools.includes("split") && c.lastRole === "user")
    .map((c) => c.lastText.match(/[a-z/]+\.md/)?.[0]);
  assert.deepEqual(paths(), ["keep.md", "big.md", "old.md"]);
  await writeFile(join(config.memoryDir, "keep.md"), "a".repeat(15_998 + 14_999));
  await start(answer);
  fake.push({ ...nightly(2), occurred_at: "2026-11-15T23:00:00Z" });
  await until(() => acked(fake).includes(2));
  assert.deepEqual(paths().slice(3), ["archive/new.md", "big.md", "old.md"]);
  await writeFile(join(config.memoryDir, "keep.md"), "a".repeat(15_998 + 15_000));
  fake.push({ ...nightly(3), occurred_at: "2026-11-16T23:00:00Z" });
  await until(() => acked(fake).includes(3));
  assert.deepEqual(paths().slice(6), ["keep.md", "big.md", "old.md"]);
});

test("kept decisions follow moves and disappear on removal even when both names are reused", async () => {
  const { fake, start, config, calls } = await world();
  config.memoryTidy = true;
  const content = "a".repeat(15_001);
  for (const name of ["trip.md", "old.md"]) await writeFile(join(config.memoryDir, name), content);
  const edits = [
    { tool: "move", args: { from: "trip.md", to: "archive/closed.md" } },
    { tool: "remove", args: { path: "old.md" } },
    { tool: "write", args: { path: "trip.md", content: "new " + content } },
    { tool: "write", args: { path: "old.md", content: "new " + content } },
  ];
  await start((call) => {
    if (call.tools.includes("keep") && call.lastRole === "user") return { calls: [{ tool: "keep", args: {} }] };
    const edit = call.tools.includes("move") && edits.shift();
    return edit ? { calls: [edit] } : { text: "ok" };
  });
  fake.push(nightly(1));
  await until(() => acked(fake).includes(1));
  const first = calls.length;
  fake.push(nightly(2));
  await until(() => acked(fake).includes(2));
  const next = calls.slice(first).filter((c) => c.tools.includes("split") && c.lastRole === "user");
  assert.deepEqual(next.map((c) => c.lastText.match(/[a-z/]+\.md/)?.[0]), ["old.md", "trip.md"]);
});

test("the next map dates only bodies the curator read, even partially and on a failed turn", async () => {
  const { fake, start, config, calls } = await world();
  config.memoryTidy = true;
  await writeFile(join(config.memoryDir, "mint.md"), "Mint\nWater daily");
  await writeFile(join(config.memoryDir, "tea.md"), "Mint tea");
  await writeFile(join(config.memoryDir, "INDEX.md"), "[Mint](mint.md)");
  const stop = await start((call) => {
    if (!isCurator(config, call)) return { text: "ok" };
    if (call.lastRole === "toolResult") return { error: "the model is away" };
    return { calls: [
      { tool: "grep", args: { pattern: "Mint" } },
      { tool: "read", args: { path: "INDEX.md" } },
      { tool: "read", args: { path: "tea.md", offset: 20 } },
      { tool: "read", args: { path: join(config.memoryDir, "mint.md"), limit: 1 } },
    ] };
  });
  fake.push({ ...nightly(1), occurred_at: "2026-11-15T02:00:00+09:00" });
  await until(() => acked(fake).includes(1));
  await stop();
  await start(() => ({ text: "ok" }));
  fake.push(nightly(2));
  await until(() => acked(fake).includes(2));

  const input = calls.filter((c) => isCurator(config, c)).at(-1)!.userTexts[0]!;
  assert.match(input, /^\["mint\.md",.*,"2026-11-14"\]$/m);
  assert.match(input, /^\["tea\.md",.*,null\]$/m);
  assert.doesNotMatch(input, /^\["INDEX\.md",.*"2026-11-14"/m);
});

test("the structure map follows the body read and moved by the content turn", async () => {
  const { fake, start, config, calls } = await world();
  config.memoryTidy = true;
  await writeFile(join(config.memoryDir, "trip.md"), "All home");
  await start((call) => {
    if (!isCurator(config, call)) return { text: "ok" };
    if (call.lastText.includes("Content review")) return { calls: [{ tool: "read", args: { path: "trip.md" } }] };
    if (call.lastText === "All home") return { calls: [{ tool: "move", args: { from: "trip.md", to: "archive/trip.md" } }] };
    return { text: "ok" };
  });
  fake.push(nightly(1, "2026-11-15"));
  await until(() => acked(fake).includes(1));

  const structure = calls.filter((c) => isCurator(config, c)).at(-1)!.userTexts[0]!;
  assert.match(structure, /"archive\/"\n\["trip\.md",.*,"2026-11-14"\]/);
});

test("reads of new and reused paths date the new bodies, not the file moved away", async () => {
  const { fake, start, config, calls } = await world();
  config.memoryTidy = true;
  await writeFile(join(config.memoryDir, "trip.md"), "Old trip");
  const steps = [
    { tool: "move", args: { from: "trip.md", to: "archive/closed.md" } },
    { tool: "write", args: { path: "trip.md", content: "New trip" } },
    { tool: "read", args: { path: "trip.md" } },
    { tool: "write", args: { path: "archive/2026-11.md", content: "November" } },
    { tool: "read", args: { path: "archive/2026-11.md" } },
  ];
  await start((call) => {
    const step = isCurator(config, call) && steps.shift();
    return step ? { calls: [step] } : { text: "ok" };
  });
  fake.push(nightly(1, "2026-11-15"));
  await until(() => acked(fake).includes(1));

  const structure = calls.filter((c) => isCurator(config, c)).at(-1)!.userTexts[0]!;
  assert.match(structure, /^\["trip\.md",.*,"2026-11-14"\]$/m);
  assert.match(structure, /^\["closed\.md",.*,null\]$/m);
  assert.match(structure, /^\["2026-11\.md",.*,"2026-11-14"\]$/m);
});

test("without a top index the curator sees every gap but gets no weekly assignment when tidying", async () => {
  const { fake, start, config, calls } = await world();
  config.memoryTidy = true;
  config.reviewTopicMaxBytes = 4;
  await mkdir(join(config.memoryDir, "garden"));
  await writeFile(join(config.memoryDir, "garden.md"), "[bed](garden/bed.md)");
  await writeFile(join(config.memoryDir, "garden/bed.md"), "Mint");
  await start(() => ({ text: "ok" }));
  fake.push(nightly(1, "2026-11-15"));
  await until(() => acked(fake).includes(1));

  const input = calls.find((c) => isCurator(config, c))!.userTexts[0]!;
  assert.ok(input.includes('["garden.md","garden/bed.md"]'));
  assert.doesNotMatch(input, /^Topic bodies in scope:/m);
  assert.equal((await readState(config))!.lastTopicReviews, undefined);
});

test("an unchanged topic counts as reviewed so the next week reaches another topic after a restart", async () => {
  const { fake, start, calls, config } = await world();
  config.reviewTopicMaxBytes = 4;
  await writeFile(join(config.memoryDir, "a.md"), "One\n");
  await writeFile(join(config.memoryDir, "b.md"), "Two\n");
  const answer = () => ({ text: "No changes needed" });
  const stop = await start(answer);
  fake.push(nightly(1, "2026-11-15"));
  await until(() => acked(fake).includes(1));
  await stop();

  await start(answer);
  fake.push(nightly(2, "2026-11-22"));
  await until(() => acked(fake).includes(2));
  const scopes = calls.flatMap((call) => call.userTexts[0]?.match(/^Topic bodies in scope: (.*)\.$/m)?.[1] ?? []);
  assert.deepEqual(scopes, ['["a.md"]', '["b.md"]']);
});

test("the night reports the always-read size that the curator was asked to shrink", async () => {
  const { fake, start, config } = await world();
  config.promptLayerTargetBytes = 5;
  await writeFile(join(config.memoryDir, "always.md"), "日本語");
  await start(() => ({ text: "ok" }));
  fake.push(nightly(1));
  await until(() => acked(fake).includes(1));
  const [rotation] = fake.sent("POST", "/v1/sessions/rotated") as SessionRotatedRequest[];
  assert.deepEqual(rotation?.stages?.curator.always_read_over_target, { total_bytes: 9, target_bytes: 5 });
});

for (const failed of ["content", "structure"] as const) {
  test(`a failed weekly ${failed} review does not advance the curator baseline or block the other work`, async () => {
    const { fake, start, calls, config } = await world();
    await start((call) => {
      const input = call.userTexts[0]!;
      const fails = failed === "content" ? input.includes("Content review") : input.startsWith("Is the memory organised");
      return fails ? { error: "the model is away" } : { text: "ok" };
    });
    fake.push(nightly(1));
    await until(() => acked(fake).includes(1));
    await writeFile(join(config.memoryDir, "topic.md"), "daytime edit\n");
    fake.push(nightly(2, "2026-11-15"));
    await until(() => acked(fake).includes(2));
    fake.push(nightly(3));
    await until(() => acked(fake).includes(3));

    const curatorTurns = (fake.sent("POST", "/v1/turns/end") as TurnEndRequest[])
      .filter(({ night }) => night?.seq === 2 && night.stage === "curator");
    assert.deepEqual(curatorTurns.map(({ result }) => result), failed === "content" ? ["failed", "done"] : ["done", "failed"]);
    const review = (fake.sent("POST", "/v1/sessions/rotated") as SessionRotatedRequest[]).find(({ seq }) => seq === 2)!;
    assert.equal(review.stages?.curator.result, "failed");
    const [content, structure] = curatorTurns.map(({ turn_id, result, reason }) => ({ turn_id, result, ...(reason ? { reason } : {}) }));
    assert.deepEqual(review.stages?.curator.review, { content, structure }, "both review turns are reported with their own outcome");
    assert.equal(review.stages?.session.result, "done");
    assert.match(calls.filter((call) => isCurator(config, call)).at(-1)!.userTexts[0]!, /including removals\): \["topic\.md"\]/);
  });
}

test("a curator move is repaired after its turn commit and before the next night's baseline", async () => {
  const { fake, start, calls, config } = await world();
  await writeFile(join(config.memoryDir, "old.md"), "topic\n");
  await writeFile(join(config.memoryDir, "always.md"), "[topic](old.md)\n");
  await start((call) => {
    if (isCurator(config, call) && call.lastRole === "user" && calls.filter((c) => isCurator(config, c)).length === 1) {
      return { calls: [{ tool: "move", args: { from: "old.md", to: "topics/new.md" } }] };
    }
    return { text: "ok" };
  });
  fake.push(nightly(1));
  await until(() => acked(fake).includes(1));
  const repair = "POST /v1/memory/repairs";
  const order = fake.order().filter((r) => r === "POST /v1/turns/end" || r === repair || r === "POST /v1/sessions/rotated");
  assert.deepEqual(order.slice(-3), ["POST /v1/turns/end", repair, "POST /v1/sessions/rotated"]);
  const [repairRequest] = fake.sent("POST", "/v1/memory/repairs") as MemoryRepairRequest[];
  assert.deepEqual(repairRequest?.paths, ["always.md"]);
  assert.deepEqual(repairRequest?.moves, [{ from: "old.md", to: "topics/new.md" }]);
  assert.equal(await readFile(join(config.memoryDir, "always.md"), "utf8"), "[topic](topics/new.md)\n");

  fake.push(nightly(2));
  await until(() => acked(fake).includes(2));
  const curator = calls.filter((c) => isCurator(config, c)).at(-1)!;
  assert.match(curator.userTexts[0]!, /changed since this stage last succeeded \(including removals\): \[\]/);
});

test("a rejected repair commit does not stop the nightly session switch", async () => {
  const { fake, start, config, logs } = await world();
  await writeFile(join(config.memoryDir, "old.md"), "topic\n");
  await writeFile(join(config.memoryDir, "always.md"), "[topic](old.md)\n");
  fake.refuseMemoryRepairs = true;
  await start((call) => isCurator(config, call) && call.lastRole === "user"
    ? { calls: [{ tool: "move", args: { from: "old.md", to: "new.md" } }] }
    : { text: "ok" });
  fake.push(nightly(1));
  await until(() => acked(fake).includes(1));
  const [rotation] = fake.sent("POST", "/v1/sessions/rotated") as SessionRotatedRequest[];
  assert.equal(rotation?.stages?.session.result, "done");
  assert.ok(logs.some((line) => line.includes("night memory reference repair") && line.includes("503")));
});

test("night workers get the knowledge purpose and only enduring goal guidance", async () => {
  const { fake, start, calls, config } = await world();
  const purpose = join(config.memoryDir, "PURPOSE.md");
  const goals = join(config.memoryDir, "goals");
  const goal = join(goals, "cluster-health.md");
  const today = join(goals, "today.md");
  await mkdir(goals);
  await writeFile(purpose, "What should be known");
  await writeFile(goal, "# Cluster health\n\n## なぜ\nKeep services available\n\n## 今の様子\nA temporary detail");
  await writeFile(today, "# Today's plan\nA temporary task");
  await start(() => ({ text: "ok" }));
  fake.push(nightly(1));
  await until(() => acked(fake).includes(1));

  const verifier = calls.find((call) => isVerifier(config, call))!.systemPrompt;
  const curator = calls.find((call) => isCurator(config, call))!.systemPrompt;
  for (const prompt of [verifier, curator]) {
    assert.ok(prompt.includes(purpose));
    assert.ok(prompt.includes(goal));
    assert.ok(prompt.includes("## なぜ"));
    assert.ok(!prompt.includes(today));
    assert.ok(!prompt.includes("A temporary detail"));
  }
  assert.match(verifier, /missing.*today|today.*missing/i);
  assert.match(curator, /answer.*current|current.*answer/i);
});

test("without a knowledge purpose, night workers get the memory skill but no goal guidance", async () => {
  const { fake, start, calls, config } = await world();
  const skillDir = join(config.memoryDir, "skills", "memory");
  const skill = join(skillDir, "SKILL.md");
  const goals = join(config.memoryDir, "goals");
  const goal = join(goals, "cluster-health.md");
  await mkdir(skillDir, { recursive: true });
  await writeFile(skill, "# Memory");
  await mkdir(goals);
  await writeFile(goal, "# Cluster health\n\n## なぜ\nKeep services available");
  await start(() => ({ text: "ok" }));
  fake.push(nightly(1));
  await until(() => acked(fake).includes(1));

  for (const worker of [calls.find((c) => isVerifier(config, c))!, calls.find((c) => isCurator(config, c))!]) {
    assert.ok(worker.systemPrompt.includes(skill));
    assert.ok(!worker.systemPrompt.includes(join(config.memoryDir, "PURPOSE.md")));
    assert.ok(!worker.systemPrompt.includes(goal));
  }
});

test("reflection and curation see the total always-read size, and curation starts with the overage priority", async () => {
  const { fake, start, calls, config } = await world();
  const purpose = "何を知っているべきか。";
  config.promptLayerTargetBytes = 25;
  await writeFile(join(config.memoryDir, "PURPOSE.md"), purpose);
  await writeFile(join(config.memoryDir, "always.md"), "keep\n");
  await start(() => ({ text: "ok" }));
  fake.push(nightly(1));
  await until(() => acked(fake).includes(1));

  const reflection = calls.find(isReflection)!;
  const curator = calls.find((call) => isCurator(config, call))!;
  for (const worker of [reflection, curator]) {
    const input = worker.userTexts.at(-1)!;
    assert.ok(input.includes(`PURPOSE.md: ${Buffer.byteLength(purpose)} bytes`));
    assert.ok(input.includes(`total: ${5 + Buffer.byteLength(purpose)} bytes; target: 25 bytes`));
  }
  assert.match(curator.userTexts[0]!.split("\n")[0]!, /^First, shorten.*topics.*links/);
});

test("only the curator gets a map of memory reflecting daytime reads across a restart", async () => {
  const { fake, start, calls, config } = await world();
  const topic = join(config.memoryDir, "topic.md");
  await writeFile(topic, "# Topic\nprivate example body\n");
  await writeFile(join(config.memoryDir, "other.md"), "unopened example body\n");
  const stop = await start((call) => call.lastRole === "user" && (!isCurator(config, call) && !isVerifier(config, call))
    ? { calls: [{ tool: "read", args: { path: isReflection(call) ? join(config.memoryDir, "other.md") : topic } }] }
    : { text: "ok" });
  fake.push(ui(1, "read this"));
  await until(() => acked(fake).includes(1));
  fake.push(nightly(2));
  await until(() => acked(fake).includes(2));
  await stop();
  calls.length = 0;
  await start(() => ({ text: "ok" }));
  fake.push(nightly(3));
  await until(() => acked(fake).includes(3));
  const curator = calls.find((call) => isCurator(config, call))!.userTexts[0]!;
  const verifier = calls.find((call) => isVerifier(config, call))!.userTexts[0]!;
  assert.match(curator, /"topic\.md",29,null,null,"\d{4}-\d{2}-\d{2}",1,0/);
  assert.match(curator, /"other\.md",22,null,null,null,0,0/);
  assert.doesNotMatch(curator, /example body/);
  assert.doesNotMatch(verifier, /# Memory map/);
});

test("the verifier receives the full source time window after missed nights", async () => {
  const { fake, start, calls, config } = await world();
  const began = new Date(Date.now() - 3 * 86_400_000).toISOString();
  const file = await newSessionFile(config);
  const header = JSON.parse(await readFile(file, "utf8"));
  await writeFile(file, `${JSON.stringify({ ...header, timestamp: began })}\n`);
  await writeState(config, { file });
  await start(() => ({ text: "ok" }));
  const beforeNight = Date.now();
  fake.push(nightly(1));
  await until(() => acked(fake).includes(1));

  const input = calls.find((call) => isVerifier(config, call))!.userTexts[0]!;
  const times = input.match(/\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}[+-]\d{2}:\d{2}/g) ?? [];
  assert.ok(times.some((time) => Date.parse(time) === Date.parse(began)));
  assert.ok(times.some((time) => Date.parse(time) >= beforeNight && Date.parse(time) <= Date.now()));
});

test("night workers can read event originals but cannot rewrite them or use shell and backend tools", async () => {
  const { fake, start, calls, config } = await world();
  await mkdir(join(config.sourcesDir, "ui"), { recursive: true });
  const original = join(config.sourcesDir, "ui", "2026-11-14.jsonl");
  await writeFile(original, "original event\n");
  const alias = join(config.memoryDir, "alias.md");
  await symlink(original, alias);
  await start((call) => {
    if (!isVerifier(config, call) || call.lastRole !== "user") return { text: "ok" };
    return { calls: [
      { tool: "read", args: { path: original } },
      { tool: "write", args: { path: original, content: "overwritten" } },
      { tool: "write", args: { path: alias, content: "overwritten" } },
    ] };
  });
  fake.push(nightly(1));
  await until(() => acked(fake).includes(1));

  const verifier = calls.find((c) => isVerifier(config, c) && c.lastRole === "toolResult")!;
  assert.ok(JSON.stringify(verifier.messages).includes("original event"));
  assert.equal(await readFile(original, "utf8"), "original event\n");
  for (const worker of [verifier, calls.find((c) => isCurator(config, c))!]) {
    assert.ok(worker.tools.length > 0 && worker.tools.every((tool) => ["read", "write", "edit", "ls", "grep", "find", "move", "remove"].includes(tool)));
  }
});

test("the curator sees changes since the previous night across a runner restart", async () => {
  const { fake, start, calls, config } = await world();
  await writeFile(join(config.memoryDir, "removed.md"), "old");
  await writeFile(join(config.memoryDir, "unchanged.md"), "unchanged");
  const stop = await start(() => ({ text: "ok" }));
  fake.push(nightly(1));
  await until(() => acked(fake).includes(1));
  await stop();

  await unlink(join(config.memoryDir, "removed.md"));
  await start((call) => isVerifier(config, call) && call.lastRole === "user"
    ? { calls: [{ tool: "write", args: { path: "verified.md", content: "verified" } }] }
    : { text: "ok" });
  fake.push(nightly(2));
  await until(() => acked(fake).includes(2));
  const curator = calls.filter((c) => isCurator(config, c)).at(-1)!;
  assert.match(curator.userTexts[0]!, /\["removed.md","verified.md"\]/);
});

test("after successful verification the next verifier sees daytime edits, not the previous night's curator edits", async () => {
  const { fake, start, calls, config } = await world();
  await start((call) => isCurator(config, call) && call.lastRole === "user"
    ? { calls: [{ tool: "write", args: { path: "curated.md", content: "reorganized at night" } }] }
    : { text: "ok" });
  fake.push(nightly(1));
  await until(() => acked(fake).includes(1));
  await writeFile(join(config.memoryDir, "day.md"), "changed during the day");
  fake.push(nightly(2));
  await until(() => acked(fake).includes(2));

  const verifier = calls.filter((call) => isVerifier(config, call)).at(-1)!;
  assert.match(verifier.userTexts[0]!, /Memory paths changed[^\n]+: \["day\.md"\]/);
});

for (const failed of ["verifier", "curator"] as const) {
  test(`only the ${failed} retries the same memory changes after a failed night stage`, async () => {
    const { fake, start, calls, config } = await world();
    const isFailed = failed === "verifier" ? isVerifier : isCurator;
    const isDone = failed === "verifier" ? isCurator : isVerifier;
    let secondNight = false;
    const stop = await start((call) => {
      if (!secondNight) return { text: "ok" };
      if (isFailed(config, call)) return { error: "the model is away" };
      if (isDone(config, call) && call.lastRole === "user") {
        return { calls: [{ tool: "write", args: { path: "worker.md", content: "written by the successful worker" } }] };
      }
      return { text: "ok" };
    });
    fake.push(nightly(1));
    await until(() => acked(fake).includes(1));
    await writeFile(join(config.memoryDir, "day.md"), "changed during the day");
    secondNight = true;
    fake.push(nightly(2));
    await until(() => acked(fake).includes(2));
    await stop();

    calls.length = 0;
    await start(() => ({ text: "ok" }));
    fake.push(nightly(3));
    await until(() => acked(fake).includes(3));
    const failedInput = calls.find((call) => isFailed(config, call))!.userTexts[0]!;
    const doneInput = calls.find((call) => isDone(config, call))!.userTexts[0]!;
    assert.match(failedInput, /\["day\.md","worker\.md"\]/);
    assert.match(doneInput, /Memory paths changed[^\n]+: \[\]/);
  });
}

test("after restart the verifier can use the previous originals until verification succeeds", async () => {
  const { fake, start, calls, config } = await world({ turnFold: false });
  const first = await newSessionFile(config);
  await writeState(config, { file: first });
  const stop = await start((call) => {
    if (isVerifier(config, call)) return { error: "the model is away" };
    if (call.lastRole === "user" && call.tools.includes("subagent_start") && call.lastText.includes("original daytime request")) {
      return { calls: [{ tool: "subagent_start", args: { name: "audit", purpose: "audit", prompt: "original sub-agent request" } }] };
    }
    return { text: "ok" };
  });
  fake.push(ui(1, "original daytime request"));
  await until(() => acked(fake).includes(1) && fake.selfEvents.length === 1);
  const dir = join(config.subAgentDir, "audit");
  const sub = join(dir, (await readdir(dir)).find((name) => name.endsWith(".jsonl"))!);
  fake.push(nightly(2));
  await until(() => acked(fake).includes(2));
  await stop();

  calls.length = 0;
  let checkOriginals = true;
  await start((call) => checkOriginals && isVerifier(config, call) && call.lastRole === "user"
    ? { calls: [
      { tool: "grep", args: { path: first, pattern: "original daytime request" } },
      { tool: "grep", args: { path: sub, pattern: "original sub-agent request" } },
    ] }
    : { text: "ok" });
  fake.push(nightly(3));
  await until(() => acked(fake).includes(3));
  const checked = calls.find((call) => isVerifier(config, call) && call.lastRole === "toolResult")!;
  assert.ok(checked.userTexts[0]!.includes(first) && checked.userTexts[0]!.includes(sub));
  const results = checked.messages.filter((message) => message.role === "toolResult").map((message) => JSON.stringify(message));
  assert.match(results[0]!, /original daytime request/);
  assert.match(results[1]!, /original sub-agent request/);

  checkOriginals = false;
  fake.push(nightly(4));
  await until(() => acked(fake).includes(4));
  const later = calls.filter((call) => isVerifier(config, call)).at(-1)!.userTexts[0]!;
  assert.ok(!later.includes(first) && !later.includes(sub));
});

test("the verifier drops and logs unverified records beyond the configured UTC day window", async () => {
  const { fake, start, calls, config, logs } = await world();
  const expired = await newSessionFile(config);
  const retained = await newSessionFile(config);
  const file = await newSessionFile(config);
  const at = (daysAgo: number) => new Date(Date.now() - daysAgo * 86_400_000).toISOString();
  const record = (main: string, daysAgo: number) => ({ main, started: at(daysAgo + 1), ended: at(daysAgo), subAgents: [] });
  config.nightCarryDays = 2;
  await writeFile(join(config.sessionDir, "current.json"), JSON.stringify({
    file, unverifiedRecords: [record(expired, 3), record(retained, 2)],
  }));
  await start((call) => isVerifier(config, call) && call.lastRole === "user"
    ? { calls: [{ tool: "read", args: { path: expired, limit: 1 } }] }
    : { text: "ok" });
  fake.push(nightly(1));
  await until(() => acked(fake).includes(1));
  const verifier = calls.find((call) => isVerifier(config, call) && call.lastRole === "toolResult")!;
  const input = verifier.userTexts[0]!;
  assert.ok(input.includes(file) && input.includes(retained) && !input.includes(expired));
  assert.ok(verifier.messages.some((message) => message.role === "toolResult" && message.isError));
  assert.ok(logs.some((line) => line.includes("dropped 1 unverified daytime record")));
  const [rotation] = fake.sent("POST", "/v1/sessions/rotated") as SessionRotatedRequest[];
  assert.equal(rotation?.stages?.verifier.dropped_records, 1, "report the dropped count without sending the original paths");
});

test("a nightly event that comes again after the switch only tells and acks", async () => {
  const { fake, start, calls, config } = await world();
  fake.dropAcks.add(1);
  const stop = await start(nightWrites(config));
  fake.push(nightly(1));
  await until(() => fake.sent("POST", "/v1/sessions/rotated").length === 1 && acked(fake).includes(1));
  await stop();
  const made = calls.length;

  fake.dropAcks.clear();
  await start(nightWrites(config));
  await until(() => fake.sent("POST", "/v1/sessions/rotated").length === 2);
  await until(() => acked(fake).filter((seq) => seq === 1).length === 2);
  assert.equal(calls.length, made);
  // Guards against: the steps of the night told again as if it had been run again.
  assert.deepEqual(fake.sent("POST", "/v1/sessions/rotated")[1], { agent: "main", seq: 1 });
});

test("redelivery of a completed night leaves the new session's extension awake", async () => {
  const { fake, start, config, calls } = await world();
  await writeState(config, { file: await newSessionFile(config), nightly: 1 });
  await writeMemoryExtension(config, `
    export default function (pi) {
      let sleeping = false;
      let first = true;
      pi.events.on("penelope:sleep", () => { sleeping = true; });
      pi.on("agent_settled", () => {
        if (first && !sleeping) pi.sendUserMessage("another round");
        first = false;
      });
    }
  `);
  await start(() => ({ text: "done" }));
  fake.push(nightly(1));
  await until(() => acked(fake).includes(1));
  fake.push(ui(2, "morning"));
  await until(() => acked(fake).includes(2));

  assert.equal(calls.at(-1)!.lastText, "another round");
});

test("a rejected switch report is retried on redelivery before the control event is acked", async () => {
  const { fake, start, config } = await world();
  fake.failRotationReports = 1;
  fake.redeliverMs = 50;
  await start(nightWrites(config));
  fake.push(nightly(1));

  await until(() => acked(fake).includes(1));
  const writes = fake.received.filter(({ method, path }) =>
    method === "POST" && (path === "/v1/sessions/rotated" || path === "/v1/events/ack"));
  assert.deepEqual(writes.map(({ path }) => path), ["/v1/sessions/rotated", "/v1/sessions/rotated", "/v1/events/ack"]);
  assert.deepEqual(writes[1]!.body, { agent: "main", seq: 1 });
});

test("a tool loop fails the marked night worker's stage but not the switch", async () => {
  const { fake, start, config } = await world({ marked: OTHER_MODEL });
  config.nightModel = { provider: PROVIDER, id: OTHER_MODEL };
  const read = { tool: "read", args: { path: join(config.memoryDir, "notes.md") } };
  await start((call) => isVerifier(config, call) && call.lastRole === "user" ? { calls: Array(6).fill(read) } : { text: "done" });
  fake.push(nightly(1));
  await until(() => acked(fake).includes(1));
  const stages = (fake.sent("POST", "/v1/sessions/rotated") as SessionRotatedRequest[])[0]!.stages!;
  assert.equal(stages.verifier.result, "failed");
  assert.match(stages.verifier.reason ?? "", /6.*identical tool calls/i);
  assert.deepEqual([stages.curator.result, stages.session.result], ["done", "done"]);
});

test("a verifier's turn that fails is recorded without skipping the curator or new session", async () => {
  const { fake, start, config } = await world();
  await start((call) => isVerifier(config, call) ? { error: "the model is away" } : nightWrites(config)(call));
  fake.push(nightly(1));
  await until(() => acked(fake).includes(1));
  const stages = (fake.sent("POST", "/v1/sessions/rotated") as SessionRotatedRequest[])[0]?.stages;
  assert.equal(stages?.verifier.result, "failed");
  assert.deepEqual([stages?.curator.result, stages?.session.result], ["done", "done"]);
});

test("a curator's turn that fails is told as its step, and the night goes on to a new session", async () => {
  const { fake, start, config } = await world();
  await start((call) => (call.lastRole === "user" && isCurator(config, call) ? { error: "the model is away" } : nightWrites(config)(call)));
  fake.push(nightly(1));
  await until(() => acked(fake).includes(1));
  const stages = (fake.sent("POST", "/v1/sessions/rotated") as SessionRotatedRequest[])[0]?.stages;
  assert.equal(stages?.curator.result, "failed");
  assert.match(stages?.curator.reason ?? "", /the model is away/);
  assert.deepEqual([stages?.reflection.result, stages?.session.result], ["done", "done"]);
});

const nightWorker = (config: Config) => (call: Call) => isVerifier(config, call) || isCurator(config, call);
const stagesOf = (fake: FakeBackend) => (fake.sent("POST", "/v1/sessions/rotated") as SessionRotatedRequest[])[0]?.stages;

test("the verifier and the curator use PENELOPE_NIGHT_MODEL, and the reflection keeps the daytime model", async () => {
  const { fake, start, calls, config } = await world();
  config.nightModel = { provider: PROVIDER, id: OTHER_MODEL };
  fake.modelSelection = { model: `${PROVIDER}/${MODEL}`, thinking: "low" };
  await start(nightWrites(config));
  fake.push(nightly(1));
  await until(() => acked(fake).includes(1));
  const worker = nightWorker(config);
  assert.ok(calls.some((call) => isVerifier(config, call)) && calls.some((call) => isCurator(config, call)) && calls.some(isReflection));
  assert.deepEqual(new Set(calls.filter(worker).map((call) => call.modelId)), new Set([OTHER_MODEL]));
  // Without PENELOPE_NIGHT_THINKING, the daytime thinking level stays.
  assert.deepEqual(new Set(calls.filter(worker).map((call) => call.reasoning)), new Set(["low"]));
  assert.deepEqual(new Set(calls.filter(isReflection).map((call) => call.modelId)), new Set([MODEL]));
});

test("the owner's night selection in the Web UI comes before PENELOPE_NIGHT_MODEL", async () => {
  const { fake, start, calls, config } = await world();
  config.nightModel = { provider: PROVIDER, id: OTHER_MODEL };
  config.nightThinkingLevel = "low";
  fake.nightModelSelection = { model: `${PROVIDER}/${MODEL}`, thinking: "high" };
  await start(nightWrites(config));
  fake.push(nightly(1));
  await until(() => acked(fake).includes(1));
  const worker = nightWorker(config);
  assert.deepEqual(new Set(calls.filter(worker).map((call) => [call.modelId, call.reasoning].join(" "))), new Set([`${MODEL} high`]));
  const report = fake.sent("PUT", "/v1/model-settings")[0] as { night_default: unknown };
  assert.deepEqual(report.night_default, { model: `${PROVIDER}/${OTHER_MODEL}`, thinking: "low" });
});

test("a PENELOPE_NIGHT_MODEL that Pi cannot use is logged, and the workers go on with the daytime model setting", async () => {
  const { fake, start, calls, config, logs } = await world();
  config.nightModel = { provider: PROVIDER, id: "missing" };
  // PENELOPE_NIGHT_THINKING goes with the night model: the daytime thinking level stays too.
  config.nightThinkingLevel = "high";
  fake.modelSelection = { model: `${PROVIDER}/${OTHER_MODEL}`, thinking: "low" };
  await start(nightWrites(config));
  fake.push(nightly(1));
  await until(() => acked(fake).includes(1));
  assert.deepEqual(new Set(calls.filter(nightWorker(config)).map((call) => [call.modelId, call.reasoning].join(" "))), new Set([`${OTHER_MODEL} low`]));
  assert.ok(logs.includes(`night model ${PROVIDER}/missing is not available; using the daytime model setting`));
  const stages = stagesOf(fake);
  assert.deepEqual([stages?.verifier.result, stages?.curator.result], ["done", "done"]);
});

test("PENELOPE_NIGHT_THINKING alone changes only the night workers' thinking level", async () => {
  const { fake, start, calls, config } = await world();
  config.nightThinkingLevel = "high";
  fake.modelSelection = { model: `${PROVIDER}/${OTHER_MODEL}`, thinking: "low" };
  await start(nightWrites(config));
  fake.push(nightly(1));
  await until(() => acked(fake).includes(1));
  const worker = nightWorker(config);
  assert.deepEqual(new Set(calls.filter(worker).map((call) => [call.modelId, call.reasoning].join(" "))), new Set([`${OTHER_MODEL} high`]));
  assert.deepEqual(new Set(calls.filter(isReflection).map((call) => [call.modelId, call.reasoning].join(" "))), new Set([`${OTHER_MODEL} low`]));
});

test("a new session that cannot be opened is told as the night's last step, and the night is run again", async () => {
  const { fake, start, calls, config } = await world();
  let release!: () => void;
  const held = new Promise<void>((resolve) => (release = resolve));
  await start(async (call) => {
    if (call.lastRole === "user" && isCurator(config, call)) await held;
    return nightWrites(config)(call);
  });
  fake.push(nightly(1));
  await until(() => calls.some((c) => isCurator(config, c)));
  // No new session file can be written: the curator's place is made first, so that only hers fails.
  await mkdir(join(config.sessionDir, "curator"), { recursive: true });
  await chmod(config.sessionDir, 0o555);
  closers.push(() => chmod(config.sessionDir, 0o755));
  release();
  await until(() => fake.sent("POST", "/v1/sessions/rotated").length === 1);
  const [first] = fake.sent("POST", "/v1/sessions/rotated") as SessionRotatedRequest[];
  assert.equal(first!.stages?.session.result, "failed");
  assert.ok(first!.stages?.session.reason);
  // A new session is not required to report a successfully collected empty snapshot.
  assert.deepEqual(first!.memory_reads?.files, []);
  assert.ok(!acked(fake).includes(1), "the nightly event is not acked");

  await chmod(config.sessionDir, 0o755);
  await until(() => acked(fake).includes(1));
  const rotations = fake.sent("POST", "/v1/sessions/rotated") as SessionRotatedRequest[];
  assert.equal(rotations.length, 2);
  assert.deepEqual(rotations[1]!.stages?.session, { result: "done" });
});

test("an event that comes during the switch waits for the new session", async () => {
  const { fake, start, calls, config } = await world();
  let release!: () => void;
  const held = new Promise<void>((resolve) => (release = resolve));
  await start(async (call) => {
    if (call.lastRole === "user" && isCurator(config, call)) await held;
    return nightWrites(config)(call);
  });
  fake.push(nightly(1));
  await until(() => calls.some((c) => isCurator(config, c)));
  fake.push(ui(2, "late message"));
  await until(() => fake.polledAfter(2));
  release();
  await until(() => acked(fake).includes(2));
  const late = calls.find((c) => c.userTexts.at(-1)!.includes("late message"))!;
  assert.ok(!isCurator(config, late));
  assert.equal(late.userTexts.length, 1);
});

test("a turn whose model request fails ends as failed, with the reason", async () => {
  const { fake, start } = await world();
  await start(() => ({ error: "the model is away" }));
  fake.push(ui(1, "hello"));
  await until(() => fake.sent("POST", "/v1/turns/end").length === 1);
  const [end] = fake.sent("POST", "/v1/turns/end") as TurnEndRequest[];
  assert.equal(end!.result, "failed");
  assert.match(end!.reason ?? "", /the model is away/);
});

test("a failed prompt does not leave its late steer in the next turn", async (t) => {
  const { fake, start, calls, config } = await world();
  fake.redeliverMs = Infinity;
  const globals = globalThis as typeof globalThis & { injectSteer?: () => void };
  globals.injectSteer = () => fake.push(ui(2, "late steer"));
  t.after(() => { delete globals.injectSteer; });
  await writeMemoryExtension(config, `
    export default function (pi) {
      const steer = Promise.withResolvers();
      pi.on("input", async ({ text }) => {
        if (text.includes("broken prompt")) {
          globalThis.injectSteer();
          await steer.promise;
          return { action: "transform", text: null };
        }
        if (text.includes("late steer")) {
          steer.resolve();
          // Let Pi reject the malformed prompt before the steer reaches its queue.
          await new Promise(resolve => setImmediate(resolve));
        }
      });
    }
  `);
  await start(() => ({ text: "done" }));
  fake.push(ui(1, "broken prompt"));
  await until(() => fake.sent("POST", "/v1/turns/end").length === 1);
  fake.push(ui(3, "new turn"));
  await until(() => acked(fake).includes(3));

  const sent = calls.flatMap((call) => call.userTexts).join("\n");
  assert.match(sent, /new turn/);
  assert.doesNotMatch(sent, /late steer/);
});

test("a redelivered event after a restart brings the previous model error to the agent", async () => {
  const { fake, start, calls } = await world();
  fake.dropAcks.add(1);
  const stop = await start(() => ({ error: `Too many images. ${"x".repeat(5_000)}` }));
  fake.push(ui(1, "look again"));
  await until(() => acked(fake).includes(1));
  await stop();

  fake.dropAcks.delete(1);
  await start(() => ({ text: "I can see the error now" }));
  await until(() => acked(fake).filter((seq) => seq === 1).length === 2);
  const input = calls.at(-1)!.lastText;
  assert.match(input, /"seq":1/);
  assert.match(input, /previous model request failed.*Too many images\./i);
  assert.ok(input.length < 2_000, "a long provider error does not crowd out the event");
});

test("pausing stops main and sub-agent turns without acking them and discards queued inputs on resume", { timeout: 8_000 }, async (t) => {
  const held = new Promise<Answer>((resolve) => t.signal.addEventListener("abort", () => resolve({ text: "done" })));
  const { fake, start, calls } = await world();
  await start((call) => {
    if (call.lastText.includes("start helper")) {
      return { calls: [{ tool: "subagent_start", args: { name: "helper", purpose: "check", prompt: "working" } }] };
    }
    if (call.lastText.includes("resumed") || call.lastText.includes("never follow up")) return { text: "back" };
    return held;
  });
  fake.push(ui(1, "start helper"));
  await until(() => calls.some((call) => call.lastText === "working") && calls.some((call) => call.lastRole === "toolResult"));
  fake.push(ui(2, "never follow up", "batch"));
  await until(() => fake.polledAfter(2));
  fake.pause();
  const ends = () => fake.sent("POST", "/v1/turns/end") as TurnEndRequest[];
  await until(() => ends().length === 2);
  assert.deepEqual(ends().map(({ agent, result }) => [agent, result]).sort(), [["helper", "stopped"], ["main", "stopped"]]);

  fake.resume({ ...heartbeat(3), source: "resume", summary: "resumed" });
  await until(() => acked(fake).includes(3));
  assert.deepEqual(acked(fake), [3]);
  assert.deepEqual(fake.selfEvents, []);
  assert.doesNotMatch(calls.at(-1)!.userTexts.join("\n"), /never follow up/);
  assert.match(calls.at(-1)!.lastText, /"name":"helper".*"state":"waiting"/);
});

test("pausing during the fold request discards events waiting for the next turn", { timeout: 8_000 }, async (t) => {
  const { fake, start, calls } = await world();
  await start((call) => {
    if (call.lastText.includes(foldAskInput())) return new Promise<Answer>((resolve) => t.signal.addEventListener("abort", () => resolve({})));
    if (call.lastRole === "toolResult") return {};
    return call.lastText.includes("begin") ? { calls: [{ tool: "dm", args: { text: "hi" } }] } : { text: "back" };
  });
  fake.push(ui(1, "begin"));
  await until(() => calls.some((call) => call.lastText.includes(foldAskInput())));
  fake.push(ui(2, "waiting"));
  await until(() => fake.polledAfter(2));
  fake.pause();
  await until(() => fake.sent("POST", "/v1/turns/end").length === 1);
  fake.resume(ui(3, "back"));
  await until(() => acked(fake).includes(3));
  assert.deepEqual((fake.sent("POST", "/v1/turns/end") as TurnEndRequest[]).map(({ seqs, result }) => [seqs, result]),
    [[[1], "stopped"], [[3], "done"]]);
});

test("runner shutdown ends the turn as stopped without running a pending follow-up", { timeout: 8_000 }, async (t) => {
  const { fake, start, calls } = await world();
  const stop = await start((call) => call.lastText.includes("follow-up") ? { text: "unexpected" }
    : new Promise<Answer>((resolve) => t.signal.addEventListener("abort", () => resolve({}))));
  fake.push(ui(1, "hello"));
  await until(() => calls.length === 1);
  fake.push(ui(2, "follow-up", "batch"));
  await until(() => fake.polledAfter(2));
  await stop();
  assert.ok(!calls.some((call) => call.lastText.includes("follow-up")));
  assert.ok(!acked(fake).includes(2), "the next runner can still receive the discarded follow-up");
  assert.deepEqual((fake.sent("POST", "/v1/turns/end") as TurnEndRequest[]).map((end) => end.result), ["stopped"]);
});

test("the images of the owner's message go into the turn as images", async () => {
  const { fake, start, calls, config } = await world();
  await mkdir(join(config.sourcesDir, "ui", "files"), { recursive: true });
  const png = join(config.sourcesDir, "ui", "files", "1-shot.png");
  // A 1x1 PNG.
  await writeFile(png, Buffer.from("89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000d49444154789c63f8cfc0f01f00050001ff89993d1d0000000049454e44ae426082", "hex"));
  await start(replying);
  fake.push({ ...ui(1, "look"), attachments: [{ path: png, mime_type: "image/png", size: 70 }] });
  await until(() => acked(fake).includes(1));
  assert.deepEqual(calls[0]!.lastImages, ["image/png"]);
  assert.ok(calls[0]!.lastText.includes(png), "the path is in the text too");
});

for (const limited of [true, false]) {
  test(limited ? "only the newest image is sent when the provider limits images" : "a provider without a limit receives all images", async () => {
    const { fake, start, calls, config } = await world({ turnFold: false });
    await mkdir(config.agentDir, { recursive: true });
    await writeFile(join(config.agentDir, "models.json"), JSON.stringify({
      providers: { [limited ? PROVIDER : "other"]: { maxImagesPerRequest: 1 } },
    }));
    const old = join(config.home, "old.png");
    const read = join(config.home, "read.png");
    const recent = join(config.home, "recent.png");
    for (const path of [old, read, recent]) {
      await writeFile(path, Buffer.from("89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000d49444154789c63f8cfc0f01f00050001ff89993d1d0000000049454e44ae426082", "hex"));
    }
    await start((call) => call.lastText.includes("read another")
      ? { calls: [{ tool: "read", args: { path: read } }] }
      : { text: "seen" });
    fake.push({ ...ui(1, "first"), attachments: [{ path: old, mime_type: "image/png", size: 70 }] });
    await until(() => acked(fake).includes(1));
    fake.push(ui(2, "read another"));
    await until(() => acked(fake).includes(2));
    fake.push({ ...ui(3, "last"), attachments: [{ path: recent, mime_type: "image/png", size: 70 }] });
    await until(() => acked(fake).includes(3));

    const request = calls.at(-1)!;
    const images = request.messages.flatMap((message) =>
      Array.isArray(message.content) ? message.content.filter((part) => part.type === "image") : []);
    assert.equal(images.length, limited ? 1 : 3);
    if (limited) {
      assert.deepEqual(request.lastImages, ["image/png"]);
      assert.ok(request.userTexts.some((text) => text.includes(`Image omitted from the model request. Read ${JSON.stringify(old)}`)));
      const toolResult = request.messages.find((message) => message.role === "toolResult");
      assert.ok(toolResult?.content.some((part) => part.type === "text" && part.text.includes(`Read ${JSON.stringify(read)}`)));
      const [session] = (await readdir(config.sessionDir)).filter((file) => file.endsWith(".jsonl"));
      const transcript = await readFile(join(config.sessionDir, session!), "utf8");
      assert.equal(transcript.match(/"type":"image"/g)?.length, 3, "the recorded images are still present");
    }
  });
}

test("an event handled already is dropped when it comes again", async () => {
  const { fake, start, calls } = await world();
  await start(replying);
  fake.dropAcks.add(1);
  fake.push(ui(1, "once"));
  await until(() => acked(fake).includes(1));
  // The backend hands it over again, as it does when an ack is lost.
  await until(() => fake.polledAfter(1, 2));
  assert.equal(calls.filter((c) => c.lastRole === "user" && c.lastText.includes("once")).length, 1);
});

test("a now that comes with batched events steers the turn together with them", async () => {
  const { fake, start, calls } = await world();
  let release!: () => void;
  const held = new Promise<void>((resolve) => (release = resolve));
  await start(async (call) => {
    if (call.lastRole === "user" && call.userTexts.length === 1) {
      return { calls: [{ tool: "bash", args: { command: "echo working" } }] };
    }
    if (call.lastRole === "toolResult" && call.userTexts.length === 1) {
      await held;
      return { calls: [{ tool: "bash", args: { command: "echo more" } }] };
    }
    return { text: "done" };
  });
  fake.push(ui(1, "start"));
  await until(() => calls.length >= 2);
  // One poll hands over the stream and the mention after it, as the backend does.
  fake.push(slack(2, "batch"));
  fake.push(slack(3, "now"));
  await until(() => fake.polledAfter(3));
  release();
  await until(() => acked(fake).includes(3) && acked(fake).includes(2));

  const steered = calls.find((c) => c.userTexts.length === 2)!;
  // Guards against: the batch left behind the now, which then reaches her without the stream before it.
  assert.deepEqual(
    events(steered.userTexts[1]!).map((line) => [line.kind ?? "event", line.seq ?? line.seqs]),
    [
      ["event", 3],
      ["batch", [2]],
    ],
  );
  assert.equal(fake.sent("POST", "/v1/turns/end").length, 1);
});

// ── Folding ended turns ──

// The request is told apart by the text the runner sends, not by its wording.
const isAsk = (text: string) => text.includes(foldAskInput());
const asks = (calls: Call[]) => calls.filter((c) => c.lastRole === "user" && isAsk(c.lastText));
const firstCallOf = (calls: Call[], text: string) => calls.find((c) => c.lastRole === "user" && c.lastText.includes(text))!;

/** Works with the shell and stops without a word; answers the request before folding. */
const silent: Script = (call) => {
  if (call.lastRole === "user" && isAsk(call.lastText)) return { text: "The pods were all up." };
  if (call.lastRole === "user") return { thinking: "check", calls: [{ tool: "bash", args: { command: "echo pods-output" } }] };
  return {};
};

const recoverReply = `
  export default function (pi) {
    pi.on("message_end", ({ message }) => {
      if (message.role !== "assistant" || message.content[0]?.text !== "reply(hi)") return;
      const call = { type: "toolCall", id: "recovered", name: "reply", arguments: { text: "hi" } };
      return { message: { ...message, content: [call], stopReason: "toolUse" } };
    });
  }
`;

test("a reply recovered at message_end replaces the discarded call in the activity record", async () => {
  const { fake, start, config, calls } = await world();
  await writeMemoryExtension(config, recoverReply);
  await start(() => calls.length === 1 ? { text: "reply(hi)", calls: [{ tool: "job_list", args: {} }] } : { text: "done" });
  fake.push(ui(1, "hello"));
  await until(() => acked(fake).includes(1));

  assert.deepEqual(fake.sent("POST", "/v1/agent/reply"), [{ text: "hi" }]);
  const tools = activities(fake).filter(a => a.kind === "tool_call" || a.kind === "tool_result");
  assert.deepEqual(tools.map(a => [a.kind, a.call_id]), [["tool_call", "recovered"], ["tool_result", "recovered"]]);
});

test("a reply recovered at message_end leaves no text so the runner asks before folding", async () => {
  const { fake, start, config, calls } = await world();
  await writeMemoryExtension(config, recoverReply);
  await start(() => calls.length === 1 ? { text: "reply(hi)" } : {});
  fake.push(ui(1, "hello"));
  await until(() => acked(fake).includes(1));

  assert.equal(asks(calls).length, 1);
});

test("partial text lost to an error does not suppress the fold request after an empty retry", async () => {
  const { fake, start, calls } = await world({ retry: true });
  await start(() => {
    if (calls.length === 1) return { calls: [{ tool: "job_list", args: {} }] };
    if (calls.length === 2) return { text: "unfinished", error: "503 Service Unavailable" };
    return {};
  });
  fake.push(ui(1, "any jobs?"));
  await until(() => acked(fake).includes(1));

  assert.equal(asks(calls).length, 1);
});

test("a turn that ends without her own text is asked once; then it is folded", async () => {
  const { fake, start, calls, logs } = await world();
  await start(silent);
  fake.push(ui(1, "pods?"));
  await until(() => acked(fake).includes(1));
  assert.equal(asks(calls).length, 1);
  assert.equal(fake.sent("POST", "/v1/turns/end").length, 1, "the request is part of the turn");

  fake.push(ui(2, "thanks"));
  await until(() => acked(fake).includes(2));
  assert.equal(asks(calls).length, 2, "each turn without text is asked once");
  const next = firstCallOf(calls, "thanks");
  const sent = JSON.stringify(next.messages);
  assert.ok(sent.includes("pods?"), "the event stays");
  // Guards against: folding rewriting the events, which stay as the <events> she was given.
  assert.deepEqual(
    events(next.userTexts[0]!).map((line) => [line.seq, line.text]),
    [[1, "pods?"]],
  );
  assert.ok(sent.includes("The pods were all up."), "her answer stays");
  assert.ok(sent.includes("echo pods-output"), "the call stays");
  assert.ok(!sent.includes("pods-output\\n"), "the output goes");
  assert.ok(!isAsk(next.userTexts.join("\n")), "the request goes");
  assert.ok(!sent.includes('"check"'), "the thinking goes");

  // Guards against: the numbers of ADR-0015 missing from the runner's log, or the log carrying what the turns said.
  // The words of the line are the runner's; only the three numbers of each turn are looked at.
  const counts = logs.filter((line) => /folded/.test(line) && /compaction/.test(line));
  assert.equal(counts.length, 2, "one line a turn");
  assert.match(counts[0]!, /folded\D*0\b.*asked\D*yes.*compactions?\D*0\b/);
  assert.match(counts[1]!, /folded\D*1\b.*asked\D*yes.*compactions?\D*0\b/);
  assert.ok(counts.every((line) => !line.includes("pods?") && !line.includes("pods-output")), "no text of the turns");
});

test("Slack's changes are drawn into the turn, and stay drawn once it is folded", async () => {
  // Guards against: Slack's events reaching the turn as raw payloads, or the drawn text lost when the turn is folded (ADR-0029, ADR-0015).
  const { fake, start, calls, config } = await world({ slackSources: ["slack"] });
  const channel = { id: "C0DEV", name: "dev", type: "channel" };
  const message = (ts: string, text: string) => ({ type: "message", workspace: "work", channel, ts, user: { id: "U0ALICE", name: "alice" }, own: false, mention: true, text });
  const lines = [
    { seq: 1, received_at: "2026-11-16T09:00:00Z", occurred_at: "2026-11-16T09:00:00Z", source: "slack", stream: "work.dev", id: "work/C0DEV/1", summary: "work #dev alice: the deploy failed", payload: message("1794819600.000100", "the deploy failed") },
    { seq: 2, received_at: "2026-11-16T09:01:00Z", occurred_at: "2026-11-16T09:01:00Z", source: "slack", stream: "work.dev", id: "work/C0DEV/2", summary: "work #dev alice: can you look?", payload: message("1794819660.000100", "can you look?") },
  ];
  await mkdir(join(config.sourcesDir, "slack", "work.dev"), { recursive: true });
  await writeFile(join(config.sourcesDir, "slack", "work.dev", "2026-11-16.jsonl"), lines.map((line) => `${JSON.stringify(line)}\n`).join(""));
  await start(silent);
  const mention = lines[1]!;
  fake.push({ ...mention, delivery: "now", inline: true, appended: { path: join(config.sourcesDir, "slack/work.dev/2026-11-16.jsonl"), lines: [2, 2] } });
  await until(() => acked(fake).includes(2));

  fake.push(ui(3, "thanks"));
  await until(() => acked(fake).includes(3));
  const next = firstCallOf(calls, "thanks");
  const [line] = events(next.userTexts[0]!);
  assert.equal(line!.seq, 2);
  assert.match(line!.text as string, /^work #dev \(channel C0DEV, stream work\.dev\)\n/);
  assert.match(line!.text as string, /\(earlier\): "the deploy failed"/, "what led up to it is drawn from /sources");
  assert.match(line!.text as string, /alice \[1794819660\.000100\]: can you look\?/);
  assert.ok(next.systemPrompt.includes("slackctl"));
});

test("no tool runs in the answer to the request before folding", async () => {
  const { fake, start, calls, config } = await world();
  const touched = join(config.home, "touched");
  await start((call) => {
    if (call.lastRole === "user" && isAsk(call.lastText)) {
      return { text: "noted", calls: [{ tool: "bash", args: { command: `touch ${touched}` } }] };
    }
    return silent(call);
  });
  fake.push(ui(1, "pods?"));
  await until(() => acked(fake).includes(1));
  await assert.rejects(readFile(touched));
  const answered = calls.indexOf(asks(calls)[0]!);
  assert.equal(calls.length, answered + 1, "the answer ends with the refused call");
});

test("a turn with her own text is not asked", async () => {
  const { fake, start, calls } = await world();
  await start(replying);
  fake.push(ui(1, "hello"));
  await until(() => acked(fake).includes(1));
  assert.equal(asks(calls).length, 0);
});

test("a heartbeat adds a live job using the name returned by job_start", async () => {
  const { fake, start, calls } = await world();
  await start((call) => call.lastRole === "user" && events(call.lastText).some((line) => line.seq === 1)
    ? { calls: [{ tool: "job_start", args: { command: "exec tail -f /dev/null\n# not in the heartbeat" } }] }
    : {});
  fake.push(ui(1, "start a job"));
  await until(() => acked(fake).includes(1));
  const result = activities(fake).find((a) => a.kind === "tool_result");
  assert.ok(result && !result.is_error);
  const job = JSON.parse(result.output) as { id: string; started_at: string };

  fake.push(heartbeat(2));
  await until(() => acked(fake).includes(2));
  const line = calls.flatMap((call) => events(call.lastText)).find((line) => line.seq === 2);
  assert.ok(line && line.kind === undefined);
  const started_at = line.pending?.jobs?.items[0]?.started_at;
  assert.ok(started_at);
  assert.equal(Date.parse(started_at), Date.parse(job.started_at));
  assert.deepEqual(line.pending, { jobs: { items: [{ job: job.id, started_at, command: "exec tail -f /dev/null" }], omitted: 0 } });
});

test("a turn with only thinking is not asked even when it mixes event sources", async () => {
  const { fake, start, calls } = await world();
  await start(() => ({ thinking: "nothing to do" }));
  fake.push(slack(1, "batch"));
  fake.push(heartbeat(2));
  await until(() => acked(fake).includes(1) && acked(fake).includes(2));
  assert.equal(calls.length, 1, "no extra model call before folding");
});

test("the reflection of the night is not asked", async () => {
  const { fake, start, calls, config } = await world();
  await start((call) => {
    // The reflection writes and then stops without a word of its own.
    if (isReflection(call)) {
      if (call.lastRole === "user") return { calls: [{ tool: "write", args: { path: join(config.memoryDir, "handoff.md"), content: "明日。\n" } }] };
      return {};
    }
    return nightWrites(config)(call);
  });
  fake.push(nightly(1));
  await until(() => acked(fake).includes(1));
  assert.equal(asks(calls).length, 0);
});

test("with folding off, nothing is asked or folded", async () => {
  const { fake, start, calls } = await world({ turnFold: false });
  await start(silent);
  fake.push(ui(1, "pods?"));
  await until(() => acked(fake).includes(1));
  fake.push(ui(2, "thanks"));
  await until(() => acked(fake).includes(2));
  assert.equal(asks(calls).length, 0);
  const sent = JSON.stringify(firstCallOf(calls, "thanks").messages);
  assert.ok(sent.includes("pods-output\\n"), "the output is still there");
  assert.ok(sent.includes('"check"'), "the thinking is still there");
  assert.ok(!calls[0]!.systemPrompt.includes(FOLDING), "the system prompt says nothing of folding");
});

test("what came before the turn just ended is sent as it was", async () => {
  const { fake, start, calls } = await world();
  await start(silent);
  for (const [seq, text] of [
    [1, "first"],
    [2, "second"],
    [3, "third"],
  ] as const) {
    fake.push(ui(seq, text));
    await until(() => acked(fake).includes(seq));
  }
  const second = firstCallOf(calls, "second").messages;
  const third = firstCallOf(calls, "third").messages;
  assert.deepEqual(third.slice(0, second.length), second);
  assert.ok(third.length < second.length + 6, "the second turn is folded too");
});

test("folding goes on after a restart", async () => {
  const { fake, start, calls } = await world();
  const stop = await start(silent);
  fake.push(ui(1, "first"));
  await until(() => acked(fake).includes(1));
  await stop();
  await start(silent);
  fake.push(ui(2, "second"));
  await until(() => acked(fake).includes(2));
  const sent = JSON.stringify(firstCallOf(calls, "second").messages);
  assert.ok(sent.includes("echo pods-output"), "the call of the first turn stays as a line");
  assert.ok(!sent.includes("pods-output\\n"), "its output goes");
});
