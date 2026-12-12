import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import type { AddressInfo } from "node:net";
import path from "node:path";
import { it, type TestContext } from "node:test";

import { digest, outfits, poses } from "@penelope/avatar/wardrobe-format";
import { WARDROBE_NAMED_POSES_MAX, WARDROBE_OUTFITS_MAX, WARDROBE_POSES_MAX } from "@penelope/contract";

import { openDatabase } from "../src/db.ts";
import { Drawer } from "../src/drawer.ts";
import { close, HttpError, listenTcp } from "../src/http.ts";
import { Memory } from "../src/memory.ts";
import { pruneOutfitChanges } from "../src/outfit-changes.ts";
import { Wardrobe } from "../src/wardrobe.ts";
import { wardrobeSandbox, wardrobeUi } from "../src/wardrobe-api.ts";
import { WardrobeStore } from "../src/wardrobe-store.ts";
import { ask, type Ask, tempDir } from "./support.ts";

const avatarFixtures = path.resolve(import.meta.dirname, "../../../assets/avatars");
const shippedAvatars = ["aki", "myao", "natsumi", "penelope", "sayaka"];

it("loads every shipped outfit and pose without dropping entries or disabling the photo view", () => {
  for (const avatar of shippedAvatars) {
    const file = `${avatar}/wardrobe.yaml`;
    const list = outfits(readFileSync(path.join(avatarFixtures, file)));
    assert.ok(list, file);
    assert.deepEqual(list.rejected, [], file);
    assert.ok(list.items.length <= WARDROBE_OUTFITS_MAX, file);
  }
  const list = poses(readFileSync(path.join(avatarFixtures, "poses.yaml")));
  assert.ok(list, "poses.yaml");
  assert.deepEqual(list.rejected, [], "poses.yaml");
  assert.ok(list.items.length <= WARDROBE_POSES_MAX, "poses.yaml");
  assert.ok(list.items.filter((pose) => pose.named).length <= WARDROBE_NAMED_POSES_MAX, "poses.yaml: named poses");
});

type Git = (...args: string[]) => string;

async function setup(t: TestContext, files: Record<string, string | Buffer>, prepare?: (dir: string, git: Git) => void) {
  const dir = tempDir(t);
  const assets = tempDir(t);
  for (const [file, bytes] of Object.entries({ "appearance.yaml": "body: example\n", ...files })) {
    const target = path.join(dir, "avatar", file);
    mkdirSync(path.dirname(target), { recursive: true });
    writeFileSync(target, bytes);
  }
  const author = { name: "Fixture", email: "fixture@example.com" };
  const memory = new Memory(dir, author);
  await memory.commit({ agent: "main", turnId: "initial" });
  const git: Git = (...args) => execFileSync("git", ["-c", "user.name=Fixture", "-c", "user.email=fixture@example.com", ...args], { cwd: dir, encoding: "utf8" }).trimEnd();
  prepare?.(dir, git);
  const db = openDatabase(":memory:");
  t.after(() => db.close());
  let now = 1_800_000_000_000;
  const store = new WardrobeStore(db, assets, () => now, () => {});
  const start = async (writer: Memory) => {
    const wardrobe = new Wardrobe(writer, dir, store, [], () => {});
    await wardrobe.start();
    return wardrobe;
  };
  const wardrobe = await start(memory);
  return { dir, git, wardrobe, assets, db, store, advance: (ms: number) => { now += ms; return now; },
    restart: () => start(new Memory(dir, author)), memory };
}

const twoOutfits = "wearing: coat\noutfits:\n  - {id: coat, name: Red coat, prompt: red coat}\n  - {id: knit, name: Knit, prompt: white knit}\n";

it("keeps operations available after importing even if the deletion commit fails", async (t) => {
  const { dir, git, wardrobe, restart } = await setup(t, { "wardrobe.yaml": twoOutfits }, (dir) => {
    writeFileSync(path.join(dir, ".git/refs/heads/main.lock"), "");
  });
  assert.equal(wardrobe.status().outfit?.id, "coat");
  await wardrobe.wear("knit");
  rmSync(path.join(dir, ".git/refs/heads/main.lock"));
  const reopened = await restart();
  assert.equal(reopened.status().outfit?.id, "knit");
  assert.equal(git("status", "--porcelain"), "");
  assert.equal(existsSync(path.join(dir, "avatar/wardrobe.yaml")), false);
});

it("recovers a restored database from the deletion commit without committing the leftover files again", async (t) => {
  const { dir, git, wardrobe, memory } = await setup(t, { "wardrobe.yaml": twoOutfits, "poses.yaml": "poses: []\n" }, (dir, git) => {
    const parent = git("rev-parse", "HEAD");
    const figure = git("rev-parse", "HEAD:avatar/appearance.yaml");
    const tree = execFileSync("git", ["mktree"], { cwd: dir, encoding: "utf8", input: `100644 blob ${figure}\tappearance.yaml\n` }).trim();
    const root = execFileSync("git", ["mktree"], { cwd: dir, encoding: "utf8", input: `040000 tree ${tree}\tavatar\n` }).trim();
    const move = git("commit-tree", root, "-p", parent, "-m", "Avatar: wardrobe", "-m", "Moved the wardrobe and the poses out of memory");
    git("update-ref", "HEAD", move, parent);
    writeFileSync(path.join(dir, "avatar/poses.yaml"), "poses: []\n# new hand edit\n");
  });
  assert.equal(wardrobe.status().outfit?.id, "coat");
  assert.equal(existsSync(path.join(dir, "avatar/wardrobe.yaml")), false);
  assert.equal(await memory.commit({ agent: "main", turnId: "next" }), "committed");
  assert.equal(git("ls-tree", "-r", "--name-only", "HEAD"), "avatar/appearance.yaml\navatar/poses.yaml");
  assert.match(readFileSync(path.join(dir, "avatar/poses.yaml"), "utf8"), /new hand edit/);
});

it("migrates and clears the tracked wardrobe even with an ignored file in it", async (t) => {
  const { dir, wardrobe, git } = await setup(t, { "wardrobe.yaml": twoOutfits }, (dir) => {
    writeFileSync(path.join(dir, ".git/info/exclude"), "*.swp\n");
    mkdirSync(path.join(dir, "avatar/wardrobe"));
    writeFileSync(path.join(dir, "avatar/wardrobe/coat.swp"), "editor backup");
  });
  assert.equal(wardrobe.list().wearing, "coat");
  assert.equal(git("ls-tree", "--name-only", "HEAD", "avatar/wardrobe.yaml"), "");
  assert.equal(existsSync(path.join(dir, "avatar/wardrobe.yaml")), false);
  assert.equal(readFileSync(path.join(dir, "avatar/wardrobe/coat.swp"), "utf8"), "editor backup");
});

it("clears orphaned legacy samples even when there is no YAML list", async (t) => {
  const { dir, wardrobe, git } = await setup(t, { "wardrobe/orphan.webp": "unused" });
  assert.equal(wardrobe.list().wearing, null);
  assert.equal(existsSync(path.join(dir, "avatar/wardrobe/orphan.webp")), false);
  assert.equal(git("ls-tree", "-r", "--name-only", "HEAD"), "avatar/appearance.yaml");
});

it("does not read or remove wardrobe files placed in memory after the migration", async (t) => {
  const { dir, wardrobe, memory } = await setup(t, { "wardrobe.yaml": twoOutfits });
  const later = twoOutfits.replace("wearing: coat", "wearing: knit");
  const pathname = path.join(dir, "avatar/wardrobe.yaml");
  writeFileSync(pathname, later);
  await memory.commit({ agent: "main", turnId: "new file" });
  assert.equal(wardrobe.status().outfit?.id, "coat");
  assert.equal(readFileSync(pathname, "utf8"), later);
});

it("keeps an unreadable legacy list in memory without exposing a partial wardrobe", async (t) => {
  const { dir, wardrobe } = await setup(t, { "wardrobe.yaml": twoOutfits, "poses.yaml": "[invalid" });
  assert.equal(wardrobe.list().avatar_revision, null);
  await assert.rejects(wardrobe.wear("knit"), { status: 409, message: "wardrobe-unreadable" });
  assert.equal(readFileSync(path.join(dir, "avatar/wardrobe.yaml"), "utf8"), twoOutfits);
});

it("keeps wearing the legacy outfit after replacing newly forbidden characters on import", async (t) => {
  const legacy = twoOutfits.replace("name: Red coat, prompt: red coat", 'name: "Red\\u202Ecoat", prompt: "red\\tcoat"');
  const { wardrobe } = await setup(t, { "wardrobe.yaml": legacy });
  assert.deepEqual(wardrobe.status().outfit, { id: "coat", name: "Red coat" });
  assert.equal(wardrobe.list().outfits.find(({ id }) => id === "coat")?.prompt, "red coat");
});

it("drops an outfit with a legacy-forbidden newline and clears its wearing reference on import", async (t) => {
  const legacy = twoOutfits.replace("name: Red coat", 'name: "Red\\ncoat"');
  const { wardrobe } = await setup(t, { "wardrobe.yaml": legacy });
  assert.equal(wardrobe.list().wearing, null);
  assert.deepEqual(wardrobe.list().outfits.map(({ id }) => id), ["knit"]);
});

it("never reads the old outfit field in appearance", async (t) => {
  const appearance = "body: example\noutfit: old suit\noutfitName: Suit\n";
  const { dir, wardrobe } = await setup(t, { "appearance.yaml": appearance });
  assert.equal(wardrobe.list().wearing, null);
  assert.equal(readFileSync(path.join(dir, "avatar/appearance.yaml"), "utf8"), appearance);
});

it("changes clothes without writing a memory commit", async (t) => {
  const { git, wardrobe } = await setup(t, { "wardrobe.yaml": twoOutfits });
  const head = git("rev-parse", "HEAD");
  await wardrobe.wear("knit");
  assert.equal(wardrobe.status().outfit?.id, "knit");
  assert.equal(git("rev-parse", "HEAD"), head);
});

it("lets the owner add a pose without a configured memory author", async (t) => {
  const { wardrobe } = await setup(t, {});
  await wardrobe.addPose({ id: "wave", name: "Wave", prompt: "waving" }, "owner");
  assert.equal(wardrobe.poses().poses[0]?.by, "owner");
});

const namedPose = "poses:\n  - {id: wave, name: Wave, prompt: wave, named: true}\n";
const opaqueWebp = "UklGRjwAAABXRUJQVlA4IDAAAADQAQCdASoCAAIAAgA0JaACdLoB+AADsAD+8MQL/yC5YXXI1/8gP+QH/ID/+PIAAAA=";
const opaqueLosslessWebp = "UklGRhwAAABXRUJQVlA4TA8AAAAvAUAAAAcQ/Y/+ByKi/wEA";
const transparentWebp = "UklGRh4AAABXRUJQVlA4TBIAAAAvAUAAEA8wLDEW8x84JiCi/xE=";

async function ownerWardrobe(t: TestContext, files: Record<string, string | Buffer> = {}, prepare?: (dir: string, git: Git) => void) {
  const { assets, wardrobe } = await setup(t, files, prepare);
  const drawer = new Drawer(assets, wardrobe, () => "happy", Date.now);
  t.after(() => drawer.close());
  const ports = { wardrobe, drawer };
  const server = await listenTcp((req, res) => {
    const url = new URL(req.url!, "http://localhost");
    return url.pathname.startsWith("/v1/") ? wardrobeSandbox(ports, url, req, res, 4096) : wardrobeUi(ports, url, req, res, 4096);
  }, "127.0.0.1", 0);
  t.after(() => close(server));
  const target = { port: (server.address() as AddressInfo).port };
  return (pathname: string, options?: Ask) => ask(target, pathname, options);
}

it("keeps the first owner-added outfit unworn", async (t) => {
  const request = await ownerWardrobe(t);
  const input = { name: "Raincoat", prompt: "yellow raincoat" };
  const wear = await request("/api/wardrobe/outfits", { json: { ...input, wear: true } });
  assert.equal(wear.status, 400);
  const added = await request("/api/wardrobe/outfits", { json: input });
  assert.equal(added.status, 201);
  const list = await request("/api/wardrobe/outfits");
  assert.deepEqual(list.json(), { wearing: null, outfits: [{ ...input, id: "outfit-1", by: "owner", sample: false }] });
});

it("allows owner deletion of an agent's outfit except the one worn now", async (t) => {
  const request = await ownerWardrobe(t, { "wardrobe.yaml": twoOutfits });
  const worn = await request("/api/wardrobe/outfits/coat", { method: "DELETE" });
  assert.equal(worn.status, 409);
  assert.deepEqual(worn.json(), { error: "outfit-worn" });
  assert.equal((await request("/api/wardrobe/outfits/knit", { method: "DELETE" })).status, 204);
  assert.deepEqual((await request("/api/wardrobe/outfits")).json().outfits.map(({ id }: { id: string }) => id), ["coat"]);
});

it("adopts the finished outfit trial as the sample even with no outfit worn", async (t) => {
  const request = await ownerWardrobe(t);
  const work = "/v1/drawer/work?agent=main";
  const outfit = { prompt: "yellow raincoat" };
  await request(work);
  const queued = await request("/api/trials", { json: { outfit } });
  assert.equal(queued.status, 202);
  const { id } = queued.json();
  const { trials: [order] } = (await request(work)).json();
  assert.equal(order.outfit_prompt, outfit.prompt);
  assert.equal(order.sketch.prompt, "standing, facing viewer, arms at sides");
  assert.equal(order.source.face, "neutral");
  const report = await request(`/v1/drawer/trials/${id}`, { method: "PUT", json: {
    agent: "main", state: "done", seconds: 1, source: order.source, sample: opaqueLosslessWebp,
    full_only: false, images: { full: transparentWebp, knee: transparentWebp, bust: transparentWebp },
  } });
  assert.equal(report.status, 204);
  const changedTags = await request("/api/wardrobe/outfits", { json: { name: "Raincoat", prompt: "blue raincoat", trial: id } });
  assert.equal(changedTags.status, 409);
  assert.deepEqual(changedTags.json(), { error: "stale-trial" });
  const added = await request("/api/wardrobe/outfits", { json: { ...outfit, name: "Raincoat", trial: id } });
  assert.equal(added.status, 201);
  const sample = await request(`/api/wardrobe/outfits/${added.json().id}/sample`);
  assert.equal(sample.status, 200);
  assert.deepEqual(sample.body, Buffer.from(opaqueLosslessWebp, "base64"));
});

it("renames a worn outfit without changing its drawing fingerprint, sample, or wear history", async (t) => {
  const image = Buffer.from(opaqueWebp, "base64");
  const { wardrobe } = await setup(t, { "wardrobe.yaml": twoOutfits, "wardrobe/coat.webp": image });
  const before = wardrobe.status().wardrobe_view!.source.outfits.coat;
  const cursor = wardrobe.changes(new URLSearchParams()).through;

  await wardrobe.editOutfit("coat", { name: "Winter coat", prompt: "red coat" });

  assert.deepEqual(wardrobe.status().outfit, { id: "coat", name: "Winter coat" });
  assert.equal(wardrobe.status().wardrobe_view!.source.outfits.coat, before);
  assert.deepEqual(await wardrobe.itemSample("outfits", "coat"), image);
  assert.deepEqual(wardrobe.changes(new URLSearchParams({ after: cursor })).changes, []);
});

it("editing a gift keeps its ID and sender credit after reopening the wardrobe", async (t) => {
  const { store, restart } = await setup(t, { "wardrobe.yaml": twoOutfits });
  store.insertOutfit({ id: "raincoat", by: "gift", from: "helper", name: "Raincoat", prompt: "yellow raincoat" });
  const wardrobe = await restart();

  await wardrobe.editOutfit("raincoat", { name: "Raincoat", prompt: "green raincoat" });

  assert.deepEqual((await restart()).list().outfits[2], {
    id: "raincoat", by: "gift", from: "helper", name: "Raincoat", prompt: "green raincoat", sample: false,
  });
});

it("changing outfit tags drops the old sample and invalidates its drawing fingerprint", async (t) => {
  const request = await ownerWardrobe(t, {
    "wardrobe.yaml": twoOutfits, "wardrobe/coat.webp": Buffer.from(opaqueWebp, "base64"),
  });
  const item = "/v1/wardrobe/outfits/coat";
  const saved = await request(item, { method: "PUT", json: { agent: "main", name: "Red coat", prompt: "red coat, silver buttons" } });
  assert.equal(saved.status, 200);
  assert.equal(saved.json().sample, false);
  assert.equal((await request("/api/wardrobe/outfits/coat/sample")).status, 404);
  const late = await request("/v1/wardrobe/samples/outfits/coat", {
    method: "PUT", json: { agent: "main", data: opaqueWebp, digest: digest("red coat") },
  });
  assert.equal(late.status, 409);
  assert.deepEqual(late.json(), { error: "stale-source" });
});

it("an unchanged pose edit does not wake the drawer", async (t) => {
  const { wardrobe, assets } = await setup(t, { "poses.yaml": namedPose });
  const drawer = new Drawer(assets, wardrobe, () => null, Date.now);
  t.after(() => drawer.close());
  wardrobe.onChange(() => drawer.changed());
  const { rev } = await drawer.work(undefined, 0);
  await wardrobe.editPose("wave", { name: "Wave", prompt: "wave", named: true });
  assert.equal((await drawer.work(undefined, 0)).rev, rev);
});

it("changing only the named flag keeps a pose's sample", async (t) => {
  const image = Buffer.from(opaqueWebp, "base64");
  const request = await ownerWardrobe(t, { "poses.yaml": namedPose, "poses/wave.webp": image });
  const saved = await request("/api/poses/wave", { method: "PUT", json: { name: "Wave", prompt: "wave", named: false } });
  assert.equal(saved.status, 200);
  assert.deepEqual(saved.json(), { id: "wave", name: "Wave", prompt: "wave", named: false, full_only: false, shape: "portrait", by: "self", sample: true });
  assert.deepEqual((await request("/api/poses/wave/sample")).body, image);
});

it("refuses to make another pose nameable when all named slots are used", async (t) => {
  const { wardrobe } = await setup(t, { "poses.yaml": namedPose });
  for (let n = 1; n < WARDROBE_NAMED_POSES_MAX; n++) {
    await wardrobe.addPose({ name: `Pose ${n}`, prompt: "salute", named: true }, "self");
  }
  const extra = await wardrobe.addPose({ name: "Rest", prompt: "sitting" }, "self");

  await assert.rejects(wardrobe.editPose(extra.id, { name: "Rest", prompt: "sitting", named: true }), { status: 409, message: "full" });
  assert.equal(wardrobe.poses().poses.find((pose) => pose.id === extra.id)?.named, false);
});

it("an outfit edit adopts its finished trial in place of the old sample", async (t) => {
  const request = await ownerWardrobe(t, {
    "wardrobe.yaml": twoOutfits, "wardrobe/coat.webp": Buffer.from(opaqueWebp, "base64"),
  });
  const work = "/v1/drawer/work?agent=main";
  const input = { name: "Red coat", prompt: "red coat, silver buttons" };
  await request(work);
  const queued = await request("/api/trials", { json: { outfit: { prompt: input.prompt } } });
  assert.equal(queued.status, 202);
  const { id } = queued.json();
  const { trials: [order] } = (await request(work)).json();
  assert.equal((await request(`/v1/drawer/trials/${id}`, { method: "PUT", json: {
    agent: "main", state: "done", seconds: 1, source: order.source, sample: opaqueLosslessWebp,
    full_only: false, images: { full: transparentWebp, knee: transparentWebp, bust: transparentWebp },
  } })).status, 204);

  const saved = await request("/api/wardrobe/outfits/coat", { method: "PUT", json: { ...input, trial: id } });
  assert.equal(saved.status, 200);
  assert.deepEqual((await request("/api/wardrobe/outfits/coat/sample")).body, Buffer.from(opaqueLosslessWebp, "base64"));
  assert.equal((await request(`/api/trials/${id}`)).status, 404);
});

it("refuses a trial attached to an outfit edit with unchanged drawing inputs", async (t) => {
  const request = await ownerWardrobe(t, { "wardrobe.yaml": twoOutfits });
  const saved = await request("/api/wardrobe/outfits/coat", { method: "PUT", json: { name: "Winter coat", prompt: "red coat", trial: "old" } });
  assert.equal(saved.status, 400);
  assert.deepEqual(saved.json(), { error: "invalid-request" });
});

it("refuses a trial when the committed drawing settings cannot be read even with a drawer connected", async (t) => {
  const request = await ownerWardrobe(t, {}, (dir, git) => {
    symlinkSync("missing.yaml", path.join(dir, "avatar/sdctl-params.yaml"));
    git("add", "avatar/sdctl-params.yaml");
    git("commit", "-m", "Add unreadable drawing settings");
  });
  await request("/v1/drawer/work?agent=main");
  const queued = await request("/api/trials", { json: { outfit: { prompt: "yellow raincoat" } } });
  assert.equal(queued.status, 409);
  assert.deepEqual(queued.json(), { error: "figure-unreadable" });
});

it("an outfit trial replaces a pending pose trial in the one shared slot", async (t) => {
  const request = await ownerWardrobe(t, { "wardrobe.yaml": twoOutfits });
  await request("/v1/drawer/work?agent=main");
  const pose = await request("/api/trials", { json: { pose: { prompt: "wave" } } });
  assert.equal(pose.status, 202);
  assert.equal((await request("/api/trials", { json: { outfit: { prompt: "yellow raincoat" } } })).status, 202);
  assert.equal((await request(`/api/trials/${pose.json().id}`)).status, 404);
});

it("accepts an opaque outfit sample through PUT", async (t) => {
  const { dir, wardrobe } = await setup(t, { "wardrobe.yaml": twoOutfits });
  const drawer = new Drawer(dir, wardrobe, () => null, Date.now);
  t.after(() => drawer.close());
  const server = await listenTcp((req, res) => wardrobeSandbox({ wardrobe, drawer }, new URL(req.url!, "http://localhost"), req, res, 4096), "127.0.0.1", 0);
  t.after(() => close(server));
  const result = await ask({ port: (server.address() as AddressInfo).port }, "/v1/wardrobe/samples/outfits/coat", {
    method: "PUT", json: { agent: "main", data: opaqueWebp, digest: digest("red coat") },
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
  assert.deepEqual(await wardrobe.itemSample("poses", "wave"), image);
  const hash = wardrobe.status().wardrobe_view?.named_poses[0]?.sample;
  assert.ok(hash);
  assert.deepEqual(await wardrobe.sample(hash), image);
});

it("does not advertise a committed sample with only a WebP signature", async (t) => {
  const { wardrobe } = await setup(t, { "wardrobe.yaml": twoOutfits, "poses.yaml": namedPose, "poses/wave.webp": Buffer.from("RIFF\0\0\0\0WEBP") });
  assert.equal(await wardrobe.itemSample("poses", "wave"), undefined);
  assert.equal(wardrobe.status().wardrobe_view?.named_poses[0]?.sample, undefined);
  assert.equal(wardrobe.poses().poses[0]?.sample, false);
});

it("leaves the previous revision in place when a sample cannot be saved", async (t) => {
  const { assets, wardrobe } = await setup(t, { "wardrobe.yaml": twoOutfits });
  writeFileSync(path.join(assets, "wardrobe"), "not a directory");
  const before = wardrobe.list();
  await assert.rejects(wardrobe.putSample("outfits", "coat", Buffer.from(opaqueWebp, "base64"), digest("red coat")), { status: 500 });
  assert.deepEqual(wardrobe.list(), before);
});

it("rejects a sample drawn for different tags", async (t) => {
  const { wardrobe } = await setup(t, { "wardrobe.yaml": twoOutfits });
  await assert.rejects(wardrobe.putSample("outfits", "coat", Buffer.from(opaqueWebp, "base64"), digest("raincoat")),
    { status: 409, message: "stale-source" });
  assert.equal(wardrobe.list().outfits[0]?.sample, false);
});

it("stops serving a catalog sample when the outfit is removed", async (t) => {
  const image = Buffer.from(transparentWebp, "base64");
  const { wardrobe } = await setup(t, { "wardrobe.yaml": twoOutfits, "wardrobe/knit.webp": image });
  const hash = wardrobe.catalog()?.outfits.find(({ id }) => id === "knit")?.sample;
  assert.ok(hash);
  assert.deepEqual(await wardrobe.sample(hash), image);
  await wardrobe.remove("outfits", "knit");
  assert.equal(await wardrobe.sample(hash), undefined);
});

it("keeps the upper cursor fixed while paging through later outfit changes", async (t) => {
  const { wardrobe } = await setup(t, { "wardrobe.yaml": twoOutfits });
  const changes = (query: Record<string, string>) => wardrobe.changes(new URLSearchParams(query));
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

it("distinguishes a pruned change from no new changes after 24 hours", async (t) => {
  const { wardrobe, db, advance } = await setup(t, { "wardrobe.yaml": twoOutfits });
  const changes = (after?: string) => wardrobe.changes(new URLSearchParams(after ? { after } : {}));
  const before = changes().through;
  await wardrobe.wear("knit");
  const latest = changes().through;
  pruneOutfitChanges(db, advance(24 * 60 * 60 * 1000 + 1));
  assert.throws(() => changes(before), { status: 409, message: "outfit-cursor-lost" });
  assert.deepEqual(changes(latest), { through: latest, changes: [] });
  await wardrobe.wear("coat");
  assert.deepEqual(changes(latest).changes.map(({ outfit }) => outfit.id), ["coat"]);
});

it("accepts an opaque trial sample alongside a transparent frame", async (t) => {
  const { dir, wardrobe } = await setup(t, { "wardrobe.yaml": twoOutfits });
  const drawer = new Drawer(dir, wardrobe, () => "happy", Date.now);
  t.after(() => drawer.close());
  await drawer.work(undefined, 0);
  const sketch = { prompt: "wave", full_only: true };
  const trial = drawer.request({ pose: sketch });
  const { source } = (await drawer.work(undefined, 0)).trials[0]!;
  drawer.report(trial.id, { state: "done", seconds: 1, source, full_only: true, images: { full: transparentWebp }, sample: opaqueLosslessWebp });
  assert.deepEqual(drawer.sample(trial.id, { pose: sketch }), Buffer.from(opaqueLosslessWebp, "base64"));
});

it("rejects an opaque trial frame even when the sample is valid", async (t) => {
  const { dir, wardrobe } = await setup(t, { "wardrobe.yaml": twoOutfits });
  const drawer = new Drawer(dir, wardrobe, () => "happy", Date.now);
  t.after(() => drawer.close());
  await drawer.work(undefined, 0);
  const trial = drawer.request({ pose: { prompt: "wave", full_only: true } });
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
  const trial = drawer.request({ pose: { prompt: "wave" } });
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
  const trial = drawer.request({ pose: { prompt: "wave", full_only: true } });
  face = "sad";
  const order = (await drawer.work(undefined, 0)).trials[0]!;
  assert.equal(order.source.face, "happy");
  await wardrobe.wear("knit");
  assert.throws(() => drawer.report(trial.id, {
    state: "done", seconds: 1, source: order.source, full_only: true, images: { full: transparentWebp }, sample: transparentWebp,
  }), (error: unknown) => error instanceof HttpError && error.status === 409 && error.message === "stale-source");
  assert.equal(drawer.view(trial.id).state, "stale");
});
