import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

import { runWardrobe } from "../src/wardrobe.ts";

const env = { PENELOPE_BACKEND_URL: "https://backend.example.com", PENELOPE_BACKEND_TOKEN: "test-token" };
const noRequest: typeof fetch = async () => assert.fail("must not contact the backend");

test("invalid wardrobe arguments exit 2 before contacting the backend", async () => {
  for (const args of [
    ["wear", "../coat"], ["list", "extra"], ["add", "--name", "coat"],
    ["add", "--name", "coat", "--name", "knit", "--prompt", "white knit"],
    ["pose", "add", "--name", "Wave", "--prompt", "waving", "--faceless", "--moods", "happy"],
  ]) {
    const result = await runWardrobe(args, env, noRequest);
    assert.equal(result.code, 2);
    assert.match(result.stderr, /^Usage: wardrobe [^\n]+\n$/);
  }
});

test("wardrobe list identifies the worn outfit and prints its unchanged drawing tags", async () => {
  const result = await runWardrobe([], env, async (input, init) => {
    assert.equal(String(input), "https://backend.example.com/v1/wardrobe?agent=main");
    assert.equal(init?.method, "GET");
    return Response.json({ wearing: "suit", outfits: [
      { id: "suit", name: "スーツ", prompt: "black business suit,  collared white shirt,", sample: false },
      { id: "knit", name: "ニット", prompt: "white knit,", sample: true },
    ], poses: [] });
  });
  assert.deepEqual(result, { code: 0, stdout: "* suit (スーツ) [no sample]: black business suit,  collared white shirt,\n  knit (ニット) [sample]: white knit,\n", stderr: "" });
});

test("wardrobe add leaves allocation to the backend and reports the accepted ID", async () => {
  const result = await runWardrobe(["add", "--name", "青いコート", "--prompt", "blue coat,", "--wear"], env, async (input, init) => {
    assert.equal(String(input), "https://backend.example.com/v1/wardrobe/outfits");
    assert.equal(init?.method, "POST");
    assert.deepEqual(JSON.parse(String(init.body)), { agent: "main", name: "青いコート", prompt: "blue coat,", wear: true });
    return Response.json({ id: "outfit-3", name: "青いコート", prompt: "blue coat,", sample: false }, { status: 201 });
  });
  assert.equal(result.stdout, "Added and wearing outfit-3 (青いコート).\n");
});

test("wardrobe sends the backend token to the configured HTTP base path", async () => {
  let request: [string, string | null] | undefined;
  await runWardrobe(["pose", "list"], { ...env, PENELOPE_BACKEND_URL: "http://backend.example.com/sandbox/" }, async (input, init) => {
    request = [String(input), new Headers(init?.headers).get("authorization")];
    return Response.json({ wearing: null, outfits: [], poses: [] });
  });
  assert.deepEqual(request, ["http://backend.example.com/sandbox/v1/wardrobe?agent=main", "Bearer test-token"]);
});

test("wardrobe preserves the spacing of flattened drawing tags", async () => {
  const result = await runWardrobe([], env, async () => Response.json({ wearing: null, outfits: [
    { id: "coat", name: "Coat", prompt: "red\t\ncoat\u0085\u2028warm", sample: false },
  ], poses: [] }));
  assert.equal(result.stdout, "  coat (Coat) [no sample]: red  coat  warm\n");
});

test("wardrobe does not take a success status other than the operation's own as done", async () => {
  const result = await runWardrobe(["remove", "coat"], env, async () => Response.json({}, { status: 200 }));
  assert.deepEqual(result, { code: 1, stdout: "", stderr: "wardrobe: HTTP 200\n" });
});

test("wardrobe does not follow the backend's redirects", async () => {
  let redirect: RequestRedirect | undefined;
  await runWardrobe([], env, async (_input, init) => {
    redirect = init?.redirect;
    return Response.json({ wearing: null, outfits: [], poses: [] });
  });
  assert.equal(redirect, "manual");
});

test("wardrobe exits 1 and explains a rejected or unconfirmed change", async () => {
  const rejected = await runWardrobe(["remove", "coat"], env, async () => Response.json({ error: "outfit-worn" }, { status: 409 }));
  assert.deepEqual(rejected, { code: 1, stdout: "", stderr: "wardrobe: HTTP 409: outfit-worn\n" });
  const disconnected = await runWardrobe(["wear", "coat"], env, async () => { throw new Error("disconnected"); });
  assert.equal(disconnected.code, 1);
  assert.equal(disconnected.stdout, "");
  assert.match(disconnected.stderr, /could not confirm/);
});

test("wardrobe check reports unreadable items in the working files without contacting the backend", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "wardrobe-check-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  writeFileSync(join(dir, "wardrobe.yaml"), "wearing: coat\noutfits: [{id: coat, name: Coat, prompt: red coat}, {id: coat, name: Other, prompt: coat}]\n");
  writeFileSync(join(dir, "poses.yaml"), "poses: [{id: wave, name: Wave, prompt: waving, moods: [unknown]}]\n");
  const result = await runWardrobe(["check"], {}, noRequest, dir);
  assert.equal(result.code, 1);
  assert.match(result.stderr, /wardrobe\.yaml: outfits\[2\].*duplicate ID coat/);
  assert.match(result.stderr, /poses\.yaml: poses\[1\].*moods/);
});
