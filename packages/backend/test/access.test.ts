import assert from "node:assert/strict";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test, type TestContext } from "node:test";

import { isAccessRequest, isConsoleApproval } from "@penelope/contract/access";

import { AccessRequests } from "../src/access.ts";
import { batchTiming } from "../src/batch.ts";
import { loadConfig } from "../src/config.ts";
import { openDatabase } from "../src/db.ts";
import { Queue } from "../src/queue.ts";
import { Sources } from "../src/sources.ts";
import { FakeClock, tempDir } from "./support.ts";

const at = "2026-01-02T06:00:00Z";
const until = "2026-01-02T08:00:00Z";

// Synthetic OpenSSH wire fields; no private keys or signing program needed.
function field(bytes: Buffer | string) {
  const size = Buffer.alloc(4);
  size.writeUInt32BE(bytes.length);
  return Buffer.concat([size, Buffer.from(bytes)]);
}

function request(n = 1) {
  const blob = Buffer.concat([field("ssh-ed25519"), field(Buffer.alloc(32, n))]);
  return {
    agent: "main", kind: "ssh", duration_minutes: 120, reason: "repair", plan: null, review: "none",
    ssh: { targets: ["node-a", "node-b"], public_key: `ssh-ed25519 ${blob.toString("base64")}` },
  };
}

function grant(id: string, n = 1, expires = until) {
  const type = "ssh-ed25519-cert-v01@openssh.com";
  const validity = Buffer.alloc(16);
  validity.writeBigUInt64BE(BigInt(Date.parse(expires) / 1000), 8);
  const blob = Buffer.concat([
    field(type), field("nonce"), field(Buffer.alloc(32, n)), Buffer.alloc(8), Buffer.from([0, 0, 0, 1]),
    field(id), field(""), validity, field(""), field(""), field(""), field("issuer"), field("signature"),
  ]);
  const host = { name: "node-a", address: "192.0.2.35", port: 2222, user: "iris", host_keys: [request(3).ssh.public_key] };
  return {
    version: 1, kind: "ssh", id, decision: "granted", valid_before: until, rules: ["Report back"],
    ssh: { certificate: `${type} ${blob.toString("base64")}`, hosts: [host] },
  };
}

function setup(t: TestContext) {
  const dir = tempDir(t);
  const clock = new FakeClock(at);
  const db = openDatabase(":memory:");
  t.after(() => db.close());
  const config = loadConfig({}, assert.fail);
  const queue = new Queue(db, new Sources(dir, "UTC"), { ...config, batch: batchTiming(config), now: clock.now });
  const logs: string[] = [];
  const access = new AccessRequests(db, queue, { agent: "iris", now: clock.now, log: line => logs.push(line) });
  const pause = () => db.prepare("UPDATE pause SET paused_ms = ?").run(clock.ms);
  return { dir, clock, access, logs, pause, take: () => queue.take({ after: 0 }) };
}

const kubeRequest = {
  agent: "main", kind: "kube", duration_minutes: 60, reason: "repair", plan: null, review: "none",
  kube: { permission: "example-repair" },
};

function kubeGrant(id: string) {
  return {
    version: 1, id, kind: "kube", decision: "granted", valid_before: until,
    kube: { permission: "example-repair", context: "demo-repair" },
  };
}

test("repeated requests for one permission have separate IDs but share the pending limit with ssh", t => {
  const { access } = setup(t);
  access.create(request());
  for (let i = 0; i < 4; i++) access.create(kubeRequest);
  assert.equal(new Set(access.list().requests.map(r => r.id)).size, 5);
  assert.throws(() => access.create(kubeRequest), { message: "too-many-pending" });
});

test("a different permission or kind leaves the kube request pending", t => {
  const { access, take } = setup(t);
  const pending = access.create(kubeRequest);
  const { id } = pending;
  const wrong = kubeGrant(id);
  wrong.kube.permission = "other";
  for (const answer of [wrong, grant(id)]) {
    assert.throws(() => access.respond(id, answer), { status: 400, message: "invalid-response" });
  }
  assert.deepEqual(access.get(id), pending);
  assert.deepEqual(take(), []);
});

test("retrying a kube grant delivers the permission and context once, without attachments", t => {
  const { access, take } = setup(t);
  const { id } = access.create(kubeRequest);
  const answer = kubeGrant(id);
  const saved = access.respond(id, answer);
  assert.deepEqual(access.respond(id, answer), saved);
  const events = take();
  assert.equal(events.length, 1);
  const event = events[0]!;
  assert.equal(event.summary, `access request ${id} (kube): granted. This grant may take tens of seconds to take effect, sometimes around 90 seconds.`);
  assert.deepEqual(event.payload, {
    request_id: id, kind: "kube", status: "granted", valid_before: until, rules: [], permission: "example-repair", context: "demo-repair",
  });
  assert.equal(event.attachments, undefined);
});

test("the console and desk show the requested permission and separate claims, never the granted context", t => {
  const { access } = setup(t);
  const { id } = access.create(kubeRequest);
  const [item] = access.approvals();
  assert.equal(item?.title, "kube: example-repair（60 分）");
  assert.deepEqual(item.fields, [
    { label: "権限", value: "example-repair", claimed: false }, { label: "長さ", value: "60 分", claimed: false },
    { label: "理由", value: "repair", claimed: true }, { label: "計画", value: "なし", claimed: true },
    { label: "レビュー", value: "未", claimed: true },
  ]);
  assert.deepEqual(access.displayApprovals(), [{ ...item, agent: "iris" }]);
  access.respond(id, kubeGrant(id));
  assert.deepEqual(access.displayApprovals(), [{ ...item, agent: "iris", status: "granted", fields: [], outcome: { at, until } }]);
});

test("an answer for a different key, elapsed certificate or unrequested host never closes the request", t => {
  const { access, take } = setup(t);
  const pending = access.create(request());
  const { id } = pending;
  const other = grant(id);
  other.ssh.hosts[0]!.name = "node-c";
  for (const bad of [grant(id, 2), grant(id, 1, at), { ...grant(id), valid_before: at }, other]) {
    assert.throws(() => access.respond(id, bad), { status: 400, message: "invalid-response" });
  }
  assert.deepEqual(access.get(id), pending);
  assert.deepEqual(take(), []);
});

test("a grant delivers only the approved hosts and three linked files alongside an inline event", t => {
  const { access, take, logs } = setup(t);
  const { id } = access.create(request());
  const answer = grant(id);
  access.respond(id, answer);
  const [event] = take();
  assert.ok(event?.inline);
  assert.equal(event.delivery, "now");
  assert.equal(event.summary, `access request ${id} (ssh): granted`);
  assert.deepEqual(event.payload, { request_id: id, kind: "ssh", status: "granted", targets: ["node-a"], valid_before: until, rules: answer.rules });
  const [cert, known, config] = event.attachments!;
  assert.equal(readFileSync(cert!.path, "utf8"), `${answer.ssh.certificate}\n`);
  assert.equal(readFileSync(known!.path, "utf8"), `[192.0.2.35]:2222 ${request(3).ssh.public_key}\n`);
  const text = readFileSync(config!.path, "utf8");
  assert.match(text, /Host node-a\n  HostName 192.0.2.35\n  Port 2222\n  User iris\nHost \*/);
  assert.match(text, /IdentityFile \/run\/penelope\/access\/[a-f0-9]{64}\n/);
  assert.ok(text.includes(`CertificateFile ${cert!.path}\n`));
  assert.ok(text.includes(`UserKnownHostsFile ${known!.path}\n`));
  assert.match(text, /StrictHostKeyChecking yes/);
  assert.deepEqual(logs, [`access: ${id} ssh pending`, `access: ${id} ssh granted`]);
});

test("a retry compares JSON values before pause and validity, without delivering twice", t => {
  const { access, take, clock, pause } = setup(t);
  const { id } = access.create(request());
  const answer = grant(id);
  const saved = access.respond(id, answer);
  clock.advance(180);
  pause();
  assert.deepEqual(access.respond(id, Object.fromEntries(Object.entries(answer).reverse())), saved);
  assert.throws(() => access.respond(id, { ...answer, rules: [] }), { status: 409, message: "closed" });
  assert.equal(take().length, 1);
});

test("a failed attachment write leaves the request pending and the event absent so the owner can retry", t => {
  const { dir, access, take } = setup(t);
  const pending = access.create(request());
  const { id } = pending;
  mkdirSync(join(dir, "access"));
  const files = join(dir, "access", "files");
  writeFileSync(files, "not a directory");
  assert.throws(() => access.respond(id, grant(id)), { status: 503, message: "sources-unavailable" });
  assert.deepEqual(access.get(id), pending);
  assert.deepEqual(take(), []);
  rmSync(files);
  assert.equal(access.respond(id, grant(id)).status, "granted");
});

test("withdrawal is final and silent, and does not free the public key for reuse", t => {
  const { access, take } = setup(t);
  const { id } = access.create(request());
  assert.equal(access.withdraw(id).status, "withdrawn");
  assert.equal(access.withdraw(id).status, "withdrawn");
  assert.throws(() => access.respond(id, grant(id)), { message: "closed" });
  assert.throws(() => access.create(request()), { message: "key-reused" });
  assert.deepEqual(take(), []);
});

test("reading past the deadline frees pending slots and delivers expiry only once", t => {
  const { access, clock, take } = setup(t);
  for (let i = 1; i <= 5; i++) access.create(request(i));
  assert.throws(() => access.create(request(6)), { message: "too-many-pending" });
  clock.advance(1440);
  assert.ok(access.list().requests.every(r => r.status === "expired"));
  assert.equal(access.create(request(6)).status, "pending");
  assert.deepEqual(take().map(e => Date.parse(e.occurred_at)), Array(5).fill(clock.ms));
});

test("an unavailable event volume cannot extend the deadline or prevent reading the request", t => {
  const { dir, clock, access, take } = setup(t);
  const { id } = access.create(request());
  const blocked = join(dir, "access");
  writeFileSync(blocked, "not a directory");
  clock.advance(1440);
  assert.throws(() => access.respond(id, grant(id)), { status: 409, message: "closed" });
  assert.equal(access.get(id).status, "expired");
  assert.equal(access.list().requests[0]!.status, "expired");
  rmSync(blocked);
  access.expire();
  assert.deepEqual(take().map(e => e.id), [id]);
});

test("startup expires overdue requests before a reader arrives", t => {
  const { access, clock, take } = setup(t);
  const { id } = access.create(request());
  clock.advance(1441);
  const stop = access.start();
  t.after(stop);
  assert.deepEqual(take().map(e => e.id), [id]);
});

test("list retains an older pending request alongside only the latest twenty outcomes", t => {
  const { access, clock } = setup(t);
  const pending = access.create(request());
  for (let n = 2; n <= 22; n++) {
    clock.advance(1);
    access.withdraw(access.create(request(n)).id);
  }
  const { requests } = access.list();
  assert.equal(requests.length, 21);
  assert.deepEqual(requests.at(-1), pending);
  assert.equal(requests[0]!.kind, "ssh");
  assert.equal(requests[0]!.ssh.public_key, request(22).ssh.public_key);
  assert.deepEqual(access.approvals().map(r => r.id), requests.map(r => r.id));
});

test("the owner and resident read the same decision, with the explanation marked as a claim only on the console", t => {
  const { access } = setup(t);
  const { id } = access.create(request());
  access.respond(id, grant(id));
  const saved = access.get(id);
  const item = access.approvals()[0];
  assert.ok(isAccessRequest(saved));
  assert.ok(isConsoleApproval(item));
  assert.equal(item.outcome?.until, until);
  assert.ok(item.fields.some(f => f.value === saved.reason && f.claimed));
  assert.ok(!isConsoleApproval({ ...item, fields: [{ label: "unmarked", value: saved.reason }] }));
  assert.ok(!isAccessRequest({ ...saved, status: "denied" }));
});

test("plugin copies keep only the display fields while pending and no credentials or claims after a grant", t => {
  const { access } = setup(t);
  const { id } = access.create(request());
  const pending = access.displayApprovals()[0]!;
  assert.equal(pending.agent, "iris");
  assert.ok(pending.fields.some(f => f.claimed && f.value === "repair"));
  assert.ok(!JSON.stringify(pending).includes(request().ssh.public_key));
  access.respond(id, { ...grant(id), valid_before: "2026-01-02T17:00:00.987+09:00" });
  assert.deepEqual(access.displayApprovals(), [{
    ...pending, status: "granted", fields: [], outcome: { at, until },
  }]);
});

test("reading an overdue plugin copy does not write an expiry event", t => {
  const { access, clock, take } = setup(t);
  access.create(request());
  clock.advance(24 * 60);
  assert.equal(access.displayApprovals()[0]!.status, "expired");
  assert.equal(take().length, 0);
});

test("malformed host data is refused before looking up the request", t => {
  const { access } = setup(t);
  const answer = grant("missing");
  const host = answer.ssh.hosts[0]!;
  for (const change of [
    { address: "example.com" }, { address: "fe80::1%eth0" }, { user: "user\\nHost *" },
    { host_keys: [request().ssh.public_key + " comment"] }, { secret: "x" },
  ]) {
    answer.ssh.hosts = [{ ...host, ...change }];
    assert.throws(() => access.respond(answer.id, answer), { status: 400, message: "invalid-response" });
  }
  assert.throws(() => access.respond(answer.id, grant(answer.id)), { status: 404 });
});

test("pause blocks requests and answers but not withdrawal or silent expiry", t => {
  const { access, clock, take, pause } = setup(t);
  const { id } = access.create(request());
  const other = access.create(request(2));
  pause();
  assert.throws(() => access.create(request(3)), { message: "paused" });
  assert.throws(() => access.respond(id, grant(id)), { message: "paused" });
  access.withdraw(other.id);
  clock.advance(1440);
  assert.throws(() => access.respond(id, grant(id)), { message: "closed" });
  assert.equal(access.get(id).status, "expired");
  assert.deepEqual(take(), []);
});
