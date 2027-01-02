import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";

import { runWardrobe } from "../src/wardrobe.ts";

const listing = ["list", "--of", "helper"];
const gift = ["add", "--to", "helper", "--name", "Blue coat", "--prompt", "blue coat,"];
const outfit = { id: "knit", name: "Knit", prompt: "white knit,", by: "self" };

function connector(t: TestContext) {
  const dir = mkdtempSync(join(tmpdir(), "wardrobe-test-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  writeFileSync(join(dir, "agents.md"), `---
a2a:
  - name: helper
    label: "ヘルパー\\u202e"
    url: https://recipient.example.com/
    token: HELPER_TOKEN
---
`);
  return { PENELOPE_CONNECTORS_DIR: dir, HELPER_TOKEN: "surrogate-test" };
}

test("reads the selected recipient's wardrobe over A2A connector auth without printing unsafe label characters", async (t) => {
  const result = await runWardrobe(listing, connector(t), async (input, init) => {
    assert.equal(String(input), "https://recipient.example.com/gifts/outfits");
    assert.equal(init?.method, "GET");
    assert.equal(new Headers(init?.headers).get("authorization"), "Bearer surrogate-test");
    return Response.json({ wearing: "knit", outfits: [outfit, { id: "coat", name: "Coat", prompt: "blue coat,", by: "gift", from: "giver" }] });
  });
  assert.deepEqual(result, { code: 0, stdout: "Wardrobe of ヘルパー  (helper); * marks the outfit worn now.\n* knit (Knit) [self]: white knit,\n  coat (Coat) [gift from giver]: blue coat,\n", stderr: "" });
});

test("list --agent selects the remote wardrobe just like --of", async (t) => {
  const result = await runWardrobe(["list", "--agent", "helper"], connector(t), async () =>
    Response.json({ wearing: "knit", outfits: [outfit] }));
  assert.equal(result.code, 0, result.stderr);
  assert.match(result.stdout, /Wardrobe of .*\(helper\)/);
});

test("sends one authenticated gift without asking the local backend or setting the worn outfit", async (t) => {
  let calls = 0;
  const result = await runWardrobe(gift, connector(t), async (input, init) => {
    calls++;
    assert.equal(String(input), "https://recipient.example.com/gifts/outfits");
    assert.equal(init?.method, "POST");
    assert.equal(new Headers(init?.headers).get("authorization"), "Bearer surrogate-test");
    assert.deepEqual(JSON.parse(String(init?.body)), { name: "Blue coat", prompt: "blue coat," });
    return Response.json({ id: "coat", name: "Blue coat" }, { status: 201 });
  });
  assert.equal(calls, 1);
  assert.deepEqual(result, { code: 0, stdout: "Gave ヘルパー  (helper) coat (Blue coat).\n", stderr: "" });
});

test("rejects the whole remote list if any item or the wearing reference is invalid", async (t) => {
  const env = connector(t);
  const first = { ...outfit, name: "Do not print this either" };
  for (const second of [
    { ...outfit, id: "coat", prompt: "bad\u202e tags" },
    { ...outfit, id: "coat", from: "giver" },
    { ...outfit, id: "coat", by: "gift", from: "../giver" },
    { ...outfit, id: "coat", by: "gift" },
    { ...outfit, id: "coat", sample: true },
    outfit,
  ]) {
    const result = await runWardrobe(listing, env, async () => Response.json({ wearing: "knit", outfits: [first, second] }));
    assert.deepEqual(result, { code: 1, stdout: "", stderr: "wardrobe: could not read the recipient's wardrobe reply.\n" });
  }
  const result = await runWardrobe(listing, env, async () => Response.json({ wearing: "missing", outfits: [first] }));
  assert.deepEqual(result, { code: 1, stdout: "", stderr: "wardrobe: could not read the recipient's wardrobe reply.\n" });
});

test("does not print a malformed gift reply and tells the sender that retrying is safe", async (t) => {
  const env = connector(t);
  for (const reply of [{ id: "coat", name: "Never show me", unknown: true }, { id: "coat", name: "Never show\nme" }]) {
    const result = await runWardrobe(gift, env, async () => Response.json(reply, { status: 201 }));
    assert.equal(result.code, 1);
    assert.equal(result.stdout, "");
    assert.doesNotMatch(result.stderr, /Never show/);
    assert.match(result.stderr, /could not confirm.*safe to retry/i);
  }
});

test("stops reading a recipient's response at the byte limit", async (t) => {
  let canceled = false;
  const result = await runWardrobe(listing, connector(t), async () => new Response(new ReadableStream({
    pull(controller) { controller.enqueue(new Uint8Array(512 * 1024 + 1)); },
    cancel() { canceled = true; },
  })));
  assert.equal(result.code, 1);
  assert.equal(result.stdout, "");
  assert.equal(canceled, true);
});

test("does not follow the recipient's redirect or retry with another credential", async (t) => {
  const env = connector(t);
  for (const args of [listing, gift]) {
    let calls = 0;
    const result = await runWardrobe(args, env, async (_input, init) => {
      calls++;
      assert.equal(init?.redirect, "manual");
      return new Response(null, { status: 307, headers: { location: "https://other.example.com/" } });
    });
    assert.equal(result.code, 1);
    assert.equal(calls, 1);
  }
});

test("does not contact anyone for an ambiguous destination or for a gift with --wear", async (t) => {
  const env = connector(t);
  writeFileSync(join(env.PENELOPE_CONNECTORS_DIR, "other.md"), "---\na2a:\n  - name: other\n    label: helper\n    url: https://other.example.com/\n    token: HELPER_TOKEN\n---\n");
  let called = false;
  const fetcher: typeof fetch = async () => { called = true; return new Response(); };
  const ambiguous = await runWardrobe(listing, env, fetcher);
  assert.equal(ambiguous.code, 1);
  assert.match(ambiguous.stderr, /Candidates: helper, other/);
  assert.equal((await runWardrobe([...gift, "--wear"], env, fetcher)).code, 2);
  assert.equal(called, false);
});
