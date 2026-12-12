import assert from "node:assert/strict";
import { once } from "node:events";
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

import { makeRenderer, renderDrawing } from "../src/render.ts";

// Run against the HTTP wire, but never a real sd-webui or a GPU.
test("txt2img and img2img preserve the committed rendering settings and restore overrides in each request", async (t) => {
  const requests: { path: string; body: Record<string, unknown> }[] = [];
  const fake = createServer(async (request, response) => {
    const chunks: Buffer[] = [];
    for await (const chunk of request) chunks.push(chunk as Buffer);
    requests.push({ path: request.url!, body: JSON.parse(Buffer.concat(chunks).toString()) });
    response.setHeader("content-type", "application/json");
    response.end(JSON.stringify({ images: [Buffer.from("a stand-in image").toString("base64")] }));
  });
  fake.listen(0, "127.0.0.1");
  t.after(() => fake.close());
  await once(fake, "listening");
  const address = fake.address();
  assert.ok(address && typeof address !== "string");
  const result = await renderDrawing({
    body: "example body", params: Buffer.from(`steps: 28
cfg_scale: 4.5
sampler: Euler
scheduler: Simple
negative_prompt: unwanted
alwayson_scripts: {example: {args: [1]}}
override_settings: {sd_model_checkpoint: example}
override_settings_restore_afterwards: false
`),
    kind: "stock", outfit: { id: "coat", name: "Coat", prompt: "example coat", by: "self" },
    pose: { prompt: "running away", shape: "square", faceless: true, full_only: true },
    source: { figure: "figure", outfit: "outfit", pose: "pose", face: null },
  }, { url: `http://127.0.0.1:${address.port}`, token: "surrogate" }, async () => ({ webp: "transparency" }), AbortSignal.timeout(5000));
  assert.deepEqual(result, { frames: { full_only: true, images: { full: "transparency" } } });
  assert.deepEqual(requests.map(({ path }) => path), ["/sdapi/v1/txt2img", "/sdapi/v1/img2img"]);
  for (const { body } of requests) {
    assert.equal(body.override_settings_restore_afterwards, true);
    assert.deepEqual(body.override_settings, { sd_model_checkpoint: "example" });
    assert.deepEqual(body.alwayson_scripts, { example: { args: [1] } });
    assert.equal(body.steps, 28);
    assert.equal(body.cfg_scale, 4.5);
    assert.equal(body.sampler_name, "Euler");
    assert.equal(body.prompt, "example body, example coat, running away, full body, solo, simple background, grey background");
  }
  assert.deepEqual(requests.map(({ body }) => [body.width, body.height]), [[1024, 1024], [1536, 1536]]);
});

test("drawer startup leaves files outside HOME alone even if its cache was redirected there", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "drawer-cache-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const home = join(root, "home");
  const memory = join(root, "memory");
  const scratch = join(memory, "penelope", "drawer", "scratch");
  await mkdir(home);
  await mkdir(scratch, { recursive: true });
  const note = join(scratch, "note.md");
  await writeFile(note, "Keep this note.");
  await symlink(memory, join(home, ".cache"));

  await assert.rejects(makeRenderer(home, { url: "https://draw.example.com" }));
  assert.equal(await readFile(note, "utf8"), "Keep this note.");
});
