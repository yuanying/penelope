import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";

import { readPromptGuidance } from "../src/model-catalog.ts";

async function modelsPath(t: TestContext): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "runner-model-catalog-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return join(dir, "models.json");
}

test("only models marked true opt in, even in a JSONC catalog", async (t) => {
  const path = await modelsPath(t);
  await writeFile(path, `\uFEFF{
    // Models with the same ID can be configured independently by provider.
    "providers": {
      "example": { "baseUrl": "https://example.com/v1", "models": [
        { "id": "org/marked", "promptGuidance": true, },
        { "id": "off", "promptGuidance": false },
        { "id": "default" },
      ], },
      "other": { "models": [{ "id": "org/marked" }] },
    },
  }`);
  assert.deepEqual(await readPromptGuidance(path), new Set(["example/org/marked"]));
});

test("a repeated model definition can opt out of earlier guidance within its provider", async (t) => {
  const path = await modelsPath(t);
  await writeFile(path, JSON.stringify({
    providers: {
      example: { models: [
        { id: "disabled", promptGuidance: true },
        { id: "unmarked", promptGuidance: true },
        { id: "disabled", promptGuidance: false },
        { id: "unmarked" },
      ] },
      other: { models: [{ id: "disabled", promptGuidance: true }] },
    },
  }));
  assert.deepEqual(await readPromptGuidance(path), new Set(["other/disabled"]));
});

test("a missing model catalog opts no models in", async (t) => {
  assert.deepEqual(await readPromptGuidance(await modelsPath(t)), new Set());
});

test("a non-boolean guidance setting fails catalog loading", async (t) => {
  const path = await modelsPath(t);
  await writeFile(path, JSON.stringify({ providers: { example: { models: [{ id: "a", promptGuidance: "true" }] } } }));
  await assert.rejects(readPromptGuidance(path), /models\.json: .*\.promptGuidance must be a boolean/);
});
