import assert from "node:assert/strict";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";

import { until } from "./fake-backend.ts";
import { acked, ui, world } from "./world.ts";

test("a newer steer keeps its context when joined before an older follow-up and rewritten", async () => {
  const { fake, start, calls, config } = await world();
  const dir = join(config.memoryDir, "extensions");
  await mkdir(dir);
  await writeFile(join(dir, "index.ts"), `
    export default function (pi) {
      const gate = Promise.withResolvers();
      pi.on("input", async ({ text, streamingBehavior }) => {
        if (streamingBehavior) await gate.promise;
        else if (text.includes("later")) return { action: "transform", text: "joined" };
      });
      pi.on("agent_settled", () => gate.resolve());
    }
  `);
  await start(async () => {
    if (calls.length === 1) {
      fake.push({ ...ui(2, "earlier", "batch"), request_context: { note: "old view" } });
      await until(() => fake.polledAfter(2));
      fake.push({ ...ui(3, "later"), request_context: { note: "new view" } });
      await until(() => fake.polledAfter(3));
    }
    return { text: "done" };
  });
  fake.push(ui(1, "start"));
  await until(() => acked(fake).includes(3));

  const sent = calls[1]!.lastText;
  assert.match(sent, /^joined/);
  assert.match(sent, /<external_context>.*new view/s);
  assert.doesNotMatch(sent, /old view/);
});
