// The Node clients and backend share this entry point, not the browser bundle (ADR-0138).
import { createHash } from "node:crypto";
import { isIP } from "node:net";

import { isRfc3339Instant } from "./time.ts";

export const ACCESS_KEY_DIR = "/run/penelope/access";
export const ACCESS_APPROVALS_MAX_BYTES = 128 * 1024;
export const ACCESS_RESPONSE_BYTES = 64 * 1024;
export const ACCESS_PENDING_MAX = 5;
export const ACCESS_RECENT = 20;
export const ACCESS_LIFETIME_MS = 24 * 60 * 60_000;
export const ACCESS_MIN_MINUTES = 10;
export const ACCESS_MAX_MINUTES = 480;
export const ACCESS_REASON_MAX = 2000;
export const ACCESS_PLAN_MAX = 500;
export const ACCESS_TARGETS_MAX = 8;
export const ACCESS_HOST_KEYS_MAX = 8;
export const ACCESS_RULES_MAX = 20;
export const ACCESS_RULE_MAX = 500;
export const ACCESS_ID = /^[a-z0-9-]{1,40}$/;
export const ACCESS_NAME = /^[a-z0-9-]{1,63}$/;

export type SshRequest = { public_key: string; targets: string[] };
export type SshHost = { name: string; address: string; port: number; user: string; host_keys: string[] };
export type SshGrant = { certificate: string; hosts: SshHost[] };

export type KubeRequest = { permission: string };
export type KubeGrant = KubeRequest & { context: string };

export type AccessTarget = { kind: "ssh"; ssh: SshRequest } | { kind: "kube"; kube: KubeRequest };
export type AccessRequestFields = {
  duration_minutes: number;
  reason: string;
  plan: string | null;
  review: "done" | "none";
};
export type AccessSubmission = AccessRequestFields & AccessTarget & { agent: "main" };
export type AccessGrant = { decision: "granted"; valid_before: string; rules?: string[] } & (
  | { kind: "ssh"; ssh: SshGrant }
  | { kind: "kube"; kube: KubeGrant }
);
export type AccessResponse = { version: 1; id: string } & (
  | { kind: AccessTarget["kind"]; decision: "denied"; reason: string }
  | AccessGrant
);
export type AccessStatus = "pending" | "withdrawn" | "expired" | AccessResponse["decision"];
export type AccessRequest = AccessRequestFields & AccessTarget & {
  version: 1; id: string; agent: string; status: AccessStatus; created_at: string; expires_at: string; response?: AccessResponse;
};
export type AccessList = { version: 1; requests: AccessRequest[] };

export type ConsoleApproval = {
  origin: "access"; id: string; status: AccessStatus; requested_at: string; expires_at: string;
  title: string;
  fields: { label: string; value: string; claimed: boolean }[];
  outcome?: { at: string; until?: string; reason?: string };
  answer: "elsewhere";
};

export type AccessApproval = Omit<ConsoleApproval, "outcome"> & {
  agent: string;
  outcome?: { at: string; until?: string };
};
export type AccessApprovals = { items: AccessApproval[] | null };

function object(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function only(value: object, ...fields: string[]): boolean {
  return Object.keys(value).every(k => fields.includes(k));
}

function text(value: unknown, max: number): value is string {
  return typeof value === "string" && value.length <= 2 * max && [...value].length <= max;
}

function name(value: unknown): value is string {
  return typeof value === "string" && ACCESS_NAME.test(value);
}

function plan(value: unknown): boolean {
  if (value === null) return true;
  if (!text(value, ACCESS_PLAN_MAX) || !/^https:\/\//i.test(value) || /[\s\x00-\x1f]/.test(value)) return false;
  return URL.canParse(value);
}

// Require canonical base64: another spelling of the same key must not bypass the reuse check.
function keyBlob(line: string): Buffer {
  return Buffer.from(line.slice(line.indexOf(" ") + 1), "base64");
}

function publicKey(line: unknown): line is string {
  if (typeof line !== "string" || !/^ssh-ed25519 [A-Za-z0-9+/]{68}$/.test(line)) return false;
  const blob = keyBlob(line);
  return blob.readUInt32BE(0) === 11 && blob.subarray(4, 15).equals(Buffer.from("ssh-ed25519")) && blob.readUInt32BE(15) === 32;
}

/** Both the file name and OpenSSH fingerprint hash the decoded public key blob. */
export function accessKeyPath(key: string): string {
  return `${ACCESS_KEY_DIR}/${createHash("sha256").update(keyBlob(key)).digest("hex")}`;
}

export function accessFingerprint(key: string): string {
  return `SHA256:${createHash("sha256").update(keyBlob(key)).digest("base64").replace(/=+$/, "")}`;
}

function sshRequest(value: unknown): value is SshRequest {
  return object(value) && only(value, "targets", "public_key") && publicKey(value.public_key) &&
    Array.isArray(value.targets) && value.targets.length > 0 && value.targets.length <= ACCESS_TARGETS_MAX &&
    value.targets.every(name) && new Set(value.targets).size === value.targets.length;
}

function hostKey(value: unknown): boolean {
  if (typeof value !== "string" || !/^[a-zA-Z0-9][a-zA-Z0-9@._+-]* [a-zA-Z0-9+/]+=*$/.test(value)) return false;
  return keyBlob(value).toString("base64") === value.slice(value.indexOf(" ") + 1);
}

function host(value: unknown): value is SshHost {
  return object(value) && only(value, "name", "address", "port", "user", "host_keys") && name(value.name) &&
    typeof value.address === "string" && !value.address.includes("%") && isIP(value.address) !== 0 &&
    typeof value.port === "number" && Number.isInteger(value.port) && value.port >= 1 && value.port <= 65535 &&
    typeof value.user === "string" && /^[a-z_][a-z0-9_-]{0,31}$/.test(value.user) &&
    Array.isArray(value.host_keys) && value.host_keys.length > 0 && value.host_keys.length <= ACCESS_HOST_KEYS_MAX && value.host_keys.every(hostKey);
}

const CERT_TYPE = "ssh-ed25519-cert-v01@openssh.com";

// OpenSSH PROTOCOL.certkeys: read the outer fields only. The target sshd, not
// the backend, knows the CA and checks the signature, principals and options.
function certificate(line: unknown): { key: Buffer; before: bigint } | undefined {
  if (typeof line !== "string" || !line.startsWith(`${CERT_TYPE} `)) return;
  const blob = keyBlob(line);
  if (blob.toString("base64") !== line.slice(CERT_TYPE.length + 1)) return;
  let offset = 0;
  function field() {
    const size = blob.readUInt32BE(offset);
    offset += 4;
    const start = offset;
    offset += size;
    if (offset > blob.length) throw new RangeError();
    return blob.subarray(start, offset);
  }
  try {
    if (!field().equals(Buffer.from(CERT_TYPE))) return;
    field(); // nonce
    const key = field();
    if (key.length !== 32) return;
    offset += 8 + 4; // serial and type
    field(); // key ID
    field(); // principals
    offset += 8; // valid after
    const before = blob.readBigUInt64BE(offset);
    offset += 8;
    field(); // critical options
    field(); // extensions
    field(); // reserved
    if (!field().length || !field().length || offset !== blob.length) return; // CA key and signature
    return { key, before };
  } catch (error) {
    if (!(error instanceof RangeError)) throw error;
  }
}

function sshGrant(value: unknown): value is SshGrant {
  return object(value) && only(value, "certificate", "hosts") && certificate(value.certificate) !== undefined &&
    Array.isArray(value.hosts) && value.hosts.length > 0 && value.hosts.length <= ACCESS_TARGETS_MAX && value.hosts.every(host) &&
    new Set(value.hosts.map(h => h.name)).size === value.hosts.length;
}

function permission(value: unknown): value is string {
  return typeof value === "string" && /^[a-z0-9][a-z0-9-]{0,39}$/.test(value);
}

function kubeRequest(value: unknown): value is KubeRequest {
  return object(value) && only(value, "permission") && permission(value.permission);
}

function kubeGrant(value: unknown): value is KubeGrant {
  return object(value) && only(value, "permission", "context") && permission(value.permission) &&
    typeof value.context === "string" && value.context.length > 0;
}

export const ACCESS_KINDS = {
  ssh: { request: sshRequest, grant: sshGrant },
  kube: { request: kubeRequest, grant: kubeGrant },
};

function knownKind(value: unknown): value is keyof typeof ACCESS_KINDS {
  return typeof value === "string" && Object.hasOwn(ACCESS_KINDS, value);
}

export function isAccessSubmission(value: unknown): value is AccessSubmission {
  return object(value) && value.agent === "main" && knownKind(value.kind) &&
    only(value, "agent", "kind", "duration_minutes", "reason", "plan", "review", value.kind) &&
    typeof value.duration_minutes === "number" && Number.isInteger(value.duration_minutes) &&
    value.duration_minutes >= ACCESS_MIN_MINUTES && value.duration_minutes <= ACCESS_MAX_MINUTES &&
    text(value.reason, ACCESS_REASON_MAX) && !!value.reason.trim() && !value.reason.includes("\0") && plan(value.plan) &&
    (value.review === "done" || value.review === "none") && ACCESS_KINDS[value.kind].request(value[value.kind]);
}

export function isAccessResponse(value: unknown): value is AccessResponse {
  if (!object(value) || value.version !== 1 || typeof value.id !== "string" || !ACCESS_ID.test(value.id) || !knownKind(value.kind)) return false;
  if (value.decision === "denied") {
    return only(value, "version", "id", "kind", "decision", "reason") && text(value.reason, ACCESS_REASON_MAX);
  }
  return value.decision === "granted" && only(value, "version", "id", "kind", "decision", "valid_before", "rules", value.kind) &&
    isRfc3339Instant(value.valid_before) && (value.rules === undefined || (Array.isArray(value.rules) &&
      value.rules.length <= ACCESS_RULES_MAX && value.rules.every(rule => text(rule, ACCESS_RULE_MAX)))) &&
    ACCESS_KINDS[value.kind].grant(value[value.kind]);
}

function status(value: unknown): value is AccessStatus {
  return value === "pending" || value === "expired" || value === "withdrawn" || value === "granted" || value === "denied";
}

export function isAccessRequest(value: unknown): value is AccessRequest {
  if (!object(value)) return false;
  const { version, agent, id, status: state, created_at, expires_at, response, ...submission } = value;
  if (version !== 1 || !name(agent) || typeof id !== "string" || !ACCESS_ID.test(id) || !status(state) ||
      !isRfc3339Instant(created_at) || !isRfc3339Instant(expires_at) || !isAccessSubmission({ ...submission, agent: "main" })) return false;
  if (state !== "granted" && state !== "denied") return response === undefined;
  return isAccessResponse(response) && response.id === id && response.kind === submission.kind && response.decision === state;
}

export function isConsoleApproval(value: unknown): value is ConsoleApproval {
  if (!object(value) || value.origin !== "access" || value.answer !== "elsewhere" || typeof value.title !== "string" ||
      typeof value.id !== "string" || !ACCESS_ID.test(value.id) || !status(value.status) ||
      !isRfc3339Instant(value.requested_at) || !isRfc3339Instant(value.expires_at) || !Array.isArray(value.fields) ||
      !value.fields.every(f => object(f) && typeof f.label === "string" && typeof f.value === "string" && typeof f.claimed === "boolean")) return false;
  const { outcome } = value;
  if (value.status === "pending") return outcome === undefined;
  return object(outcome) && isRfc3339Instant(outcome.at) && (outcome.until === undefined || isRfc3339Instant(outcome.until)) &&
    (outcome.reason === undefined || typeof outcome.reason === "string");
}

function utcSeconds(value: string): boolean {
  return value.length === 20 && value[10] === "T" && value.endsWith("Z");
}

function displayApproval(value: unknown): value is AccessApproval {
  if (!object(value) || !name(value.agent) || value.agent.startsWith("-") || !isConsoleApproval(value) ||
      !only(value, "origin", "answer", "id", "agent", "title", "requested_at", "expires_at", "status", "fields", "outcome") ||
      value.id.startsWith("-") ||
      !utcSeconds(value.requested_at) || !utcSeconds(value.expires_at)) return false;
  if (value.status === "pending") return value.fields.every(f => only(f, "label", "value", "claimed"));
  const { outcome } = value;
  if (value.fields.length || !outcome || !utcSeconds(outcome.at)) return false;
  return value.status === "granted"
    ? only(outcome, "at", "until") && outcome.until !== undefined && utcSeconds(outcome.until)
    : only(outcome, "at");
}

export function isAccessApprovals(value: unknown): value is AccessApprovals {
  if (!object(value) || !only(value, "items")) return false;
  const { items } = value;
  if (items === null) return true;
  if (!Array.isArray(items) || items.length > ACCESS_PENDING_MAX + ACCESS_RECENT || !items.every(displayApproval)) return false;
  const pending = items.filter(item => item.status === "pending").length;
  return pending <= ACCESS_PENDING_MAX && items.length - pending <= ACCESS_RECENT &&
    new Set(items.map(item => item.id)).size === items.length;
}

/** Check time and key only after comparing with an already saved response. */
export function matchesSshGrant(request: SshRequest, grant: SshGrant, now: number): boolean {
  const cert = certificate(grant.certificate);
  return !!cert && cert.before * 1000n > BigInt(now) && cert.key.equals(keyBlob(request.public_key).subarray(19)) &&
    grant.hosts.every(h => request.targets.includes(h.name));
}
