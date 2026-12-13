import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";

import { createBashToolDefinition, SessionManager, SettingsManager, type ToolDefinition } from "@earendil-works/pi-coding-agent";
import { Backend } from "@penelope/sandbox-client";

import { readConfig } from "../src/config.ts";
import { Jobs } from "../src/jobs.ts";
import { openSession } from "../src/pi.ts";
import { jobTools } from "../src/tools.ts";
import { type Answer, fakeRuntime, MODEL, PROVIDER } from "./fake-model.ts";

async function run(t: TestContext, options: { limit?: string; jobs?: boolean }, calls: Answer["calls"]) {
  const home = await mkdtemp(join(tmpdir(), "bash-timeout-"));
  t.after(() => rm(home, { recursive: true, force: true }));
  const config = readConfig({
    HOME: home, PENELOPE_NAME: "Example", PENELOPE_ROLE: "Operator", PENELOPE_OWNER: "Owner",
    PENELOPE_BACKEND_URL: "https://example.invalid", PENELOPE_BACKEND_TOKEN: "unused",
    PENELOPE_MODEL: `${PROVIDER}/${MODEL}`, PENELOPE_BASH_TIMEOUT_SECONDS: options.limit,
  });
  const timeouts: Record<string, number | undefined> = {};
  const bash = createBashToolDefinition(home, { operations: {
    async exec(command, _cwd, { timeout }) {
      timeouts[command] = timeout;
      if (command === "wait") throw new Error(`timeout:${timeout}`);
      return { exitCode: 0 };
    },
  } });
  const tools = [bash] as ToolDefinition[];
  if (options.jobs) {
    const jobs = new Jobs({
      home, dir: config.jobDir, limits: config.jobs, log: () => {}, retryMs: 20,
      backend: new Backend({ ...config.backend, agent: config.agent }),
    });
    tools.push(...jobTools(jobs, config.jobs));
  }
  let result = "";
  const modelRuntime = await fakeRuntime(home, (call) => {
    if (call.lastRole === "user") return { calls };
    result = call.lastText;
    return { text: "done" };
  });
  const { session } = await openSession({
    config, modelRuntime, settings: () => SettingsManager.inMemory(), log: () => {}, tools, extensions: [],
  }, "Test", SessionManager.inMemory(home));
  t.after(() => session.dispose());
  await session.prompt("Run the commands");
  return { timeouts, result };
}

const commands = [
  { tool: "bash", args: { command: "default" } },
  { tool: "codemode", args: { code: 'return await tools.bash({ command: "long", timeout: 9 });' } },
  { tool: "bash", args: { command: "wait", timeout: 2 } },
];

test("without a limit Pi gets the original bash arguments and returns its own error", async (t) => {
  const { timeouts, result } = await run(t, {}, commands);
  assert.deepEqual(timeouts, { default: undefined, long: 9, wait: 2 });
  assert.equal(result, "Command timed out after 2 seconds");
});

test("bash fills missing timeouts, caps longer ones in codemode and keeps shorter ones", async (t) => {
  const { timeouts } = await run(t, { limit: "3" }, commands);
  assert.deepEqual(timeouts, { default: 3, long: 3, wait: 2 });
});

test("a timeout at the supplied default tells the main agent to use job_start itself", async (t) => {
  const { result } = await run(t, { limit: "3", jobs: true }, [{ tool: "bash", args: { command: "wait" } }]);
  assert.match(result, /Command timed out after 3 seconds[\s\S]*use `job_start`/);
  assert.doesNotMatch(result, /main agent/);
});

test("a shorter timeout tells a sub-agent to ask the main agent to start the job", async (t) => {
  const { result } = await run(t, { limit: "3" }, [{ tool: "bash", args: { command: "wait", timeout: 2 } }]);
  assert.match(result, /Command timed out after 2 seconds[\s\S]*ask the main agent to use `job_start`/);
});
