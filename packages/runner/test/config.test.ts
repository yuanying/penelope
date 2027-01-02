import assert from "node:assert/strict";
import fs from "node:fs/promises";
import { syncBuiltinESMExports } from "node:module";
import { test } from "node:test";

import { ConfigError, readConfig } from "../src/config.ts";
import { readConnectors } from "../src/connectors.ts";
import { systemPrompt } from "../src/prompts.ts";

const required = {
  HOME: "/home/agent",
  PENELOPE_BACKEND_URL: "https://backend.example.com",
  PENELOPE_BACKEND_TOKEN: "surrogate-example-0002",
  PENELOPE_NAME: "Example",
  PENELOPE_ROLE: "the operator of a Kubernetes cluster",
  PENELOPE_OWNER: "Owner",
};

test("the required settings and the defaults", () => {
  const { connectorsDir: _, ...config } = readConfig(required);
  assert.deepEqual(config, {
    agent: "main",
    backend: { url: "https://backend.example.com", token: "surrogate-example-0002" },
    identity: { name: "Example", role: "the operator of a Kubernetes cluster", owner: "Owner" },
    home: "/home/agent",
    memoryDir: "/memory",
    sourcesDir: "/sources",
    agentDir: "/home/agent/.pi/agent",
    sessionDir: "/home/agent/.pi/agent/sessions/main",
    subAgentDir: "/home/agent/.pi/agent/sessions/agents",
    jobDir: "/home/agent/jobs",
    jobs: { max: 5, maxSeconds: 86400, tailChars: 4000 },
    promptFileMaxBytes: 65536,
    promptLayerTargetBytes: 16384,
    recentMemory: false,
    memoryTidy: false,
    nightCarryDays: 7,
    reviewTopicMaxBytes: 100000,
    imageMaxBytes: 5242880,
    pollWaitSeconds: 30,
    turnFold: true,
    slack: { sources: [], maxChars: 6000 },
    imageSkillsDir: "/opt/penelope/skills",
  });
});

test("without PENELOPE_CONNECTORS_DIR, a connector mounted at the default location appears in the system prompt", async (t) => {
  const mount = "/etc/penelope/connectors";
  const file = `${mount}/example.md`;
  t.mock.method(fs, "readdir", async (path: string) => path === mount ? ["example.md"] : []);
  t.mock.method(fs, "stat", async (path: string) => ({ isFile: () => path === file }));
  t.mock.method(fs, "readFile", async () => "---\nname: example\ndescription: The example API.\nhosts: [api.example.com]\n---\n");
  syncBuiltinESMExports();
  t.after(() => {
    t.mock.restoreAll();
    syncBuiltinESMExports();
  });

  const { connectorsDir, identity, home, memoryDir, sourcesDir } = readConfig(required);
  const connectors = connectorsDir && { dir: connectorsDir, list: (await readConnectors(connectorsDir)).connectors };
  const prompt = systemPrompt(identity, { home, memory: memoryDir, sources: sourcesDir }, [], {
    ...(connectors ? { connectors } : {}),
  });
  assert.match(prompt, /<description>The example API\.<\/description>/);
});

test("the optional settings", () => {
  const config = readConfig({
    ...required,
    PENELOPE_MODEL: "anthropic/claude-opus-5-5",
    PENELOPE_THINKING: "high",
    PENELOPE_MEMORY: "/m",
    PENELOPE_SOURCES: "/s",
    PI_CODING_AGENT_DIR: "/pi",
    PENELOPE_SESSIONS: "/sessions",
    PENELOPE_SUB_AGENTS: "/agents",
    PENELOPE_JOBS: "/jobs",
    PENELOPE_JOBS_MAX: "2",
    PENELOPE_JOB_MAX_SECONDS: "600",
    PENELOPE_JOB_TAIL_CHARS: "100",
    PENELOPE_PROMPT_FILE_MAX_BYTES: "100",
    PENELOPE_POLL_WAIT_SECONDS: "5",
    PENELOPE_IMAGE_MAX_BYTES: "1000",
    PENELOPE_TURN_FOLD: "off",
    PENELOPE_OWNER_SKILLS_DIR: "/skills",
    PENELOPE_CONNECTORS_DIR: "/connectors",
  });
  assert.equal(config.connectorsDir, "/connectors");
  assert.equal(config.turnFold, false);
  assert.equal(config.ownerSkillsDir, "/skills");
  assert.equal(config.imageMaxBytes, 1000);
  assert.deepEqual(config.model, { provider: "anthropic", id: "claude-opus-5-5" });
  assert.equal(config.thinkingLevel, "high");
  assert.equal(config.memoryDir, "/m");
  assert.equal(config.sourcesDir, "/s");
  assert.equal(config.agentDir, "/pi");
  assert.equal(config.sessionDir, "/sessions");
  assert.equal(config.subAgentDir, "/agents");
  assert.equal(config.jobDir, "/jobs");
  assert.deepEqual(config.jobs, { max: 2, maxSeconds: 600, tailChars: 100 });
  assert.equal(config.promptFileMaxBytes, 100);
  assert.equal(config.pollWaitSeconds, 5);
});

test("the sessions follow Pi's directory when only that is given", () => {
  assert.equal(readConfig({ ...required, PI_CODING_AGENT_DIR: "/pi" }).sessionDir, "/pi/sessions/main");
});

test("a missing setting is named", () => {
  const { PENELOPE_BACKEND_TOKEN: _, PENELOPE_OWNER: __, ...rest } = required;
  assert.throws(() => readConfig(rest), (error: unknown) => {
    assert.ok(error instanceof ConfigError);
    assert.match(error.message, /PENELOPE_BACKEND_TOKEN/);
    assert.match(error.message, /PENELOPE_OWNER/);
    return true;
  });
});

test("a model is provider/id", () => {
  assert.throws(() => readConfig({ ...required, PENELOPE_MODEL: "opus" }), ConfigError);
});

test("Claude bridge must be selected in the UI, not as a deployment default", () => {
  for (const setting of ["PENELOPE_MODEL", "PENELOPE_NIGHT_MODEL"]) {
    assert.throws(() => readConfig({ ...required, [setting]: "claude-bridge/claude-opus-5-5" }), {
      name: "ConfigError", message: new RegExp(`${setting}.*Claude bridge`),
    });
  }
});

test("the runner can read a deployment's max thinking level", () => {
  assert.equal(readConfig({ ...required, PENELOPE_THINKING: "max" }).thinkingLevel, "max");
});

test("a thinking level is one Pi knows", () => {
  assert.throws(() => readConfig({ ...required, PENELOPE_THINKING: "very" }), ConfigError);
});

test("the night model and thinking level are read like the daytime ones, and left out without them", () => {
  const night = readConfig({ ...required, PENELOPE_NIGHT_MODEL: "openai/gpt-6", PENELOPE_NIGHT_THINKING: "low" });
  assert.deepEqual(night.nightModel, { provider: "openai", id: "gpt-6" });
  assert.equal(night.nightThinkingLevel, "low");
  assert.equal(readConfig(required).nightModel, undefined);
  assert.equal(readConfig(required).nightThinkingLevel, undefined);
  assert.throws(() => readConfig({ ...required, PENELOPE_NIGHT_MODEL: "gpt-6" }), /PENELOPE_NIGHT_MODEL must be <provider>\/<model>/);
  assert.throws(() => readConfig({ ...required, PENELOPE_NIGHT_THINKING: "very" }), /PENELOPE_NIGHT_THINKING must be one of/);
});

test("numbers are positive integers", () => {
  assert.throws(() => readConfig({ ...required, PENELOPE_PROMPT_FILE_MAX_BYTES: "-1" }), ConfigError);
  assert.throws(() => readConfig({ ...required, PENELOPE_POLL_WAIT_SECONDS: "x" }), ConfigError);
  assert.throws(() => readConfig({ ...required, PENELOPE_JOBS_MAX: "0" }), ConfigError);
  assert.throws(() => readConfig({ ...required, PENELOPE_JOB_MAX_SECONDS: "1h" }), ConfigError);
});

test("the bash limit must be whole positive seconds that Pi can time", () => {
  for (const value of ["0", "-1", "1.5", "bad", "2147484"]) {
    assert.throws(() => readConfig({ ...required, PENELOPE_BASH_TIMEOUT_SECONDS: value }), {
      name: "ConfigError", message: /PENELOPE_BASH_TIMEOUT_SECONDS/,
    });
  }
});

test("recent memory accepts only explicit on or off values", () => {
  assert.equal(readConfig({ ...required, PENELOPE_RECENT_MEMORY: "on" }).recentMemory, true);
  assert.equal(readConfig({ ...required, PENELOPE_RECENT_MEMORY: "off" }).recentMemory, false);
  for (const value of ["", "yes"]) {
    assert.throws(() => readConfig({ ...required, PENELOPE_RECENT_MEMORY: value }), {
      name: "ConfigError", message: /PENELOPE_RECENT_MEMORY/,
    });
  }
});

test("a typo cannot silently disable memory tidying", () => {
  for (const value of ["", "yes"]) {
    assert.throws(() => readConfig({ ...required, PENELOPE_MEMORY_TIDY: value }), ConfigError);
  }
});

test("folding is on or off", () => {
  assert.equal(readConfig({ ...required, PENELOPE_TURN_FOLD: "on" }).turnFold, true);
  assert.throws(() => readConfig({ ...required, PENELOPE_TURN_FOLD: "yes" }), ConfigError);
});

test("the sources drawn with Slack's drawing and the limit of their text", () => {
  // Guards against: a deployment whose Slack source is named otherwise left undrawn, or a limit it cannot set (ADR-0029).
  const config = readConfig({ ...required, PENELOPE_SLACK_SOURCES: "slack, slack-home", PENELOPE_SLACK_MAX_CHARS: "3000" });
  assert.deepEqual(config.slack, { sources: ["slack", "slack-home"], maxChars: 3000 });
  assert.throws(() => readConfig({ ...required, PENELOPE_SLACK_SOURCES: "slack,../x" }), ConfigError);
  assert.throws(() => readConfig({ ...required, PENELOPE_SLACK_MAX_CHARS: "0" }), ConfigError);
});
