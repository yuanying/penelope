import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { it, type TestContext } from "node:test";

import { startBackend } from "../src/app.ts";
import { loadConfig } from "../src/config.ts";
import { ask, tempDir } from "./support.ts";

async function setup(t: TestContext, files: Record<string, string | Buffer> = {}, dirty: Record<string, string> = {}) {
  const dir = tempDir(t);
  const config = loadConfig({
    PENELOPE_DATABASE: path.join(dir, "backend.sqlite"),
    PENELOPE_SOURCES_DIR: path.join(dir, "sources"),
    PENELOPE_MEMORY_DIR: path.join(dir, "memory"),
    PENELOPE_INTAKE_SOCKET: path.join(dir, "intake.sock"),
    PENELOPE_SANDBOX_SOCKET: path.join(dir, "sandbox.sock"),
    PENELOPE_LISTEN: "127.0.0.1:0",
    PENELOPE_SANDBOX_TOKEN_FILE: path.join(dir, "token"),
    PENELOPE_AVATARS_DIR: path.join(dir, "base-avatars"),
  }, () => "test-token");
  const avatar = path.join(config.memoryDir, "avatar");
  mkdirSync(avatar, { recursive: true });
  mkdirSync(config.avatar.from[0]!, { recursive: true });
  writeFileSync(path.join(config.avatar.from[0]!, "poses.yaml"), "poses: []\n");
  const git = (...args: string[]) => execFileSync("git", ["-c", "user.name=Fixture", "-c", "user.email=fixture@example.com", ...args], { cwd: config.memoryDir, encoding: "utf8" });
  const write = (file: string, body: string | Buffer) => {
    const dest = path.join(avatar, file);
    mkdirSync(path.dirname(dest), { recursive: true });
    writeFileSync(dest, body);
  };
  git("init", "--quiet", "--initial-branch=main");
  for (const [file, body] of Object.entries({ "appearance.yaml": "body: example\n", ...files })) write(file, body);
  git("add", "--all");
  git("commit", "--quiet", "-m", "Initial avatar");
  for (const [file, body] of Object.entries(dirty)) write(file, body);
  let backend = await startBackend(config);
  t.after(() => backend.close());
  const sandbox = (url: string, json?: object, method?: string) => ask({ socketPath: config.sandboxSocket }, url,
    { json, method, headers: { authorization: "Bearer test-token" } });
  const intake = (url: string) => ask({ socketPath: config.intakeSocket }, url);
  const restart = async () => { await backend.close(); backend = await startBackend(config); };
  return { avatar, git, write, sandbox, intake, restart };
}

const clothes = "wearing: coat\noutfits:\n  - {id: coat, name: Red coat, prompt: red coat}\n  - {id: knit, name: Knit, prompt: white knit}\n";

it("reports the current outfit and each confirmed change without a drawer, across restart", async (t) => {
  const { sandbox, intake, restart } = await setup(t, { "wardrobe.yaml": clothes });
  const changes = "/v1/wardrobe/changes";
  const photo = "/v1/status?avatar_photo=1";
  const initial = (await intake(changes)).json();
  assert.deepEqual(initial.changes, []);
  assert.deepEqual((await intake(photo)).json().outfit, { id: "coat", name: "Red coat" });
  const wear = { agent: "main", outfit_id: "knit" };
  assert.equal((await sandbox("/v1/wardrobe/wearing", wear, "PUT")).status, 200);
  assert.equal((await sandbox("/v1/wardrobe/wearing", wear, "PUT")).status, 200);
  const page = (await intake(`${changes}?after=${initial.through}`)).json();
  assert.deepEqual(page.changes.map((change: { outfit: unknown }) => change.outfit), [{ id: "knit", name: "Knit" }]);
  assert.match(page.changes[0].id, /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/);
  await restart();
  assert.deepEqual((await intake(`${changes}?after=${initial.through}&through=${page.through}`)).json(), page);
  assert.deepEqual((await intake(photo)).json().outfit, { id: "knit", name: "Knit" });
});

it("serves the committed catalog and its non-current outfit's sample", async (t) => {
  const bytes = Buffer.from("UklGRjwAAABXRUJQVlA4IDAAAADQAQCdASoCAAIAAgA0JaACdLoB+AADsAD+8MQL/yC5YXXI1/8gP+QH/ID/+PIAAAA=", "base64");
  const hash = createHash("sha256").update(bytes).digest("hex");
  const { intake } = await setup(t, {
    "wardrobe.yaml": clothes,
    "wardrobe/knit.webp": bytes,
    "poses.yaml": "poses:\n  - {id: wave, name: Wave, prompt: waving, named: true}\n  - {id: stand, name: Stand, prompt: standing}\n",
  }, { "wardrobe.yaml": clothes.replace("name: Knit", "name: Uncommitted edit") });
  const { avatar_revision } = (await intake("/v1/status?avatar_photo=1")).json();
  const catalog = await intake(`/v1/wardrobe/catalog?avatar_revision=${avatar_revision}`);
  assert.equal(catalog.status, 200);
  assert.deepEqual(catalog.json(), {
    avatar_revision,
    outfits: [{ id: "coat", name: "Red coat" }, { id: "knit", name: "Knit", sample: hash }],
    poses: [{ id: "wave", name: "Wave" }, { id: "stand", name: "Stand" }],
  });
  assert.deepEqual((await intake(`/v1/wardrobe/samples/${hash}`)).body, bytes);
});

it("rejects a catalog request for the previous avatar revision after a committed change", async (t) => {
  const { sandbox, intake } = await setup(t, { "wardrobe.yaml": clothes });
  const { avatar_revision } = (await intake("/v1/status?avatar_photo=1")).json();
  assert.equal((await sandbox("/v1/wardrobe/wearing", { agent: "main", outfit_id: "knit" }, "PUT")).status, 200);
  const catalog = await intake(`/v1/wardrobe/catalog?avatar_revision=${avatar_revision}`);
  assert.equal(catalog.status, 409);
  assert.deepEqual(catalog.json(), { error: "stale-source" });
});

it("keeps two concurrent additions to the same list", async (t) => {
  const { sandbox } = await setup(t);
  const added = await Promise.all(["walk", "wave"].map((id) => sandbox("/v1/wardrobe/poses", { agent: "main", id, name: id, prompt: id })));
  assert.deepEqual(added.map(({ status }) => status), [201, 201]);
  const list = await sandbox("/v1/wardrobe?agent=main");
  assert.deepEqual(list.json().poses.map(({ id }: { id: string }) => id).sort(), ["walk", "wave"]);
});

it("refuses a dirty wardrobe and shows the hand edit only after a turn commits it", async (t) => {
  const { sandbox, intake, write } = await setup(t, { "wardrobe.yaml": clothes });
  write("wardrobe.yaml", clothes.replace("wearing: coat", "wearing: knit"));
  const status = () => intake("/v1/status?avatar_photo=1");
  const wear = await sandbox("/v1/wardrobe/wearing", { agent: "main", outfit_id: "knit" }, "PUT");
  assert.equal(wear.status, 409);
  assert.deepEqual(wear.json(), { error: "wardrobe-dirty" });
  assert.equal((await status()).json().outfit.id, "coat");
  assert.equal((await sandbox("/v1/turns/end", { agent: "main", turn_id: "turn-1" })).status, 204);
  assert.equal((await status()).json().outfit.id, "knit");
});

it("migrates a legacy outfit without touching other lines or committing unrelated edits", async (t) => {
  const appearance = "lora: example\r\nbody: |\r\n  standing\r\n# keep this note\r\noutfit: >-\r\n  red coat,\r\n  boots\r\noutfitName: Coat\r\nkeep: [eyes]\r\nexamples:\r\n  - outfit: jacket\r\n";
  const { avatar, git, intake, restart } = await setup(t, { "appearance.yaml": appearance }, { "note.md": "working notes\n" });
  assert.deepEqual((await intake("/v1/status?avatar_photo=1")).json().outfit, { id: "outfit-1", name: "Coat" });
  assert.equal(readFileSync(path.join(avatar, "appearance.yaml"), "utf8"), appearance.replace("outfit: >-\r\n  red coat,\r\n  boots\r\noutfitName: Coat\r\n", ""));
  assert.equal(git("status", "--porcelain"), "?? avatar/note.md\n");
  const head = git("rev-parse", "HEAD");
  await restart();
  assert.equal(git("rev-parse", "HEAD"), head);
});
