// penelope-access is the non-interactive end of the owner tool's kubectl exec.
import type { Readable } from "node:stream";

import { ACCESS_ID, ACCESS_RESPONSE_BYTES } from "@penelope/contract/access";

import { accessClient, reason } from "./client.ts";

type Send = (path: string, input?: Buffer) => Promise<{ status: number; body: unknown }>;
type Result = { code: number; stdout: string; stderr: string };

function failure(code: number, message: string): Result {
  return { code, stdout: "", stderr: "penelope-access: " + message + "\n" };
}

function printable(body: unknown): string {
  // Preserve literal backslashes. JSON.stringify already escapes C0, but
  // uses the short forms for five characters that the protocol writes as \u.
  const short: Record<string, string> = { b: "\b", f: "\f", n: "\n", r: "\r", t: "\t" };
  return JSON.stringify(body).replace(/\\[\\bfnrt]|[\x7f-\x9f\u202a-\u202e\u2066-\u2069]/g, part => {
    if (part === "\\\\") return part;
    const char = short[part.slice(1)] ?? part;
    return "\\u" + char.charCodeAt(0).toString(16).padStart(4, "0");
  });
}

export async function runAccess(args: string[], stdin: Readable, send?: Send): Promise<Result> {
  const [command, id] = args;
  if (!(command === "list" && args.length === 1) &&
      !((command === "show" || command === "respond") && args.length === 2 && id && ACCESS_ID.test(id))) {
    return failure(2, "usage: penelope-access list | show <id> | respond <id>");
  }
  if (!send) return failure(1, "not-enabled");
  try {
    let path = id ? "access/requests/" + id : "access/requests";
    let input: Buffer | undefined;
    if (command === "respond") {
      const chunks: Buffer[] = [];
      let bytes = 0;
      for await (const chunk of stdin) {
        const data = Buffer.from(chunk);
        bytes += data.length;
        if (bytes > ACCESS_RESPONSE_BYTES) return failure(2, "response too large");
        chunks.push(data);
      }
      input = Buffer.concat(chunks);
      path += "/response";
    }
    const { status, body } = await send(path, input);
    if (status === 200) return { code: 0, stdout: printable(body) + "\n", stderr: "" };
    const error = reason(body);
    const code = status === 400 || status === 413 ? 2 : status === 404 ? 3 : status === 409 && error === "closed" ? 4 : 1;
    return failure(code, /^[a-z-]+$/.test(error) ? error : "HTTP " + status);
  } catch {
    return failure(1, command === "respond" ? "result unknown; retry with the same response" : "backend unavailable");
  }
}

if (import.meta.main) {
  const socket = process.env.PENELOPE_CONSOLE_SOCKET?.trim();
  const result = await runAccess(process.argv.slice(2), process.stdin, socket ? accessClient(socket) : undefined);
  if (result.stdout) process.stdout.write(result.stdout);
  if (result.stderr) process.stderr.write(result.stderr);
  process.exitCode = result.code;
}
