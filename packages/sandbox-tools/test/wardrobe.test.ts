import assert from "node:assert/strict";
import { test } from "node:test";

import { runWardrobe } from "../src/wardrobe.ts";

const env = { PENELOPE_BACKEND_URL: "https://backend.example.com", PENELOPE_BACKEND_TOKEN: "test-token" };
const noRequest: typeof fetch = async () => assert.fail("must not contact the backend");

test("wardrobe identifies the bad argument before usage without contacting the backend", async () => {
  for (const [args, hint] of [
    [["edit", "coat"], /option/],
    [["pose", "edit", "wave", "--moods", "any", "--faceless"], /--moods.*--faceless/],
    [["pose", "edit", "wave", "--named", "true"], /--named/],
    [["wear", "../coat"], /id/i], [["check"], /check/], [["show"], /wardrobe list/],
    [["list", "extra"], /extra/], [["list", "--of", "a", "--agent", "b"], /--of.*--agent/],
    [["add", "--name", "coat"], /--prompt/],
    [["add", "--name", "coat", "--name", "knit", "--prompt", "white knit"], /--name/],
    [["pose", "add", "--name", "Wave", "--prompt", "waving", "--faceless", "--moods", "happy"], /--moods.*--faceless/],
  ] as const) {
    const result = await runWardrobe(args, env, noRequest);
    assert.equal(result.code, 2);
    assert.match(result.stderr, /^[^\n]+\nUsage: wardrobe [^\n]+\n$/);
    assert.match(result.stderr.split("\n")[0]!, hint);
  }
});

test("wardrobe list identifies the worn outfit and prints its unchanged drawing tags", async () => {
  const result = await runWardrobe([], env, async (input, init) => {
    assert.equal(String(input), "https://backend.example.com/v1/wardrobe?agent=main");
    assert.equal(init?.method, "GET");
    return Response.json({ wearing: "suit", outfits: [
      { id: "suit", name: "スーツ", prompt: "black business suit,  collared white shirt,", by: "self", sample: false },
      { id: "knit", name: "ニット", prompt: "white knit,", by: "self", sample: true },
    ], poses: [] });
  });
  assert.deepEqual(result, { code: 0, stdout: "* suit (スーツ) [self; no sample]: black business suit,  collared white shirt,\n  knit (ニット) [self; sample]: white knit,\n", stderr: "" });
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

test("wardrobe edit reads first and keeps the outfit's tags when only its name is supplied", async () => {
  const result = await runWardrobe(["edit", "coat", "--name", "Winter coat"], env, async (input, init) => {
    if (init?.method === "GET") {
      assert.equal(String(input), "https://backend.example.com/v1/wardrobe?agent=main");
      return Response.json({ outfits: [{ id: "coat", name: "Coat", prompt: "red coat", sample: true, by: "self" }] });
    }
    assert.equal(init?.method, "PUT");
    assert.equal(String(input), "https://backend.example.com/v1/wardrobe/outfits/coat");
    assert.deepEqual(JSON.parse(String(init?.body)), { agent: "main", name: "Winter coat", prompt: "red coat" });
    return Response.json({ id: "coat", name: "Winter coat", prompt: "red coat", sample: true, by: "self" });
  });
  assert.deepEqual(result, { code: 0, stdout: "Edited coat (Winter coat); kept its sample.\n", stderr: "" });
});

test("wardrobe edit reports why an unavailable wardrobe cannot be edited", async () => {
  const result = await runWardrobe(["edit", "coat", "--name", "Winter coat"], env, async (input, init) => {
    if (init?.method === "GET") return Response.json({ avatar_revision: null, figure_revision: null, wearing: null, outfits: [], poses: [] });
    assert.equal(init?.method, "PUT");
    assert.equal(new URL(String(input)).pathname, "/v1/wardrobe/outfits/coat");
    assert.deepEqual(JSON.parse(String(init?.body)), { agent: "main" });
    return Response.json({ error: "wardrobe-dirty" }, { status: 409 });
  });
  assert.deepEqual(result, { code: 1, stdout: "", stderr: "wardrobe: HTTP 409: wardrobe-dirty\n" });
});

test("wardrobe pose edit can clear an existing restriction and keeps the unspecified fields", async () => {
  const result = await runWardrobe(["pose", "edit", "wave", "--moods", "any", "--named", "no"], env, async (input, init) => {
    const pose = { id: "wave", name: "Wave", prompt: "waving", full_only: true, shape: "square", by: "owner", sample: true };
    if (init?.method === "GET") return Response.json({ poses: [{ ...pose, faceless: true, named: true }] });
    assert.equal(init?.method, "PUT");
    assert.equal(String(input), "https://backend.example.com/v1/wardrobe/poses/wave");
    assert.deepEqual(JSON.parse(String(init?.body)), { agent: "main", name: "Wave", prompt: "waving", full_only: true, shape: "square", named: false });
    return Response.json({ ...pose, named: false, sample: false });
  });
  assert.deepEqual(result, { code: 0, stdout: "Edited wave (Wave); its sample will be redrawn.\n", stderr: "" });
});

test("wardrobe sends the backend token to the configured HTTP base path", async () => {
  let request: [string, string | null] | undefined;
  await runWardrobe(["pose", "list"], { ...env, PENELOPE_BACKEND_URL: "http://backend.example.com/sandbox/" }, async (input, init) => {
    request = [String(input), new Headers(init?.headers).get("authorization")];
    return Response.json({ wearing: null, outfits: [], poses: [] });
  });
  assert.deepEqual(request, ["http://backend.example.com/sandbox/v1/wardrobe?agent=main", "Bearer test-token"]);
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
