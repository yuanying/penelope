import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { generateKeyPairSync, sign } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { it, type TestContext } from "node:test";

import { startBackend } from "../src/app.ts";
import { loadConfig } from "../src/config.ts";
import { close, listenTcp, sendJson } from "../src/http.ts";
import { ask, tempDir } from "./support.ts";

const gifts = "/gifts/outfits";
const draft = { name: "Blue coat", prompt: "blue coat," };
const legacy = "wearing: knit\noutfits:\n  - id: knit\n    name: Knit\n    prompt: white knit,\n";
const now = Date.parse("2026-08-04T12:00:00Z");
const issuer = "https://auth.example.com";
const audience = "recipient.example.com";
const sandboxAuth = { authorization: "Bearer sandbox-test" };

async function setup(t: TestContext, { enabled = true, figure = true, dirty = false, keysAvailable = true, empty = false } = {}) {
  const dir = tempDir(t);
  const memory = join(dir, "memory");
  const wardrobe = join(memory, "avatar/wardrobe.yaml");
  const web = join(dir, "web");
  mkdirSync(join(web, "gifts"), { recursive: true });
  writeFileSync(join(web, "gifts/outfits"), "A static file, not a gift response.");
  if (figure) {
    mkdirSync(join(memory, "avatar"), { recursive: true });
    writeFileSync(join(memory, "avatar/appearance.yaml"), "base: brown hair,\n");
    const outfits = empty ? "wearing: null\noutfits: []\n" : legacy;
    writeFileSync(wardrobe, outfits);
    const git = (...args: string[]) => execFileSync("git", ["-c", "user.name=Test", "-c", "user.email=test@example.com", "-c", "commit.gpgsign=false", "-c", "core.hooksPath=/dev/null", ...args], { cwd: memory });
    git("init", "-q");
    git("add", "avatar");
    git("commit", "-qm", "Test avatar");
    if (dirty) writeFileSync(wardrobe, `${outfits}# draft\n`);
  }
  const { publicKey, privateKey } = generateKeyPairSync("ed25519");
  const jwks = await listenTcp(async (_req, res) => {
    if (keysAvailable) sendJson(res, 200, { keys: [{ ...publicKey.export({ format: "jwk" }), kid: "test" }] });
    else sendJson(res, 503, { error: "unavailable" });
  }, "127.0.0.1", 0);
  t.after(() => close(jwks));
  const assertion = (name: string) => {
    const encode = (value: object) => Buffer.from(JSON.stringify(value)).toString("base64url");
    const data = `${encode({ alg: "EdDSA", typ: "gated-assertion+jwt", kid: "test" })}.${encode({ iss: issuer, aud: audience, sub: `system:serviceaccount:agents:${name}`, iat: now / 1000, exp: now / 1000 + 60 })}`;
    return { "gated-assertion": `${data}.${sign(null, Buffer.from(data), privateKey).toString("base64url")}` };
  };
  const config = loadConfig({
    PENELOPE_DATABASE: join(dir, "backend.sqlite"),
    PENELOPE_MEMORY_DIR: memory,
    PENELOPE_SOURCES_DIR: join(dir, "sources"),
    PENELOPE_INTAKE_SOCKET: join(dir, "intake.sock"),
    PENELOPE_SANDBOX_SOCKET: join(dir, "sandbox.sock"),
    PENELOPE_SANDBOX_TOKEN_FILE: join(dir, "test-token"),
    PENELOPE_LISTEN: "127.0.0.1:0",
    PENELOPE_WEB_DIR: web,
    PENELOPE_TIME_ZONE: "UTC",
    PENELOPE_PUBLIC_URL: `https://${audience}`,
    PENELOPE_A2A_SENDERS: "agents/requester",
    PENELOPE_A2A_AUTH: "gated-assertion",
    PENELOPE_A2A_GATED_ISSUER: issuer,
    PENELOPE_A2A_GATED_JWKS_URL: `http://127.0.0.1:${(jwks.address() as { port: number }).port}`,
    ...(enabled ? { PENELOPE_WARDROBE_GIFT_SENDERS: "agents/giver" } : {}),
  }, () => "sandbox-test");
  const { port, close: stop } = await startBackend(config, { now: () => now, log: () => {} });
  t.after(stop);
  return { target: { port }, sandbox: { socketPath: config.sandboxSocket }, intake: { socketPath: config.intakeSocket },
    sources: join(config.sourcesDir, "wardrobe"), wardrobe, assertion };
}

it("keeps a closed gift endpoint out of the Web UI for every method", async (t) => {
  const { target, assertion } = await setup(t, { enabled: false, figure: false });
  for (const method of ["GET", "POST", "PUT"]) {
    const answer = await ask(target, gifts, { method, headers: assertion("requester") });
    assert.equal(answer.status, 404);
    assert.deepEqual(answer.json(), { error: "not-found" });
  }
});

it("refuses both gift operations without revealing whether a figure exists", async (t) => {
  const { target, assertion } = await setup(t, { figure: false });
  for (const headers of [assertion("requester"), { "gated-assertion": "invalid" }]) {
    for (const method of ["GET", "POST"]) {
      const answer = await ask(target, gifts, { method, headers });
      assert.equal(answer.status, 401);
      assert.deepEqual(answer.json(), { error: "unauthorized" });
      assert.equal(answer.headers.connection, "close");
    }
  }
  assert.equal((await ask(target, gifts, { method: "PUT" })).status, 405);
  const answer = await ask(target, gifts, { headers: assertion("giver") });
  assert.equal(answer.status, 409);
  assert.deepEqual(answer.json(), { error: "no-figure" });
});

it("returns a retryable refusal without exposing figure state when the sender's key cannot be fetched", async (t) => {
  const { target, assertion } = await setup(t, { figure: false, keysAvailable: false });
  for (const method of ["GET", "POST"]) {
    const answer = await ask(target, gifts, { method, headers: assertion("giver") });
    assert.equal(answer.status, 503);
    assert.equal(answer.headers.connection, "close");
    assert.doesNotMatch(answer.text, /no-figure|keys|gated/);
  }
});

it("does not try to import the wardrobe or read a request body until the sender is allowed", async (t) => {
  const { target, wardrobe, assertion } = await setup(t, { dirty: true });
  assert.equal((await ask(target, gifts, { headers: assertion("giver") })).status, 503);
  writeFileSync(wardrobe, legacy);
  for (const method of ["GET", "POST"]) {
    const refused = await ask(target, gifts, { method, headers: assertion("requester"),
      ...(method === "POST" ? { json: { ...draft, prompt: "x".repeat(9 * 1024) } } : {}) });
    assert.equal(refused.status, 401);
    assert.equal(readFileSync(wardrobe, "utf8"), legacy);
  }
  const answer = await ask(target, gifts, { headers: assertion("giver") });
  assert.equal(answer.status, 200);
  assert.deepEqual(answer.json(), { wearing: "knit", outfits: [{ id: "knit", name: "Knit", prompt: "white knit,", by: "self" }] });
  assert.equal(existsSync(wardrobe), false);
});

it("returns 413 for an oversized chunked gift body instead of dropping the connection without a reply", async (t) => {
  const { target, assertion } = await setup(t);
  const answer = await ask(target, gifts, { headers: { ...assertion("giver"), "transfer-encoding": "chunked" }, json: { ...draft, prompt: "x".repeat(9 * 1024) } });
  assert.equal(answer.status, 413);
  assert.equal(answer.headers.connection, "close");
});

it("adds a gift without changing the worn outfit and includes only outfit metadata in uncached reads", async (t) => {
  const { target, assertion } = await setup(t);
  const headers = assertion("giver");
  const added = await ask(target, gifts, { headers, json: draft });
  assert.equal(added.status, 201);
  assert.deepEqual(added.json(), { id: "outfit-1", name: draft.name });
  const list = await ask(target, gifts, { headers });
  assert.equal(list.headers["cache-control"], "no-store");
  assert.deepEqual(list.json(), { wearing: "knit", outfits: [
    { id: "knit", name: "Knit", prompt: "white knit,", by: "self" },
    { id: "outfit-1", ...draft, by: "gift", from: "giver" },
  ] });
});

it("does not put on the first outfit when it arrives as a gift", async (t) => {
  const { target, assertion } = await setup(t, { empty: true });
  const headers = assertion("giver");
  assert.equal((await ask(target, gifts, { headers, json: draft })).status, 201);
  const list = await ask(target, gifts, { headers });
  assert.equal(list.status, 200);
  const { wearing, outfits } = list.json();
  assert.equal(outfits.length, 1);
  assert.equal(wearing, null);
});

it("waits for other turn input and announces only a newly added gift, not reads or retries", async (t) => {
  const { target, assertion, sandbox, intake } = await setup(t);
  const headers = assertion("giver");
  assert.equal((await ask(target, gifts, { headers, json: draft })).status, 201);
  const retry = await ask(target, gifts, { headers, json: { ...draft, id: "knit", name: "Different name" } });
  assert.equal(retry.status, 200);
  assert.deepEqual(retry.json(), { id: "outfit-1", name: draft.name });
  assert.equal((await ask(target, gifts, { headers })).status, 200);
  const events = "/v1/events?agent=main";
  assert.deepEqual((await ask(sandbox, events, { headers: sandboxAuth })).json().events, []);
  assert.equal((await ask(intake, "/v1/events", { json: { source: "test", id: "1", occurred_at: new Date(now).toISOString(), summary: "New input", delivery: "now", payload: {} } })).status, 202);
  const delivered = (await ask(sandbox, events, { headers: sandboxAuth })).json().events;
  assert.deepEqual(delivered.map((event: { source: string }) => event.source).sort(), ["test", "wardrobe"]);
  const gift = delivered.find((event: { source: string }) => event.source === "wardrobe");
  const written = JSON.parse(readFileSync(gift.appended.path, "utf8"));
  assert.equal(written.stream, "giver");
  assert.deepEqual(written.payload, { kind: "outfit_added", outfit: { id: "outfit-1", ...draft }, from: "giver" });
});

it("keeps a gift received during a pause without carrying its announcement into the resumed turn", async (t) => {
  const { target, assertion, sandbox, intake } = await setup(t);
  const headers = assertion("giver");
  assert.equal((await ask(intake, "/v1/pause", { method: "PUT", json: { paused: true } })).status, 204);
  const added = await ask(target, gifts, { headers, json: draft });
  assert.equal(added.status, 201);
  const list = await ask(target, gifts, { headers });
  assert.ok(list.json().outfits.some(({ name }: { name: string }) => name === draft.name));
  assert.equal((await ask(intake, "/v1/pause", { method: "PUT", json: { paused: false } })).status, 204);
  const { events } = (await ask(sandbox, "/v1/events?agent=main", { headers: sandboxAuth })).json();
  assert.deepEqual(events.map((event: { source: string }) => event.source), ["resume"]);
});

it("keeps the outfit out of the wardrobe if its event cannot be written", async (t) => {
  const { target, assertion, sources } = await setup(t);
  const headers = assertion("giver");
  writeFileSync(sources, "blocked");
  const failed = await ask(target, gifts, { headers, json: draft });
  assert.equal(failed.status, 503);
  assert.doesNotMatch(failed.text, /blocked|ENOTDIR/);
  assert.deepEqual((await ask(target, gifts, { headers })).json().outfits.map(({ id }: { id: string }) => id), ["knit"]);
  rmSync(sources);
  assert.equal((await ask(target, gifts, { headers, json: draft })).status, 201);
});
