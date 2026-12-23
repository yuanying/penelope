import { request, type IncomingMessage } from "node:http";
import { createInterface } from "node:readline";

import type {
  AgentStatus, ConsoleEvent, ConsoleMessageRequest, ConsoleMessageResponse, ConsoleSettingsRequest, ConsoleSettingsResponse,
} from "@penelope/contract";

function send(
  socketPath: string, signal: AbortSignal, method: "GET" | "POST" | "PUT", path: string, body?: object,
): Promise<IncomingMessage> {
  return new Promise((resolve, reject) => {
    const req = request({
      socketPath, path: `/v1/console/${path}`, signal, agent: false,
      method, headers: body ? { "content-type": "application/json" } : {},
    }, resolve);
    req.on("error", reject);
    req.setTimeout(45_000, () => req.destroy(new Error("console socket timed out")));
    req.end(Buffer.isBuffer(body) ? body : JSON.stringify(body));
  });
}

export async function* stream(socketPath: string, signal: AbortSignal): AsyncGenerator<ConsoleEvent> {
  const response = await send(socketPath, signal, "GET", "stream");
  try {
    if (response.statusCode !== 200) throw new Error(`console stream: HTTP ${response.statusCode}`);
    let event = "";
    for await (const line of createInterface({ input: response, crlfDelay: Infinity })) {
      if (line.startsWith("event: ")) event = line.slice(7);
      if (line.startsWith("data: ") && event) {
        yield { event, data: JSON.parse(line.slice(6)) } as ConsoleEvent;
        event = "";
      }
    }
  } finally {
    response.destroy();
  }
}

type Post = (path: "messages" | "wake", body: ConsoleMessageRequest | { wake_at: string }) =>
  Promise<{ status: number; body: unknown }>;

async function json(response: IncomingMessage) {
  let text = "";
  for await (const chunk of response.setEncoding("utf8")) text += chunk;
  return { status: response.statusCode ?? 0, body: JSON.parse(text) as unknown };
}

export function poster(socketPath: string, signal: AbortSignal): Post {
  return async (path, body) => json(await send(socketPath, signal, "POST", path, body));
}

export function accessClient(socketPath: string) {
  return async (path: string, input?: Buffer) =>
    json(await send(socketPath, AbortSignal.timeout(45_000), input ? "POST" : "GET", path, input));
}

export function reason(body: unknown): string {
  return body && typeof body === "object" && "error" in body && typeof body.error === "string" ? body.error : "";
}

export class ModelRefused extends Error {}

export async function settings(
  socketPath: string, signal: AbortSignal, selection?: ConsoleSettingsRequest,
): Promise<ConsoleSettingsResponse> {
  const { status, body } = await json(await send(socketPath, signal, selection ? "PUT" : "GET", "settings", selection));
  if (selection && status === 400) throw new ModelRefused(reason(body) || "HTTP 400");
  if (status !== 200) throw new Error(`HTTP ${status}`);
  return body as ConsoleSettingsResponse;
}

function accepted(body: unknown): body is ConsoleMessageResponse {
  return typeof body === "object" && body !== null && "held" in body && typeof body.held === "boolean" &&
    "seq" in body && typeof body.seq === "number";
}

export async function submit(text: string, { paused, sleep }: AgentStatus, post: Post) {
  if (text === "/wake") {
    if (paused) return { clear: true, notice: "停止中のため起こせません" };
    if (sleep.state === "awake") return { clear: true, notice: "すでに起きています" };
    if (sleep.state === "falling_asleep") return { clear: true, notice: "記憶を整理している間は起こせません" };
    try {
      const { status } = await post("wake", { wake_at: sleep.wake_at });
      return { clear: true, notice: status === 200 ? "起こしました" : `起こせませんでした (HTTP ${status})` };
    } catch {
      return { clear: true, notice: "起こせたか分かりません。状態を確認してください" };
    }
  }
  const unknown = { clear: false, notice: "受理不明。同じ言葉が届いていないか確認してください。自動では再送しません" };
  try {
    const { status, body } = await post("messages", { text });
    if (status === 202 && accepted(body)) {
      return { clear: true, notice: body.held ? "受け付けました。起きたときに渡します" : "受け付けました" };
    }
    if (status === 409) return { clear: false, notice: "停止中のため送れません" };
    if (status >= 400) return { clear: false, notice: `送れません (HTTP ${status}) ${reason(body)}` };
    return unknown;
  } catch {
    return unknown;
  }
}
