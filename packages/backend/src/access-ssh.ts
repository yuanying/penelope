import { join } from "node:path";

import { accessFingerprint, accessKeyPath, type AccessRequest, type ConsoleApproval, type SshGrant } from "@penelope/contract/access";

import type { Attachment } from "./sources.ts";

export function sshDetails(request: AccessRequest): Pick<ConsoleApproval, "title" | "fields"> {
  const targets = request.ssh.targets.join(", ");
  const duration = `${request.duration_minutes} 分`;
  return {
    title: `ssh: ${targets}（${duration}）`,
    fields: [
      { label: "対象", value: targets, claimed: false },
      { label: "長さ", value: duration, claimed: false },
      { label: "鍵の指紋", value: accessFingerprint(request.ssh.public_key), claimed: false },
      { label: "理由", value: request.reason, claimed: true },
      { label: "計画", value: request.plan ?? "なし", claimed: true },
      { label: "レビュー", value: request.review === "done" ? "済み" : "未", claimed: true },
    ],
  };
}

export function sshFiles(publicKey: string, grant: SshGrant, seq: number, dir: string): Attachment[] {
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
