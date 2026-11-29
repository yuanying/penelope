import assert from "node:assert/strict";
import { generateKeyPairSync, verify } from "node:crypto";
import { createServer, type ServerHttp2Session, type ServerHttp2Stream } from "node:http2";
import type { AddressInfo } from "node:net";
import { test, type TestContext } from "node:test";

import { ApnsClient, speechPayload } from "../src/apns.ts";

async function receiver(t: TestContext, respond = (_stream: ServerHttp2Stream) => true) {
  const server = createServer();
  const authorization: string[] = [];
  const received: unknown[] = [];
  const sessions = new Set<ServerHttp2Session>();
  server.on("session", (session) => {
    sessions.add(session);
    session.once("close", () => sessions.delete(session));
  });
  server.on("stream", (stream, headers) => {
    let body = "";
    stream.setEncoding("utf8");
    stream.on("data", (chunk: string) => { body += chunk; });
    stream.on("end", () => {
      authorization.push(headers.authorization!);
      received.push([headers[":method"], headers[":path"], headers["apns-topic"], headers["apns-push-type"], headers["apns-priority"], body]);
      if (!respond(stream)) return;
      stream.respond({ ":status": 400 });
      stream.end(JSON.stringify({ reason: "BadDeviceToken" }));
    });
  });
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  t.after(() => {
    for (const session of sessions) session.destroy();
    return new Promise<void>((resolve) => server.close(() => resolve()));
  });
  return { authorization, received, url: `http://127.0.0.1:${(server.address() as AddressInfo).port}` };
}

test("APNs sends once to the selected HTTP/2 environment with a reusable ES256 token", async (t) => {
  const sandbox = await receiver(t);
  const production = await receiver(t);
  const { privateKey, publicKey } = generateKeyPairSync("ec", { namedCurve: "prime256v1" });
  let now = 1_800_000_000_000;
  const apns = new ApnsClient({ key: privateKey, keyId: "ABCDEF0123", teamId: "EXAMPLE123", topic: "com.example.phone" }, () => now,
    { sandbox: sandbox.url, production: production.url });
  t.after(() => apns.close());
  const body = '{"aps":{"badge":1}}';
  const request = { token: "abcd", body, priority: 5 as const };
  assert.deepEqual(await apns.send({ ...request, environment: "sandbox" }), { status: 400, reason: "BadDeviceToken" });
  now += 49 * 60_000;
  await apns.send({ ...request, environment: "production" });
  assert.equal(sandbox.authorization[0], production.authorization[0]);
  const jwt = sandbox.authorization[0]!.replace(/^bearer /, "");
  const [header, claims, signature] = jwt.split(".") as [string, string, string];
  assert.deepEqual(JSON.parse(Buffer.from(header, "base64url").toString()), { alg: "ES256", kid: "ABCDEF0123" });
  assert.deepEqual(JSON.parse(Buffer.from(claims, "base64url").toString()), { iss: "EXAMPLE123", iat: 1_800_000_000 });
  assert.ok(verify("sha256", Buffer.from(`${header}.${claims}`), { key: publicKey, dsaEncoding: "ieee-p1363" }, Buffer.from(signature, "base64url")));
  now += 60_000;
  await apns.send({ ...request, environment: "production" });
  assert.notEqual(production.authorization[0], production.authorization[1]);
  assert.deepEqual(sandbox.received, [["POST", "/3/device/abcd", "com.example.phone", "alert", "5", body]]);
  assert.equal(production.received.length, 2);
});

test("after a request times out, the next notification reaches APNs on a new connection", { timeout: 5_000 }, async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  let firstArrived!: () => void;
  const first = new Promise<void>((resolve) => { firstArrived = resolve; });
  const connections: Array<ServerHttp2Stream["session"]> = [];
  const remote = await receiver(t, (stream) => {
    connections.push(stream.session!);
    if (connections.length !== 1) return true;
    firstArrived();
    return false;
  });
  const { privateKey } = generateKeyPairSync("ec", { namedCurve: "prime256v1" });
  const deadline = 10;
  const apns = new ApnsClient({ key: privateKey, keyId: "ABCDEF0123", teamId: "EXAMPLE123", topic: "com.example.phone" }, Date.now,
    { sandbox: remote.url, production: remote.url }, deadline);
  t.after(() => apns.close());
  const request = { environment: "sandbox", token: "abcd", body: '{"aps":{"badge":1}}', priority: 5 } as const;
  const timedOut = assert.rejects(apns.send(request), /APNs request timed out/);
  await first;
  t.mock.timers.tick(deadline);
  await timedOut;

  assert.equal((await apns.send(request)).status, 400);
  assert.equal(connections.length, 2);
  assert.notEqual(connections[0], connections[1]);
});

test("an oversized speech preview fits by shortening only the text, or is not sent if its metadata cannot fit", () => {
  const phonePublicKey = Buffer.from("046b17d1f2e12c4247f8bce6e563a440f277037d812deb33a0f4a13945d898c2964fe342e2fe1a7f9b8ee7eb4a7c0f9e162bce33576b315ececbb6406837bf51f5", "hex");
  const preview = {
    origin: "https://example.com", recipient_id: "lee", speaker_id: "fern", speaker: "\u0001".repeat(128), text: "\u0001".repeat(200),
    conversation: { kind: "room" as const, room_id: "living", room_name: "\u0001".repeat(128) },
  };
  const body = speechPayload(phonePublicKey, "message-id", 1, preview);
  assert.ok(body);
  assert.ok(Buffer.byteLength(body) <= 4096);
  assert.equal(speechPayload(phonePublicKey, "message-id", 1, { ...preview, speaker: "\u0001".repeat(1000) }), undefined);
});
