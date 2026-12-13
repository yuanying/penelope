import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

import { createBashToolDefinition, SessionManager, SettingsManager, type ToolDefinition } from "@earendil-works/pi-coding-agent";

import { readConfig } from "../src/config.ts";
import { openSession } from "../src/pi.ts";
import { fakeRuntime, MODEL, PROVIDER } from "./fake-model.ts";

for (const limit of [undefined, "37"]) {
  test(limit ? "bash with a deployment limit" : "bash without a deployment limit", async (t) => {
    const home = await mkdtemp(join(tmpdir(), "bash-timeout-"));
    t.after(() => rm(home, { recursive: true, force: true }));
    const config = readConfig({
      HOME: home, PENELOPE_NAME: "Example", PENELOPE_ROLE: "Operator", PENELOPE_OWNER: "Owner",
      PENELOPE_BACKEND_URL: "https://example.invalid", PENELOPE_BACKEND_TOKEN: "unused",
      PENELOPE_MODEL: `${PROVIDER}/${MODEL}`, PENELOPE_BASH_TIMEOUT_SECONDS: limit,
    });
    const timeouts: Record<string, number | undefined> = {};
    const bash = createBashToolDefinition(home, { operations: {
      async exec(command, _cwd, { timeout }) {
        timeouts[command] = timeout;
        if (command === "short") throw new Error(`timeout:${timeout}`);
        return { exitCode: 0 };
      },
    } });
    let result = "";
    const modelRuntime = await fakeRuntime(home, (call) => {
      if (call.lastRole === "user") return { calls: [
        { tool: "bash", args: { command: "default" } },
        { tool: "codemode", args: { code: 'return await tools.bash({ command: "long", timeout: 90 });' } },
        { tool: "bash", args: { command: "short", timeout: 2 } },
      ] };
      result = call.lastText;
      return { text: "done" };
    });
    const { session } = await openSession({
      config, modelRuntime, settings: () => SettingsManager.inMemory(), log: () => {}, tools: [bash] as ToolDefinition[], extensions: [],
    }, "Test", SessionManager.inMemory(home));
    t.after(() => session.dispose());
    await session.prompt("Run the commands");
    await t.test("only a configured limit supplies missing timeouts and caps longer ones, including in codemode", () => {
      assert.deepEqual(timeouts, { default: limit ? 37 : undefined, long: limit ? 37 : 90, short: 2 });
    });
    await t.test("only a configured limit adds job advice to Pi's actual timeout", () => {
      if (limit) assert.match(result, /Command timed out after 2 seconds[\s\S]*job_start/);
      else assert.equal(result, "Command timed out after 2 seconds");
    });
  });
}
