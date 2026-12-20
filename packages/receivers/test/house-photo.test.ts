// The house plugin's reads of the backend through the intake, against a fake on a real Unix socket.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import http from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";

import { readIntake, readStatus } from "../src/intake.ts";
import { readOutfitChanges, readPhotoStatus, readWardrobeCatalog, readWardrobeSample } from "../src/plugins/house-photo.ts";

const dir = mkdtempSync(join(tmpdir(), "receivers-house-photo-"));
const socket = join(dir, "backend.sock");
let server: http.Server;
const reads = new Map<string, { status?: number; type?: string; body: Buffer | string }>();
const read = (path: string, expected: number | readonly number[], maxBytes: number) => readIntake(socket, 1000, path, expected, maxBytes);

before(async () => {
  server = http.createServer((request, response) => {
    const reply = reads.get(request.url!);
    response.writeHead(reply?.status ?? (reply ? 200 : 404), {
      "content-type": reply?.type ?? "application/json",
    });
    response.end(reply?.body);
  });
  await new Promise<void>((resolve) => server.listen(socket, resolve));
});

after(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()));
  rmSync(dir, { recursive: true, force: true });
});

const awake = { paused: false, mood: null, sleep: { state: "awake" }, sleepiness: 0, awake_seconds: 100 };

test("photo status accepts a committed list above the ordinary status byte limit", async () => {
  const revision = "a".repeat(40);
  const source = Object.fromEntries(Array.from({ length: 50 }, (_, index) => [`outfit-${index}-sample-description`, "a".repeat(64)]));
  const snapshot = { ...awake, outfit: null, avatar_revision: revision, wardrobe_view: { named_poses: [], source: { figure: "a".repeat(64), outfits: source, poses: {} } } };
  const body = JSON.stringify(snapshot);
  assert.ok(Buffer.byteLength(body) > 4096);
  reads.set("/v1/status?avatar_photo=1", { body });
  reads.set("/v1/status", { body });
  assert.deepEqual(await readPhotoStatus(read), snapshot);
  assert.equal(await readStatus(socket, 1000), undefined);
});

test("ordinary status cannot be used as a photo snapshot", async () => {
  reads.set("/v1/status?avatar_photo=1", { body: JSON.stringify(awake) });
  assert.equal(await readPhotoStatus(read), undefined);
});

test("a malformed outfit page cannot advance the cursor", async () => {
  reads.set("/v1/wardrobe/changes?after=earlier&through=latest", { body: JSON.stringify({ through: "latest", next: "earlier", changes: [] }) });
  assert.equal(await readOutfitChanges(read, { after: "earlier", through: "latest" }), undefined);
});

const revision = "b".repeat(40);
const catalogPath = `/v1/wardrobe/catalog?avatar_revision=${revision}`;
const catalog = { avatar_revision: revision, outfits: [{ id: "knit", name: "Knit", sample: "e".repeat(64) }], poses: [] };

test("reads a catalog only for the requested avatar revision", async () => {
  reads.set(catalogPath, { body: JSON.stringify(catalog) });
  assert.deepEqual(await readWardrobeCatalog(read, revision), catalog);
  reads.set(catalogPath, { body: JSON.stringify({ ...catalog, avatar_revision: "a".repeat(40) }) });
  assert.equal(await readWardrobeCatalog(read, revision), undefined);
});

test("rejects ambiguous catalogs with duplicate IDs", async () => {
  reads.set(catalogPath, { body: JSON.stringify({ ...catalog, outfits: [...catalog.outfits, ...catalog.outfits] }) });
  assert.equal(await readWardrobeCatalog(read, revision), undefined);
});

test("reads a catalog up to the house's byte limit and discards one byte over it", async () => {
  reads.set(catalogPath, { body: JSON.stringify(catalog).padEnd(36 * 1024) });
  assert.deepEqual(await readWardrobeCatalog(read, revision), catalog);
  reads.set(catalogPath, { body: JSON.stringify(catalog).padEnd(36 * 1024 + 1) });
  assert.equal(await readWardrobeCatalog(read, revision), undefined);
});

test("a sample is forwarded only when the returned WebP hashes to the requested name", async () => {
  const bytes = Buffer.from("UklGRhwAAABXRUJQVlA4TA8AAAAvAAAAAAfQ//73v/+BiOh/AAA=", "base64");
  const hash = createHash("sha256").update(bytes).digest("hex");
  const path = `/v1/wardrobe/samples/${hash}`;
  reads.set(path, { type: "image/webp", body: bytes });
  assert.deepEqual(await readWardrobeSample(read, hash), bytes);
  reads.set(path, { type: "image/webp", body: Buffer.concat([bytes, Buffer.from([0])]) });
  assert.equal(await readWardrobeSample(read, hash), undefined);
});
