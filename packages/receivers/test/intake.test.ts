// Sending to the intake, against a fake on a real Unix socket.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import http from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";

import type { Event } from "@penelope/contract";

import { readOutfitChanges, readPhotoStatus, readStatus, readWardrobeCatalog, readWardrobeSample, sendEvent } from "../src/intake.ts";

const dir = mkdtempSync(join(tmpdir(), "receivers-intake-"));
const socket = join(dir, "backend.sock");
const received: { type: string; body: Buffer }[] = [];
let server: http.Server;
const reads = new Map<string, { status?: number; type?: string; carry?: string; body: Buffer | string }>();

before(async () => {
  server = http.createServer((request, response) => {
    if (request.method === "GET") {
      const reply = reads.get(request.url!);
      response.writeHead(reply?.status ?? (reply ? 200 : 404), {
        "content-type": reply?.type ?? "application/json",
        ...(reply?.carry === undefined ? {} : { "X-Penelope-Event-Carry": reply.carry }),
      });
      response.end(reply?.body);
      return;
    }
    const parts: Buffer[] = [];
    request.on("data", (part: Buffer) => parts.push(part));
    request.on("end", () => {
      received.push({ type: request.headers["content-type"] ?? "", body: Buffer.concat(parts) });
      response.writeHead(202);
      response.end();
    });
  });
  await new Promise<void>((resolve) => server.listen(socket, resolve));
});

after(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()));
  rmSync(dir, { recursive: true, force: true });
});

const EVENT: Event = { source: "slack", id: "work/C0DEV/1794819600.000100", occurred_at: "2026-11-16T09:00:00.000Z", summary: "a summary", payload: { text: "hi" } };

test("an event without files is sent as JSON", async () => {
  received.length = 0;
  assert.deepEqual(await sendEvent(socket, EVENT, 1000), { taken: true });
  assert.equal(received[0]!.type, "application/json");
  assert.deepEqual(JSON.parse(received[0]!.body.toString("utf8")), EVENT);
});

test("an event with files is sent as multipart/form-data, the envelope in `event` and each file in a `file` part", async () => {
  received.length = 0;
  const pdf = new Uint8Array(Buffer.from("%PDF-1.7 made up"));
  const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 255]);
  const answer = await sendEvent(socket, EVENT, 1000, [
    { name: "report.pdf", type: "application/pdf", data: pdf },
    { name: 'a "quoted"\nname.png', type: "image/png", data: png },
  ]);
  assert.deepEqual(answer, { taken: true });
  const { type, body } = received[0]!;
  assert.match(type, /^multipart\/form-data; boundary=/);
  const form = await new Response(new Uint8Array(body), { headers: { "content-type": type } }).formData();
  assert.deepEqual(JSON.parse(form.get("event") as string), EVENT);
  const files = form.getAll("file") as File[];
  assert.deepEqual(
    files.map((file) => [file.name, file.type]),
    [
      ["report.pdf", "application/pdf"],
      ["a _quoted__name.png", "image/png"],
    ],
  );
  assert.deepEqual(new Uint8Array(await files[0]!.arrayBuffer()), pdf);
  assert.deepEqual(new Uint8Array(await files[1]!.arrayBuffer()), png);
});

const awake = { mood: null, sleep: { state: "awake" }, sleepiness: 0, awake_seconds: 100 };

test("only the successful status response header advertises carry support", async () => {
  const path = "/v1/status";
  const body = JSON.stringify(awake);
  reads.set(path, { body, carry: "1" });
  assert.deepEqual(await readStatus(socket, 1000), { status: awake, carry: true });
  reads.set(path, { body, carry: "0" });
  assert.deepEqual(await readStatus(socket, 1000), { status: awake, carry: false });
  reads.set(path, { body: JSON.stringify({ ...awake, carry: true }) });
  assert.equal((await readStatus(socket, 1000))?.carry, false);
  reads.set(path, { status: 503, body, carry: "1" });
  assert.equal(await readStatus(socket, 1000), undefined);
});

test("photo status accepts a committed list above the ordinary status byte limit", async () => {
  const revision = "a".repeat(40);
  const source = Object.fromEntries(Array.from({ length: 50 }, (_, index) => [`outfit-${index}-sample-description`, "a".repeat(64)]));
  const snapshot = { ...awake, outfit: null, avatar_revision: revision, wardrobe_view: { named_poses: [], source: { figure: "a".repeat(64), outfits: source, poses: {} } } };
  const body = JSON.stringify(snapshot);
  assert.ok(Buffer.byteLength(body) > 4096);
  reads.set("/v1/status?avatar_photo=1", { body, carry: "1" });
  reads.set("/v1/status", { body });
  assert.deepEqual(await readPhotoStatus(socket, 1000), { status: snapshot, carry: true });
  assert.equal(await readStatus(socket, 1000), undefined);
});

test("ordinary status returned to a photo query does not opt an older backend in", async () => {
  reads.set("/v1/status?avatar_photo=1", { body: JSON.stringify(awake) });
  assert.equal(await readPhotoStatus(socket, 1000), undefined);
});

test("a malformed outfit page cannot advance the cursor", async () => {
  reads.set("/v1/wardrobe/changes?after=earlier&through=latest", { body: JSON.stringify({ through: "latest", next: "earlier", changes: [] }) });
  assert.equal(await readOutfitChanges(socket, 1000, { after: "earlier", through: "latest" }), undefined);
});

test("a missing catalog route identifies an old backend", async () => {
  assert.equal(await readWardrobeCatalog(socket, 1000, "a".repeat(40)), "unsupported");
});

const revision = "b".repeat(40);
const catalogPath = `/v1/wardrobe/catalog?avatar_revision=${revision}`;
const catalog = { avatar_revision: revision, outfits: [{ id: "knit", name: "Knit", sample: "e".repeat(64) }], poses: [] };

test("reads a catalog only for the requested avatar revision", async () => {
  reads.set(catalogPath, { body: JSON.stringify(catalog) });
  assert.deepEqual(await readWardrobeCatalog(socket, 1000, revision), catalog);
  reads.set(catalogPath, { body: JSON.stringify({ ...catalog, avatar_revision: "a".repeat(40) }) });
  assert.equal(await readWardrobeCatalog(socket, 1000, revision), undefined);
});

test("rejects ambiguous catalogs with duplicate IDs", async () => {
  reads.set(catalogPath, { body: JSON.stringify({ ...catalog, outfits: [...catalog.outfits, ...catalog.outfits] }) });
  assert.equal(await readWardrobeCatalog(socket, 1000, revision), undefined);
});

test("discards a catalog response over the byte budget", async () => {
  reads.set(catalogPath, { body: JSON.stringify(catalog).padEnd(36 * 1024 + 1) });
  assert.equal(await readWardrobeCatalog(socket, 1000, revision), undefined);
});

test("a sample is forwarded only when the returned WebP hashes to the requested name", async () => {
  const bytes = Buffer.from("UklGRhwAAABXRUJQVlA4TA8AAAAvAAAAAAfQ//73v/+BiOh/AAA=", "base64");
  const hash = createHash("sha256").update(bytes).digest("hex");
  const path = `/v1/wardrobe/samples/${hash}`;
  reads.set(path, { type: "image/webp", body: bytes });
  assert.deepEqual(await readWardrobeSample(socket, 1000, hash), bytes);
  reads.set(path, { type: "image/webp", body: Buffer.concat([bytes, Buffer.from([0])]) });
  assert.equal(await readWardrobeSample(socket, 1000, hash), undefined);
});
