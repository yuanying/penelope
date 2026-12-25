import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, utimesSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import { test, type TestContext } from "node:test";

import { accessKeyPath, isAccessSubmission, type AccessRequest, type AccessSubmission } from "@penelope/contract/access";

import { runAccess } from "../src/access.ts";

const env = { PENELOPE_BACKEND_URL: "https://backend.example.com", PENELOPE_BACKEND_TOKEN: "surrogate" };
const args = ["request", "ssh", "--target", "node-a", "--target", "node-b", "--minutes", "20", "--reason", "repair"];
const linux = { skip: !existsSync("/dev/shm") || !existsSync("/usr/bin/ssh-keygen") };
const list = (...requests: AccessRequest[]) => Response.json({ version: 1, requests });

function paths(t: TestContext) {
  const keys = mkdtempSync("/dev/shm/access-test-");
  t.after(() => rmSync(keys, { recursive: true, force: true }));
  return { keys, files: keys };
}

function pending(body: AccessSubmission): AccessRequest {
  return { ...body, agent: "iris", version: 1, id: "req-1", status: "pending",
    created_at: "2026-01-01T00:00:00Z", expires_at: "2026-01-02T00:00:00Z" };
}

async function submitted(t: TestContext) {
  const dirs = paths(t);
  let saved!: AccessRequest;
  const result = await runAccess(args, env, async (_, init) => {
    if (init?.method !== "POST") return list();
    saved = pending(JSON.parse(String(init.body)));
    return Response.json(saved, { status: 201 });
  }, dirs);
  assert.equal(result.code, 0);
  assert.equal(saved.kind, "ssh");
  return { dirs, saved };
}

const noMount = { keys: "/missing/keys", files: "/missing/files" };
const kubeArgs = ["request", "kube", "--permission", "example-repair", "--minutes", "20", "--reason", "repair"];
const kube = pending({
  agent: "main", kind: "kube", duration_minutes: 20, reason: "repair", plan: null, review: "none",
  kube: { permission: "example-repair" },
});

test("request kube submits just the permission and common fields without a key mount", async () => {
  let sent;
  const result = await runAccess(kubeArgs, env, async (_, init) => {
    sent = JSON.parse(String(init?.body));
    return Response.json(kube, { status: 201 });
  }, noMount);
  assert.equal(result.code, 0);
  assert.match(result.stdout, /req-1 pending kube example-repair.*2026-01-02T00:00:00Z/);
  assert.deepEqual(sent, {
    agent: "main", kind: "kube", duration_minutes: 20, reason: "repair", plan: null, review: "none",
    kube: { permission: "example-repair" },
  });
});

test("a lost kube reply stays unknown without retrying or claiming another request for that permission", async () => {
  const methods: string[] = [];
  const result = await runAccess(kubeArgs, env, async (_, init) => {
    methods.push(init!.method!);
    if (init?.method === "POST") throw new Error("lost answer");
    return list(kube);
  }, noMount);
  assert.deepEqual(methods, ["POST"]);
  assert.equal(result.code, 1);
  assert.match(result.stderr, /outcome unknown/);
});

test("request rejects mixed options and repeated permissions before sending", async () => {
  for (const extra of [["--target", "node-a"], ["--permission", "other"]]) {
    assert.equal((await runAccess([...kubeArgs, ...extra], env, async () => list(), noMount)).code, 2);
  }
});

test("list and withdraw identify a kube request by permission without reporting a missing key", async () => {
  const api: typeof fetch = async (_, init) => init?.method === "POST" ? Response.json({ ...kube, status: "withdrawn" }) : list(kube);
  const listed = await runAccess(["list"], env, api, noMount);
  assert.match(listed.stdout, /pending kube example-repair/);
  assert.doesNotMatch(listed.stdout, /key/);
  assert.match((await runAccess(["withdraw", kube.id], env, api, noMount)).stdout, /withdrawn kube example-repair/);
});

test("show gives the granted kube context and expiry without looking for an SSH config", async () => {
  const response = {
    version: 1, id: kube.id, kind: "kube", decision: "granted", valid_before: "2026-01-01T00:20:00Z",
    kube: { permission: "example-repair", context: "demo-repair" },
  };
  const result = await runAccess(["show", kube.id], env, async () => Response.json({ ...kube, status: "granted", response }), noMount);
  assert.match(result.stdout, /granted kube example-repair.*2026-01-01T00:20:00Z/);
  assert.match(result.stdout, /"context": "demo-repair"/);
  assert.doesNotMatch(result.stdout, /SSH/);
});

test("a disabled deployment says so even without the key mount", async () => {
  const result = await runAccess(args, env, async () => Response.json({ error: "not-enabled" }, { status: 503 }));
  assert.equal(result.code, 1);
  assert.match(result.stderr, /not-enabled/);
});

test("without tmpfs a request never submits a key", async () => {
  const result = await runAccess(args, env, async (_, init) => {
    assert.notEqual(init?.method, "POST");
    return list();
  }, { keys: "/", files: "/sources/access/files" });
  assert.equal(result.code, 1);
  assert.match(result.stderr, /tmpfs/);
});

test("only the public half is submitted; ssh can use the private half at the contracted name and mode", linux, async t => {
  const dirs = paths(t);
  let sent!: AccessSubmission;
  const result = await runAccess([...args, "--reviewed", "--plan", "https://example.com/plan"], env, async (url, init) => {
    if (init?.method !== "POST") return list();
    assert.equal(String(url), "https://backend.example.com/v1/access/requests");
    sent = JSON.parse(String(init.body));
    return Response.json(pending(sent), { status: 201 });
  }, dirs);
  assert.equal(result.code, 0);
  assert.match(result.stdout, /req-1.*2026-01-02T00:00:00Z/);
  assert.ok(isAccessSubmission(sent));
  assert.equal(sent.kind, "ssh");
  assert.deepEqual(sent.ssh.targets, ["node-a", "node-b"]);
  assert.equal(sent.review, "done");
  assert.equal(sent.plan, "https://example.com/plan");
  const name = basename(accessKeyPath(sent.ssh.public_key));
  assert.deepEqual(readdirSync(dirs.keys), [name]);
  const key = join(dirs.keys, name);
  assert.equal(statSync(key).mode & 0o777, 0o600);
  assert.equal(execFileSync("ssh-keygen", ["-y", "-P", "", "-f", key], { encoding: "utf8" }).trim(), sent.ssh.public_key);
  assert.doesNotMatch(JSON.stringify(result), /PRIVATE KEY/);
});

test("a lost POST answer is recovered by public key, not by repeating the request or taking the newest ID", linux, async t => {
  const dirs = paths(t);
  const saved: AccessRequest[] = [];
  const result = await runAccess(args, env, async (_, init) => {
    if (init?.method === "POST") {
      saved.push(pending(JSON.parse(String(init.body))));
      throw new Error("lost answer");
    }
    if (!saved.length) return list();
    const first = saved[0]!;
    assert.equal(first.kind, "ssh");
    const other = first.ssh.public_key.replace(/.$/, first.ssh.public_key.endsWith("A") ? "B" : "A");
    return list({ ...kube, id: "kube" }, { ...first, id: "other", ssh: { ...first.ssh, public_key: other } }, first);
  }, dirs);
  assert.equal(saved.length, 1);
  assert.equal(result.code, 0);
  assert.match(result.stdout, /req-1/);
});

test("an inconclusive lookup retains the key for a late grant; a later list sweeps it after 32 hours even offline", linux, async t => {
  const dirs = paths(t);
  const result = await runAccess(args, env, async (_, init) => init?.method === "POST" ? new Response("", { status: 502 }) : list(), dirs);
  assert.equal(result.code, 1);
  assert.match(result.stderr, /unknown/i);
  const [name] = readdirSync(dirs.keys);
  assert.ok(name);
  utimesSync(join(dirs.keys, name), 0, 0);
  await runAccess(["list"], env, async () => { throw new Error("offline"); }, dirs);
  assert.deepEqual(readdirSync(dirs.keys), []);
});

test("a definite refusal does not leave a key", linux, async t => {
  const dirs = paths(t);
  const result = await runAccess(args, env, async (_, init) => init?.method === "POST"
    ? Response.json({ error: "paused" }, { status: 409 }) : list(), dirs);
  assert.match(result.stderr, /paused/);
  assert.deepEqual(readdirSync(dirs.keys), []);
});

test("withdraw removes the matching key even when the list still says pending", linux, async t => {
  const { dirs, saved } = await submitted(t);
  const api: typeof fetch = async (url, init) => {
    if (init?.method !== "POST") return list(saved);
    assert.equal(String(url), "https://backend.example.com/v1/access/requests/req-1/withdraw");
    assert.deepEqual(JSON.parse(String(init.body)), { agent: "main" });
    return Response.json({ ...saved, status: "withdrawn" });
  };
  assert.match((await runAccess(["list"], env, api, dirs)).stdout, /req-1.*key present/);
  assert.equal((await runAccess(["withdraw", saved.id], env, api, dirs)).code, 0);
  assert.deepEqual(readdirSync(dirs.keys), []);
});

test("list removes a denied request's key, even without an explicit withdraw", linux, async t => {
  const { dirs, saved } = await submitted(t);
  saved.status = "denied";
  saved.response = { version: 1, id: saved.id, kind: "ssh", decision: "denied", reason: "later" };
  const result = await runAccess(["list"], env, async () => list(saved), dirs);
  assert.match(result.stdout, /req-1 denied.*key missing/);
  assert.deepEqual(readdirSync(dirs.keys), []);
});

test("show locates the granted certificate's config and lists only granted targets; an elapsed grant loses its key", linux, async t => {
  const { dirs, saved } = await submitted(t);
  const ca = join(dirs.keys, "ca");
  const pub = join(dirs.files, "42.pub");
  writeFileSync(pub, saved.ssh.public_key + "\n");
  execFileSync("ssh-keygen", ["-q", "-t", "ed25519", "-N", "", "-f", ca]);
  execFileSync("ssh-keygen", ["-q", "-s", ca, "-I", saved.id, "-V", "+1h", pub]);
  const certificate = readFileSync(join(dirs.files, "42-cert.pub"), "utf8").split(" ").slice(0, 2).join(" ").trim();
  writeFileSync(join(dirs.files, "42-cert.pub"), certificate + "\n");
  writeFileSync(join(dirs.files, "42-ssh_config"), "Host node-b\n");
  writeFileSync(join(dirs.files, "43-cert.pub"), "another certificate\n");
  const hosts = [{ name: "node-b", address: "192.0.2.1", port: 22, user: "iris", host_keys: [saved.ssh.public_key] }];
  saved.status = "granted";
  saved.response = { id: saved.id, version: 1, kind: "ssh", decision: "granted", rules: ["Check back"],
    valid_before: "2099-01-01T00:00:00Z", ssh: { hosts, certificate } };
  const api: typeof fetch = async url => String(url).endsWith("/req-1?agent=main") ? Response.json(saved) : list(saved);
  const result = await runAccess(["show", saved.id], env, api, dirs);
  assert.match(result.stdout, /Check back/);
  assert.match(result.stdout, /^req-1 granted ssh node-b /);
  assert.deepEqual(result.stdout.split("\n").filter(line => line.startsWith("ssh ")), [`ssh -F ${dirs.files}/42-ssh_config node-b`]);
  saved.response.valid_before = "2000-01-01T00:00:00Z";
  assert.match((await runAccess(["list"], env, api, dirs)).stdout, /req-1.*key missing/);
  assert.equal(existsSync(join(dirs.keys, basename(accessKeyPath(saved.ssh.public_key)))), false);
});
