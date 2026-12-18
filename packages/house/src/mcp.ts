import { readFile } from "node:fs/promises";

import type { Agent, McpConfig, McpServer } from "./config.ts";
import type { House } from "./house.ts";

export const MCP_VERSION = "2025-11-25";
const INSTRUCTIONS = "Results can be large. Filter them in codemode, or ask a sub-agent to read them and return only a summary.";
const RESPONSE_LIMIT = 8 * 1024 * 1024;

type McpRequest = { config: McpConfig; send: typeof fetch; house: House; agent: Agent; notify: (owner: string) => void };
type Fields = Record<string, unknown>;
type Tool = { name: string; inputSchema: Fields; description: string };

function object(value: unknown): value is Fields {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

async function tokenFor(config: McpConfig): Promise<string> {
  return (await readFile(config.relay.tokenFile, "utf8")).trim();
}

async function post(send: typeof fetch, url: string, token: string, body: Fields) {
  const response = await send(url, {
    method: "POST", redirect: "error", signal: AbortSignal.timeout(30_000),
    headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  if ((response.status !== 200 && response.status !== 202) || !response.body) {
    await response.body?.cancel();
    return;
  }
  let size = 0;
  const chunks: Uint8Array[] = [];
  for await (const chunk of response.body) {
    size += chunk.byteLength;
    if (size > RESPONSE_LIMIT) return;
    chunks.push(chunk);
  }
  return { status: response.status, data: JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(Buffer.concat(chunks))) as unknown };
}

function available(server: McpServer): string {
  return `Available in: ${server.rooms.join(", ")}.`;
}

async function list(config: McpConfig, send: typeof fetch, id: string, server: McpServer): Promise<Tool[] | undefined> {
  const token = await tokenFor(config);
  if (!token) return;
  const response = await post(send, `${config.relay.url}/v1/servers/${id}/tools/list`, token, {});
  if (response?.status !== 200) return;
  const { data } = response;
  if (!object(data) || !Array.isArray(data.tools)) return;
  const names = new Set<string>();
  const tools: Tool[] = [];
  for (const tool of data.tools) {
    if (!object(tool) || typeof tool.name !== "string" || names.has(tool.name)) return;
    names.add(tool.name);
    if (!server.tools.has(tool.name)) continue;
    if (!object(tool.inputSchema) || tool.inputSchema.type !== "object") return;
    if (tool.description !== undefined && typeof tool.description !== "string") return;
    tools.push({
      name: `${id}__${tool.name}`, inputSchema: tool.inputSchema,
      description: [available(server), INSTRUCTIONS, tool.description].filter(Boolean).join(" "),
    });
  }
  return tools;
}

function contentBlock(value: unknown): boolean {
  if (!object(value)) return false;
  switch (value.type) {
    case "text": return typeof value.text === "string";
    case "image":
    case "audio": return typeof value.data === "string" && typeof value.mimeType === "string";
    case "resource_link": return typeof value.uri === "string" && typeof value.name === "string";
    case "resource": return object(value.resource) && typeof value.resource.uri === "string" &&
      (typeof value.resource.text === "string" || typeof value.resource.blob === "string");
    default: return false;
  }
}

function failure(text: string) {
  return { isError: true, content: [{ type: "text", text }] };
}

async function call({ config, send, agent, house, notify }: McpRequest, id: string, server: McpServer, name: string, args: Fields) {
  const token = await tokenFor(config).catch(() => undefined);
  const room = house.roomOf(agent);
  if (!room || !server.rooms.includes(room) || !house.allowsEntry(agent, room)) {
    const allowed = server.rooms.some((roomId) => house.allowsEntry(agent, roomId));
    return failure(`${available(server)} ${allowed ? "You are not in one of these rooms." : "You are not allowed to enter any of these rooms."}`);
  }
  if (!token) return failure("The house could not read its relay credentials.");
  const response = await post(send, `${config.relay.url}/v1/servers/${id}/tools/call`, token, {
    resident_id: agent.actor.id, room_id: room, name, arguments: args,
  }).catch(() => undefined);
  if (response?.status === 202) {
    try {
      const approval = house.approvals.record(agent, room, config.relay.url, id, name, response.data);
      notify(agent.owner!.subject);
      const text = `Waiting for owner approval (${approval}). Do not call again. The result will arrive as an event.`;
      return { isError: false, content: [{ type: "text", text }] };
    } catch {
      return failure("The house could not record the approval request.");
    }
  }
  const data = response?.data;
  if (!object(data) || !Array.isArray(data.content) || !data.content.every(contentBlock) ||
      (data.structuredContent !== undefined && !object(data.structuredContent)) ||
      (data.isError !== undefined && typeof data.isError !== "boolean")) {
    return failure("No valid result from the relay. A write may have completed.");
  }
  return { content: data.content, structuredContent: data.structuredContent, isError: data.isError };
}

export function rpcError(id: string | number | null, code: number, message: string) {
  return { jsonrpc: "2.0", id, error: { code, message } };
}

export async function handleMcp(request: McpRequest, message: unknown) {
  const { config, send } = request;
  if (!object(message) || message.jsonrpc !== "2.0" || typeof message.method !== "string") return rpcError(null, -32600, "Invalid Request");
  const { method, id, params = {} } = message;
  if (id === undefined) return;
  if (typeof id !== "string" && typeof id !== "number") return rpcError(null, -32600, "Invalid Request");
  const ok = (result: unknown) => ({ jsonrpc: "2.0", id, result });
  const invalid = () => rpcError(id, -32602, "Invalid params");
  if (!object(params)) return invalid();
  switch (method) {
    case "initialize":
      if (typeof params.protocolVersion !== "string" || !object(params.capabilities) || !object(params.clientInfo) ||
          typeof params.clientInfo.name !== "string" || typeof params.clientInfo.version !== "string") return invalid();
      return ok({ protocolVersion: MCP_VERSION, serverInfo: { name: "penelope-house", version: "1" }, capabilities: { tools: {} }, instructions: INSTRUCTIONS });
    case "ping": return ok({});
    case "tools/list": {
      if (params.cursor !== undefined) return invalid();
      const placed = [...config.servers].filter(([, server]) => server.rooms.length && server.tools.size);
      const lists = await Promise.all(placed.map(([serverId, server]) => list(config, send, serverId, server).catch(() => undefined)));
      if (lists.length && lists.every((tools) => !tools)) return rpcError(id, -32603, "Cannot list tools");
      return ok({ tools: lists.flatMap((tools) => tools ?? []) });
    }
    case "tools/call": {
      const { name, arguments: args = {} } = params;
      if (typeof name !== "string" || !object(args)) return invalid();
      const separator = name.indexOf("__");
      const upstream = name.slice(0, separator);
      const tool = name.slice(separator + 2);
      const server = config.servers.get(upstream);
      if (separator < 1 || !server?.rooms.length || !server.tools.has(tool)) return rpcError(id, -32602, "Unknown tool");
      try {
        return ok(await call(request, upstream, server, tool, args));
      } catch {
        return rpcError(id, -32603, "Cannot verify room membership");
      }
    }
    default: return rpcError(id, -32601, "Method not found");
  }
}
