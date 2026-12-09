import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, unlinkSync, writeFileSync } from "node:fs";
import type { AddressInfo } from "node:net";
import path from "node:path";
import { it, type TestContext } from "node:test";

import { outfits, poses } from "@penelope/avatar/wardrobe-format";
import { WARDROBE_NAME_MAX, WARDROBE_NAMED_POSES_MAX, WARDROBE_OUTFITS_MAX, WARDROBE_POSES_MAX } from "@penelope/contract";

import { Drawer } from "../src/drawer.ts";
import { close, HttpError, listenTcp } from "../src/http.ts";
import { type Author, Memory } from "../src/memory.ts";
import { outfitChanges } from "../src/outfit-changes.ts";
import { Wardrobe } from "../src/wardrobe.ts";
import { wardrobeSandbox, wardrobeUi } from "../src/wardrobe-api.ts";
import { legacyWardrobe } from "../src/wardrobe-format.ts";
import { ask, tempDir } from "./support.ts";

const avatarFixtures = path.resolve(import.meta.dirname, "../../../assets/avatars");
const shippedAvatars = ["aki", "myao", "natsumi", "penelope", "sayaka"];

it("loads every shipped outfit and pose without dropping entries or disabling the photo view", () => {
  for (const avatar of shippedAvatars) {
    const file = `${avatar}/wardrobe.yaml`;
    const list = outfits(readFileSync(path.join(avatarFixtures, file)));
    assert.ok(list, file);
    assert.deepEqual(list.problems, [], file);
    assert.ok(list.items.length <= WARDROBE_OUTFITS_MAX, file);
  }
  const list = poses(readFileSync(path.join(avatarFixtures, "poses.yaml")));
  assert.ok(list, "poses.yaml");
  assert.deepEqual(list.problems, [], "poses.yaml");
  assert.ok(list.items.length <= WARDROBE_POSES_MAX, "poses.yaml");
  assert.ok(list.items.filter((pose) => pose.named).length <= WARDROBE_NAMED_POSES_MAX, "poses.yaml: named poses");
});

it("preserves the body, examples and original outfit across the five legacy appearances", () => {
  for (const tag of shippedAvatars) {
    const appearance = readFileSync(path.join(avatarFixtures, tag, "appearance.yaml"), "utf8");
    const original = /^outfit: "(.+)"$/m.exec(appearance)?.[1];
    const tags = original ?? outfits(readFileSync(path.join(avatarFixtures, tag, "wardrobe.yaml")))?.items[0]?.prompt;
    assert.ok(tags, tag);
    const legacy = original === undefined ? `${appearance}\noutfit: ${JSON.stringify(tags)}\n` : appearance;
    const migrated = legacyWardrobe(Buffer.from(legacy));
    assert.equal(migrated.appearance.toString(), legacy.replace(/^outfit(?:Name)?: [^\r\n]*\n/gm, ""), tag);
    assert.equal(outfits(migrated.wardrobe)?.items[0]?.prompt, tags, tag);
  }
});

async function setup(t: TestContext, files: Record<string, string | Buffer>, owner?: Author) {
  const dir = tempDir(t);
  for (const [file, bytes] of Object.entries({ "appearance.yaml": "body: example\n", ...files })) {
    const target = path.join(dir, "avatar", file);
    mkdirSync(path.dirname(target), { recursive: true });
    writeFileSync(target, bytes);
  }
  const memory = new Memory(dir, { name: "Fixture", email: "fixture@example.com" });
  await memory.commit({ agent: "main", turnId: "initial" });
  const git = (...args: string[]) => execFileSync("git", args, { cwd: dir, encoding: "utf8" });
  const wardrobe = new Wardrobe(memory, dir, owner, () => {});
  await wardrobe.refresh();
  memory.afterCommit(async () => { await wardrobe.refresh(); });
  return { dir, git, wardrobe };
}

it("migrates an outfit whose legacy name exceeds the code-point limit", async (t) => {
  const shortened = `${"x".repeat(WARDROBE_NAME_MAX - 1)}🧥`;
  const { git, wardrobe } = await setup(t, { "appearance.yaml": `body: example\noutfit: red coat\noutfitName: ${shortened} for winter\n` });
  await wardrobe.migrate([]);
  assert.equal(git("log", "-1", "--format=format:%B"), "Avatar: wardrobe\n");
  assert.deepEqual(wardrobe.status().outfit, { id: "outfit-1", name: shortened });
});

it("rolls back a failed migration, so it can retry without losing the old outfit", async (t) => {
  const appearance = "body: example\noutfit: red coat\noutfitName: Coat\n";
  const { dir, git, wardrobe } = await setup(t, { "appearance.yaml": appearance });
  const locked = path.join(dir, ".git/index.lock");
  writeFileSync(locked, "");
  await wardrobe.migrate([]);
  assert.equal(wardrobe.status().outfit, null);
  assert.equal(readFileSync(path.join(dir, "avatar/appearance.yaml"), "utf8"), appearance);
  assert.equal(git("--no-optional-locks", "status", "--porcelain"), "");
  unlinkSync(locked);
  await wardrobe.migrate([]);
  assert.deepEqual(wardrobe.status().outfit, { id: "outfit-1", name: "Coat" });
});

for (const [label, outfit] of [["blank", " \\n "], ["too long", "x".repeat(1001)]]) {
  it(`keeps the old appearance intact when the normalized outfit is ${label}`, async (t) => {
    const appearance = `body: example\noutfit: "${outfit}"\noutfitName: Coat\n`;
    const { dir, git, wardrobe } = await setup(t, { "appearance.yaml": appearance });
    const head = git("rev-parse", "HEAD");
    await wardrobe.migrate([]);
    assert.equal(git("rev-parse", "HEAD"), head);
    assert.equal(readFileSync(path.join(dir, "avatar/appearance.yaml"), "utf8"), appearance);
    assert.equal(git("status", "--porcelain"), "");
  });
}

const twoOutfits = "wearing: coat\noutfits:\n  - {id: coat, name: Red coat, prompt: red coat}\n  - {id: knit, name: Knit, prompt: white knit}\n";
it("marks the outfit change commit as the main agent's operation", async (t) => {
  const { git, wardrobe } = await setup(t, { "wardrobe.yaml": twoOutfits });
  await wardrobe.wear("knit");
  assert.equal(git("log", "-1", "--format=format:%B"), "Wardrobe: wear\n\nAgent: main\n");
});

it("marks the owner's pose commit with its subject alone", async (t) => {
  const { git, wardrobe } = await setup(t, {}, { name: "Owner", email: "owner@example.com" });
  await wardrobe.addPose({ id: "wave", name: "Wave", prompt: "waving" }, "owner");
  assert.equal(git("log", "-1", "--format=format:%B"), "Owner: add pose\n");
});

const namedPose = "poses:\n  - {id: wave, name: Wave, prompt: wave, named: true}\n";
const opaqueWebp = "UklGRjwAAABXRUJQVlA4IDAAAADQAQCdASoCAAIAAgA0JaACdLoB+AADsAD+8MQL/yC5YXXI1/8gP+QH/ID/+PIAAAA=";
const opaqueLosslessWebp = "UklGRhwAAABXRUJQVlA4TA8AAAAvAUAAAAcQ/Y/+ByKi/wEA";
const transparentWebp = "UklGRh4AAABXRUJQVlA4TBIAAAAvAUAAEA8wLDEW8x84JiCi/xE=";

function baseAvatars(t: TestContext, yaml?: string): string {
  const root = tempDir(t);
  const avatar = path.join(root, "iris");
  mkdirSync(avatar);
  writeFileSync(path.join(avatar, "avatar.json"), "{}");
  if (yaml !== undefined) writeFileSync(path.join(avatar, "wardrobe.yaml"), yaml);
  return root;
}

it("appends the chosen avatar's clothes after the legacy outfit without changing what is worn", async (t) => {
  const { wardrobe } = await setup(t, { "appearance.yaml": "body: example\noutfit: old suit\n" });
  const defaults = baseAvatars(t, twoOutfits);
  await wardrobe.migrate([defaults], "iris");
  const { wearing, outfits } = wardrobe.list();
  assert.equal(wearing, "outfit-1");
  assert.deepEqual(outfits.map(({ id }) => id), ["outfit-1", "coat", "knit"]);
});

it("skips default outfits that reuse the migrated outfit's ID or tags", async (t) => {
  const { wardrobe } = await setup(t, { "appearance.yaml": "body: example\noutfit: red coat\n" });
  const defaults = baseAvatars(t, `${twoOutfits}  - {id: outfit-1, name: Suit, prompt: black suit}\n`);
  await wardrobe.migrate([defaults], "iris");
  assert.deepEqual(wardrobe.list().outfits.map(({ id, prompt }) => [id, prompt]), [["outfit-1", "red coat"], ["knit", "white knit"]]);
});

it("leaves room for the legacy outfit when the default wardrobe is full", async (t) => {
  const { wardrobe } = await setup(t, { "appearance.yaml": "body: example\noutfit: old suit\n" });
  const defaults = baseAvatars(t, "wearing: coat-1\noutfits:\n" + Array.from({ length: WARDROBE_OUTFITS_MAX }, (_, i) =>
    `  - {id: coat-${i + 1}, name: Coat ${i + 1}, prompt: red coat ${i + 1}}\n`).join(""));
  await wardrobe.migrate([defaults], "iris");
  assert.equal(wardrobe.list().outfits.length, WARDROBE_OUTFITS_MAX);
  assert.equal(wardrobe.list().outfits.at(-1)?.id, `coat-${WARDROBE_OUTFITS_MAX - 1}`);
});

for (const [label, yaml] of [["missing", undefined], ["unreadable", "[not valid YAML"]] as const) {
  it(`still migrates the original outfit when the chosen avatar's wardrobe is ${label}`, async (t) => {
    const { wardrobe } = await setup(t, { "appearance.yaml": "body: example\noutfit: old suit\n" });
    await wardrobe.migrate([baseAvatars(t, yaml)], "iris");
    assert.deepEqual(wardrobe.list().outfits, [{ id: "outfit-1", name: "outfit-1", prompt: "old suit", sample: false }]);
  });
}

it("leaves a confirmed wardrobe in place when it starts alongside obsolete appearance fields", async (t) => {
  const appearance = "body: example\noutfit: old suit\noutfitName: Suit\n";
  const { dir, git, wardrobe } = await setup(t, { "appearance.yaml": appearance, "wardrobe.yaml": twoOutfits });
  const defaults = baseAvatars(t, "wearing: suit\noutfits:\n  - {id: suit, name: Suit, prompt: black suit}\n");
  const head = git("rev-parse", "HEAD");
  await wardrobe.migrate([defaults], "iris");
  assert.equal(git("rev-parse", "HEAD"), head);
  assert.equal(readFileSync(path.join(dir, "avatar/appearance.yaml"), "utf8"), appearance);
  assert.deepEqual(wardrobe.status().outfit, { id: "coat", name: "Red coat" });
});

it("accepts an opaque outfit sample through PUT", async (t) => {
  const { dir, wardrobe } = await setup(t, { "wardrobe.yaml": twoOutfits });
  const drawer = new Drawer(dir, wardrobe, () => null, Date.now);
  t.after(() => drawer.close());
  const server = await listenTcp((req, res) => wardrobeSandbox({ wardrobe, drawer }, new URL(req.url!, "http://localhost"), req, res, 4096), "127.0.0.1", 0);
  t.after(() => close(server));
  const result = await ask({ port: (server.address() as AddressInfo).port }, "/v1/wardrobe/samples/outfits/coat", {
    method: "PUT", json: { agent: "main", data: opaqueWebp },
  });
  assert.equal(result.status, 204);
  const hash = wardrobe.status().wardrobe_view?.outfit_sample;
  assert.ok(hash);
  assert.deepEqual(await wardrobe.sample(hash), Buffer.from(opaqueWebp, "base64"));
});

it("returns 405 for unsupported methods on known sandbox wardrobe routes", async (t) => {
  const { dir, wardrobe } = await setup(t, {});
  const drawer = new Drawer(dir, wardrobe, () => null, Date.now);
  t.after(() => drawer.close());
  const server = await listenTcp((req, res) => wardrobeSandbox({ wardrobe, drawer }, new URL(req.url!, "http://localhost"), req, res, 4096), "127.0.0.1", 0);
  t.after(() => close(server));
  const target = { port: (server.address() as AddressInfo).port };
  for (const pathname of ["/v1/wardrobe", "/v1/wardrobe/samples/outfits/coat", "/v1/drawer/trials/example"]) {
    assert.equal((await ask(target, pathname, { method: "PATCH" })).status, 405, pathname);
  }
});

it("serves the sample for a pose named trials without routing it to a trial", async (t) => {
  const image = Buffer.from(transparentWebp, "base64");
  const { dir, wardrobe } = await setup(t, {
    "wardrobe.yaml": twoOutfits, "poses.yaml": namedPose.replace("id: wave", "id: trials"), "poses/trials.webp": image,
  });
  const drawer = new Drawer(dir, wardrobe, () => null, Date.now);
  t.after(() => drawer.close());
  const server = await listenTcp((req, res) => wardrobeUi({ wardrobe, drawer }, new URL(req.url!, "http://localhost"), req, res, 4096), "127.0.0.1", 0);
  t.after(() => close(server));
  const result = await ask({ port: (server.address() as AddressInfo).port }, "/api/poses/trials/sample");
  assert.equal(result.status, 200);
  assert.deepEqual(result.body, image);
});

it("lists and serves a committed opaque pose sample", async (t) => {
  const image = Buffer.from(opaqueWebp, "base64");
  const { wardrobe } = await setup(t, { "wardrobe.yaml": twoOutfits, "poses.yaml": namedPose, "poses/wave.webp": image });
  assert.equal(wardrobe.poses().poses[0]?.sample, true);
  assert.deepEqual(await wardrobe.poseSample("wave"), image);
  const hash = wardrobe.status().wardrobe_view?.named_poses[0]?.sample;
  assert.ok(hash);
  assert.deepEqual(await wardrobe.sample(hash), image);
});

it("does not advertise a committed sample with only a WebP signature", async (t) => {
  const { wardrobe } = await setup(t, { "wardrobe.yaml": twoOutfits, "poses.yaml": namedPose, "poses/wave.webp": Buffer.from("RIFF\0\0\0\0WEBP") });
  assert.equal(await wardrobe.poseSample("wave"), undefined);
  assert.equal(wardrobe.status().wardrobe_view?.named_poses[0]?.sample, undefined);
  assert.equal(wardrobe.poses().poses[0]?.sample, false);
});

it("stops serving a catalog sample when the outfit is removed", async (t) => {
  const image = Buffer.from(transparentWebp, "base64");
  const { wardrobe } = await setup(t, { "wardrobe.yaml": twoOutfits, "wardrobe/knit.webp": image });
  const hash = wardrobe.catalog()?.outfits.find(({ id }) => id === "knit")?.sample;
  assert.ok(hash);
  assert.deepEqual(await wardrobe.sample(hash), image);
  await wardrobe.remove("outfits", "knit", "self");
  assert.equal(await wardrobe.sample(hash), undefined);
});

it("keeps the upper cursor fixed while paging through later outfit changes", async (t) => {
  const { wardrobe } = await setup(t, { "wardrobe.yaml": twoOutfits });
  const changes = (query: Record<string, string>) => outfitChanges(wardrobe.git, wardrobe.head(), new URLSearchParams(query), Date.now());
  const { through: start } = await changes({});
  for (let i = 0; i < 9; i++) await wardrobe.wear(i % 2 === 0 ? "knit" : "coat");
  const first = await changes({ after: start });
  assert.equal(first.changes.length, 8);
  assert.ok(first.next);
  await wardrobe.wear("coat");
  const second = await changes({ after: first.next, through: first.through });
  assert.deepEqual(second.changes.map(({ outfit }) => outfit.id), ["knit"]);
  assert.equal(second.next, undefined);
});

it("accepts an opaque trial sample alongside a transparent frame", async (t) => {
  const { dir, wardrobe } = await setup(t, { "wardrobe.yaml": twoOutfits });
  const drawer = new Drawer(dir, wardrobe, () => "happy", Date.now);
  t.after(() => drawer.close());
  await drawer.work(undefined, 0);
  const sketch = { prompt: "wave", full_only: true };
  const trial = drawer.request(sketch);
  const { source } = (await drawer.work(undefined, 0)).trials[0]!;
  drawer.report(trial.id, { state: "done", seconds: 1, source, full_only: true, images: { full: transparentWebp }, sample: opaqueLosslessWebp });
  assert.deepEqual(drawer.sample(trial.id, sketch, wardrobe.source()), Buffer.from(opaqueLosslessWebp, "base64"));
});

it("rejects an opaque trial frame even when the sample is valid", async (t) => {
  const { dir, wardrobe } = await setup(t, { "wardrobe.yaml": twoOutfits });
  const drawer = new Drawer(dir, wardrobe, () => "happy", Date.now);
  t.after(() => drawer.close());
  await drawer.work(undefined, 0);
  const trial = drawer.request({ prompt: "wave", full_only: true });
  const { source } = (await drawer.work(undefined, 0)).trials[0]!;
  assert.throws(() => drawer.report(trial.id, {
    state: "done", seconds: 1, source, full_only: true, images: { full: opaqueWebp }, sample: transparentWebp,
  }), (error: unknown) => error instanceof HttpError && error.status === 400);
});

it("does not advance the work revision for a duplicate drawing report", async (t) => {
  const { dir, wardrobe } = await setup(t, { "wardrobe.yaml": twoOutfits });
  const drawer = new Drawer(dir, wardrobe, () => "happy", Date.now);
  t.after(() => drawer.close());
  await drawer.work(undefined, 0);
  const trial = drawer.request({ prompt: "wave" });
  drawer.report(trial.id, { state: "drawing" });
  const { rev } = await drawer.work(undefined, 0);
  drawer.report(trial.id, { state: "drawing" });
  assert.equal((await drawer.work(undefined, 0)).rev, rev);
});

it("keeps the face fixed and rejects a finished trial whose outfit changed before delivery", async (t) => {
  const { dir, wardrobe } = await setup(t, { "wardrobe.yaml": twoOutfits });
  let face: "happy" | "sad" = "happy";
  const drawer = new Drawer(dir, wardrobe, () => face, Date.now);
  t.after(() => drawer.close());
  // Polls without a wait do not need a response stream.
  await drawer.work(undefined, 0);
  const trial = drawer.request({ prompt: "wave", full_only: true });
  face = "sad";
  const order = (await drawer.work(undefined, 0)).trials[0]!;
  assert.equal(order.source.face, "happy");
  await wardrobe.wear("knit");
  assert.throws(() => drawer.report(trial.id, {
    state: "done", seconds: 1, source: order.source, full_only: true, images: { full: transparentWebp }, sample: transparentWebp,
  }), (error: unknown) => error instanceof HttpError && error.status === 409 && error.message === "stale-source");
  assert.equal(drawer.view(trial.id).state, "stale");
});
