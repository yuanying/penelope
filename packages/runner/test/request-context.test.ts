import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

import { SessionManager, SettingsManager } from "@earendil-works/pi-coding-agent";

import { readConfig } from "../src/config.ts";
import { openSession } from "../src/pi.ts";
import { RequestContexts } from "../src/request-context.ts";
import { formatEvents } from "../src/turn-input.ts";
import { fakeRuntime, MODEL, PROVIDER } from "./fake-model.ts";
import { ui } from "./world.ts";

test("a newer steer keeps its context when joined before an older follow-up", async (t) => {
  const home = await mkdtemp(join(tmpdir(), "request-context-"));
  t.after(() => rm(home, { recursive: true, force: true }));
  const config = readConfig({
    HOME: home, PENELOPE_NAME: "Example", PENELOPE_ROLE: "Operator", PENELOPE_OWNER: "Owner",
    PENELOPE_BACKEND_URL: "https://example.invalid", PENELOPE_BACKEND_TOKEN: "unused", PENELOPE_MODEL: `${PROVIDER}/${MODEL}`,
  });
  const contexts = new RequestContexts();
  let sent = "";
  const modelRuntime = await fakeRuntime(home, (call) => {
    sent = call.lastText;
    return { text: "done" };
  });
  const { session, close } = await openSession({
    config, modelRuntime, settings: () => SettingsManager.inMemory(), log: () => {}, tools: [], extensions: [],
    requestContexts: () => contexts,
  }, "Test", SessionManager.inMemory(home));
  t.after(close);

  const older = [{ ...ui(2, "earlier", "batch"), request_context: { note: "old view" } }];
  const newer = [{ ...ui(3, "later"), request_context: { note: "new view" } }];
  contexts.input(formatEvents(older), older);
  await session.followUp(formatEvents(older));
  contexts.input(formatEvents(newer), newer);
  await session.steer(formatEvents(newer));
  const { steering, followUp } = session.clearQueue();
  await session.prompt([...steering, ...followUp].join("\n\n"));

  assert.match(sent, /<external_context>.*new view/s);
  assert.doesNotMatch(sent, /old view/);
});
