import { join } from "node:path";

import { accessFingerprint, accessKeyPath, matchesSshGrant, type SshGrant, type SshRequest } from "@penelope/contract/access";

import type { AccessKind } from "./access.ts";
import { HttpError } from "./http.ts";
import type { Attachment } from "./sources.ts";

function sshDetails(request: SshRequest, duration: string) {
  const targets = request.targets.join(", ");
  return {
    title: `ssh: ${targets}（${duration}）`,
    fields: [
      { label: "対象", value: targets, claimed: false },
      { label: "長さ", value: duration, claimed: false },
      { label: "鍵の指紋", value: accessFingerprint(request.public_key), claimed: false },
    ],
  };
}

export function sshAccess(request: SshRequest): AccessKind {
  return {
    checkNew(db) {
      if (db.prepare("SELECT 1 FROM access_requests WHERE json_extract(submission, '$.ssh.public_key') = ?").get(request.public_key)) {
        throw new HttpError(409, "key-reused");
      }
    },
    details: duration => sshDetails(request, duration),
    grant(answer, now) {
      if (answer.kind !== "ssh" || !matchesSshGrant(request, answer.ssh, now)) return;
      return {
        payload: { targets: answer.ssh.hosts.map(h => h.name) },
        attachments: (seq, dir) => sshFiles(request.public_key, answer.ssh, seq, dir),
      };
    },
  };
}

function sshFiles(publicKey: string, grant: SshGrant, seq: number, dir: string): Attachment[] {
  const prefix = join(dir, "access", "files", `${seq}-`);
  const hosts: string[] = [];
  const config: string[] = [];
  for (const { name, address, port, user, host_keys } of grant.hosts) {
    const target = port === 22 ? address : `[${address}]:${port}`;
    for (const key of host_keys) hosts.push(`${target} ${key}`);
    config.push(`Host ${name}`, `  HostName ${address}`, `  Port ${port}`, `  User ${user}`);
  }
  config.push(
    "Host *",
    `  IdentityFile ${accessKeyPath(publicKey)}`,
    `  CertificateFile ${prefix}cert.pub`,
    "  IdentitiesOnly yes",
    "  IdentityAgent none",
    `  UserKnownHostsFile ${prefix}known_hosts`,
    "  GlobalKnownHostsFile /dev/null",
    "  StrictHostKeyChecking yes",
    "  UpdateHostKeys no",
  );
  const file = (name: string, lines: string[]) => ({ name, type: "text/plain", data: Buffer.from(lines.join("\n") + "\n") });
  return [file("cert.pub", [grant.certificate]), file("known_hosts", hosts), file("ssh_config", config)];
}
