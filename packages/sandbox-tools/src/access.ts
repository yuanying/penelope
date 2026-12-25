import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { parseArgs } from "node:util";

import {
  ACCESS_ID, ACCESS_KEY_DIR, accessFingerprint, isAccessRequest, isAccessSubmission,
  type AccessRequest, type AccessRequestFields,
} from "@penelope/contract/access";
import { configuredHttpUrl, isBearerToken } from "@penelope/sandbox-client";

import { discard, generate, onTmpfs, present, sweepClosed, sweepOld } from "./access-keys.ts";

const usage = `access request ssh --target <name> [--target <name> ...] --minutes <minutes> --reason <text> [--plan <https-url>] [--reviewed]
access request kube --permission <name> --minutes <minutes> --reason <text> [--plan <https-url>] [--reviewed]
access list
access show <id>
access withdraw <id>`;
const ok = (text: string) => ({ code: 0, stdout: `${text}\n`, stderr: "" });
const fail = (text: string, code = 1) => ({ code, stdout: "", stderr: `access: ${text}\n` });

type Command = { kind: "list" } | { kind: "show" | "withdraw"; id: string } |
  { kind: "ssh"; targets: string[]; fields: AccessRequestFields } |
  { kind: "kube"; permission: string; fields: AccessRequestFields };

function command([kind, arg, ...rest]: readonly string[]): Command | undefined {
  if (kind === "list" && arg === undefined) return { kind };
  if ((kind === "show" || kind === "withdraw") && arg && ACCESS_ID.test(arg) && !rest.length) return { kind, id: arg };
  if (kind !== "request" || (arg !== "ssh" && arg !== "kube")) return;
  try {
    const { values, tokens } = parseArgs({ args: rest, tokens: true, options: {
      target: { type: "string", multiple: true }, permission: { type: "string" },
      minutes: { type: "string" }, reason: { type: "string" }, plan: { type: "string" }, reviewed: { type: "boolean" },
    } });
    const { target, permission, minutes, reason, plan, reviewed } = values;
    if (!minutes || !/^\d+$/.test(minutes) || !reason) return;
    const single = tokens.filter(t => t.kind === "option" && t.name !== "target").map(t => t.name);
    if (new Set(single).size !== single.length) return;
    const fields: AccessRequestFields = {
      duration_minutes: Number(minutes), reason, plan: plan ?? null, review: reviewed ? "done" : "none",
    };
    if (arg === "ssh" && target && permission === undefined) return { kind: arg, targets: target, fields };
    if (arg === "kube" && permission && !target) return { kind: arg, permission, fields };
  } catch {
    return;
  }
}

class Refusal extends Error {}

function api(url: string, token: string, request: typeof fetch) {
  async function call(path: string, body?: object) {
    const reply = await request(`${url}/v1/access/requests${path}`, {
      method: body ? "POST" : "GET", redirect: "error", signal: AbortSignal.timeout(10_000),
      headers: { authorization: `Bearer ${token}`, ...(body && { "content-type": "application/json" }) },
      body: body && JSON.stringify(body),
    });
    const expected = path === "" ? 201 : 200;
    if (reply.status !== expected) {
      const reason = (await reply.json().catch(() => null))?.error;
      if ([400, 404, 409, 413].includes(reply.status) || (reply.status === 503 && reason === "not-enabled")) {
        throw new Refusal(typeof reason === "string" && /^[a-z-]+$/.test(reason) ? reason : `HTTP ${reply.status}`);
      }
      throw new Error("backend unavailable");
    }
    return reply.json();
  }
  return {
    async list(): Promise<AccessRequest[]> {
      const value = await call("?agent=main");
      if (value?.version !== 1 || !Array.isArray(value.requests) || !value.requests.every(isAccessRequest)) throw new Error("invalid list");
      return value.requests;
    },
    async one(path: string, body?: object) {
      const value = await call(path, body);
      if (!isAccessRequest(value)) throw new Error("invalid request");
      return value;
    },
  };
}

function summary(keys: string, r: AccessRequest, fingerprint = false) {
  const grant = r.response?.decision === "granted" ? r.response : undefined;
  const expiry = grant ? `valid before ${grant.valid_before}` : `request expires ${r.expires_at}`;
  if (r.kind === "kube") return `${r.id} ${r.status} kube ${r.kube.permission} • ${expiry}`;
  const targets = grant?.kind === "ssh" ? grant.ssh.hosts.map(h => h.name) : r.ssh.targets;
  const key = present(keys, r.ssh.public_key) ? "present" : "missing";
  return `${r.id} ${r.status} ssh ${targets.join(", ")} • ${expiry} • key ${key}` +
    (fingerprint ? ` • ${accessFingerprint(r.ssh.public_key)}` : "");
}

function show(files: string, r: AccessRequest) {
  const lines = [JSON.stringify(r, null, 2).replace(/[\x7f-\x9f\u2028-\u202e\u2066-\u2069]/g, c => `\\u${c.charCodeAt(0).toString(16).padStart(4, "0")}`)];
  if (r.response?.decision !== "granted" || r.response.kind !== "ssh") return lines;
  // The request has no event sequence number. Match the certificate in
  // read-only /sources, never a target name or the latest grant.
  const { certificate, hosts } = r.response.ssh;
  const names = existsSync(files) ? readdirSync(files).filter(n => /^\d+-cert\.pub$/.test(n)) : [];
  for (const name of names.sort((a, b) => parseInt(b) - parseInt(a))) {
    if (readFileSync(join(files, name), "utf8").trim() !== certificate) continue;
    const config = join(files, name.replace(/cert\.pub$/, "ssh_config"));
    if (existsSync(config)) return [...lines, ...hosts.map(h => `ssh -F ${config} ${h.name.startsWith("-") ? "-- " : ""}${h.name}`)];
  }
  return [...lines, "SSH configuration not found in /sources."];
}

async function submitKube(client: ReturnType<typeof api>, keys: string, cmd: Extract<Command, { kind: "kube" }>) {
  const body = { ...cmd.fields, agent: "main", kind: cmd.kind, kube: { permission: cmd.permission } };
  if (!isAccessSubmission(body)) return fail(`invalid request\n${usage}`, 2);
  try {
    const saved = await client.one("", body);
    if (saved.kind !== "kube" || saved.kube.permission !== cmd.permission) throw new Error("wrong permission");
    return ok(summary(keys, saved));
  } catch (error) {
    if (error instanceof Refusal) throw error;
    return fail("request outcome unknown; check access list before requesting again");
  }
}

async function submitSsh(client: ReturnType<typeof api>, keys: string, cmd: Extract<Command, { kind: "ssh" }>) {
  let publicKey: string;
  try {
    publicKey = generate(keys);
  } catch {
    return fail("could not create the temporary SSH key");
  }
  const body = { ...cmd.fields, agent: "main", kind: cmd.kind, ssh: { targets: cmd.targets, public_key: publicKey } };
  if (!isAccessSubmission(body)) {
    discard(keys, publicKey);
    return fail(`invalid request\n${usage}`, 2);
  }
  let saved: AccessRequest | undefined;
  try {
    saved = await client.one("", body);
    if (saved.kind !== "ssh" || saved.ssh.public_key !== publicKey) throw new Error("wrong key");
  } catch (error) {
    if (error instanceof Refusal) {
      discard(keys, publicKey);
      throw error;
    }
    // A proxy failure or a truncated reply is not a refusal. Never retry a
    // POST: keep the key even if the original request is not yet visible.
    const recent = await client.list().catch(() => []);
    sweepClosed(keys, recent);
    saved = recent.find(r => r.kind === "ssh" && r.ssh.public_key === publicKey);
    if (!saved) return fail(`request outcome unknown; check access list for ${accessFingerprint(publicKey)} before requesting again`);
  }
  return ok(summary(keys, saved));
}

export async function runAccess(
  args: readonly string[], env: Readonly<Record<string, string | undefined>>, request = fetch,
  { keys, files } = { keys: ACCESS_KEY_DIR, files: "/sources/access/files" },
) {
  if (args.length === 1 && args[0] === "--help") return ok(usage);
  const cmd = command(args);
  if (!cmd) return fail(`usage:\n${usage}`, 2);
  const url = configuredHttpUrl(env.PENELOPE_BACKEND_URL, "base");
  const token = env.PENELOPE_BACKEND_TOKEN;
  if (!url || !isBearerToken(token)) return fail("set PENELOPE_BACKEND_URL and PENELOPE_BACKEND_TOKEN in the deployment");
  const client = api(url.href.replace(/\/+$/, ""), token, request);
  try {
    const mounted = onTmpfs(keys);
    if (mounted) sweepOld(keys);
    if (cmd.kind === "list") {
      const recent = await client.list();
      if (mounted) sweepClosed(keys, recent);
      return ok(recent.map(r => summary(keys, r, true)).join("\n") || "No requests.");
    }
    if (cmd.kind === "ssh" && !mounted) {
      // A disabled deployment has no volume either. Give its actual reason.
      await client.list();
      return fail(`${ACCESS_KEY_DIR} must be mounted on tmpfs`);
    }
    if (mounted && readdirSync(keys).length) sweepClosed(keys, await client.list().catch(() => []));
    if (cmd.kind === "kube") return await submitKube(client, keys, cmd);
    if (cmd.kind === "ssh") return await submitSsh(client, keys, cmd);
    const r = cmd.kind === "withdraw"
      ? await client.one(`/${cmd.id}/withdraw`, { agent: "main" })
      : await client.one(`/${cmd.id}?agent=main`);
    if (r.id !== cmd.id || (cmd.kind === "withdraw" && r.status !== "withdrawn")) return fail("unexpected backend reply");
    if (mounted) sweepClosed(keys, [r]);
    const lines = [summary(keys, r)];
    if (cmd.kind === "show") lines.push(...show(files, r));
    return ok(lines.join("\n"));
  } catch (error) {
    return fail(error instanceof Refusal ? error.message : "could not confirm the request with the backend or read the local files");
  }
}

if (import.meta.main) {
  const result = await runAccess(process.argv.slice(2), process.env);
  process.stdout.write(result.stdout);
  process.stderr.write(result.stderr);
  process.exitCode = result.code;
}
