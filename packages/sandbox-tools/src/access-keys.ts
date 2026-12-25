import { execFileSync } from "node:child_process";
import { chmodSync, lstatSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, statfsSync } from "node:fs";
import { basename, join } from "node:path";

import {
  ACCESS_LIFETIME_MS, ACCESS_MAX_MINUTES, accessKeyPath, matchesSshGrant, type AccessRequest,
} from "@penelope/contract/access";

const TMPFS_MAGIC = 0x01021994;
const MAX_AGE = ACCESS_LIFETIME_MS + ACCESS_MAX_MINUTES * 60_000;

export function onTmpfs(dir: string): boolean {
  return lstatSync(dir, { throwIfNoEntry: false })?.isDirectory() === true && statfsSync(dir).type === TMPFS_MAGIC;
}

function path(dir: string, publicKey: string) {
  return join(dir, basename(accessKeyPath(publicKey)));
}

// ssh-keygen writes straight to the memory volume. Only the public file
// is read into this process, and neither stream of the child is forwarded.
export function generate(dir: string): string {
  if (!onTmpfs(dir)) throw new Error("missing tmpfs");
  const tmp = mkdtempSync(join(dir, ".new-"));
  try {
    const file = join(tmp, "key");
    execFileSync("/usr/bin/ssh-keygen", ["-q", "-t", "ed25519", "-N", "", "-C", "", "-f", file], { stdio: "ignore" });
    const publicKey = readFileSync(`${file}.pub`, "utf8").trim();
    chmodSync(file, 0o600);
    renameSync(file, path(dir, publicKey));
    return publicKey;
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
}

export function discard(dir: string, publicKey: string) {
  rmSync(path(dir, publicKey), { force: true });
}

export function present(dir: string, publicKey: string) {
  return lstatSync(path(dir, publicKey), { throwIfNoEntry: false })?.isFile() === true;
}

// The list is bounded. A lost POST answer, an interrupted keygen or a
// request no longer in the list must not leave keys for the Pod's lifetime.
export function sweepOld(dir: string) {
  const cutoff = Date.now() - MAX_AGE;
  for (const name of readdirSync(dir)) {
    if (!/^(?:[0-9a-f]{64}|\.new-[A-Za-z0-9]{6})$/.test(name)) continue;
    const file = join(dir, name);
    const stat = lstatSync(file, { throwIfNoEntry: false });
    if (stat && stat.mtimeMs <= cutoff) rmSync(file, { force: true, recursive: name.startsWith(".new-") });
  }
}

export function sweepClosed(dir: string, requests: AccessRequest[]) {
  const now = Date.now();
  for (const request of requests) {
    if (request.kind !== "ssh" || request.status === "pending") continue;
    const { response, ssh } = request;
    if (response?.decision === "granted" && response.kind === "ssh" && Date.parse(response.valid_before) > now &&
        matchesSshGrant(ssh, response.ssh, now)) continue;
    discard(dir, ssh.public_key);
  }
}
