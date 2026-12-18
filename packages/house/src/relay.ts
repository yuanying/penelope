import { readFile } from "node:fs/promises";

import type { HouseToolResult } from "@penelope/contract";

import type { McpConfig } from "./config.ts";

const RESPONSE_LIMIT = 8 * 1024 * 1024;

export async function tokenFor(config: McpConfig): Promise<string> {
  return (await readFile(config.relay.tokenFile, "utf8")).trim();
}

export async function relayRequest(send: typeof fetch, url: string, token: string, body?: unknown, signal?: AbortSignal) {
  const timeout = AbortSignal.timeout(30_000);
  const authorization = `Bearer ${token}`;
  const response = await send(url, {
    redirect: "error", signal: signal ? AbortSignal.any([timeout, signal]) : timeout,
    ...(body === undefined
      ? { method: "GET", headers: { authorization } }
      : { method: "POST", headers: { authorization, "content-type": "application/json" }, body: JSON.stringify(body) }),
  });
  const { status } = response;
  if ((status !== 200 && status !== 202) || !response.body) {
    await response.body?.cancel();
    return { status, data: undefined };
  }
  let size = 0;
  const chunks: Uint8Array[] = [];
  for await (const chunk of response.body) {
    size += chunk.byteLength;
    if (size > RESPONSE_LIMIT) throw new Error("relay response too large");
    chunks.push(chunk);
  }
  return { status, data: JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(Buffer.concat(chunks))) as unknown };
}

export function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function contentBlock(value: unknown): boolean {
  if (!isObject(value)) return false;
  switch (value.type) {
    case "text": return typeof value.text === "string";
    case "image":
    case "audio": return typeof value.data === "string" && typeof value.mimeType === "string";
    case "resource_link": return typeof value.uri === "string" && typeof value.name === "string";
    case "resource": return isObject(value.resource) && typeof value.resource.uri === "string" &&
      (typeof value.resource.text === "string" || typeof value.resource.blob === "string");
    default: return false;
  }
}

export function toolResult(data: unknown): HouseToolResult | undefined {
  if (!isObject(data) || !Array.isArray(data.content) || !data.content.every(contentBlock) ||
      (data.structuredContent !== undefined && !isObject(data.structuredContent)) ||
      (data.isError !== undefined && typeof data.isError !== "boolean")) return;
  return { content: data.content, structuredContent: data.structuredContent, isError: data.isError };
}
