import { readFile } from "node:fs/promises";
import { devNull } from "node:os";
import { isAbsolute } from "node:path";

import { createMcpExtension, type ExtensionFactory, type McpServerEntry } from "@earendil-works/pi-coding-agent";
import { mcpNamespace, StreamableHttpTransport } from "@earendil-works/pi-mcp";
import { Type } from "typebox";
import { Value } from "typebox/value";

type Log = (line: string) => void;

const deployment = Type.Object({ mcpServers: Type.Record(Type.String(), Type.Unknown()) }, { additionalProperties: false });
const exposure = Type.Union([Type.Literal("codemode"), Type.Literal("hidden")]);
const server = Type.Object({
  url: Type.String(),
  headers: Type.Object({ Authorization: Type.String() }, { additionalProperties: false }),
  description: Type.String(),
  exposure: Type.Optional(exposure),
  toolExposure: Type.Optional(Type.Record(Type.String(), exposure, { additionalProperties: false })),
}, { additionalProperties: false });

function parseServer(raw: unknown): McpServerEntry["config"] | string {
  if (!Value.Check(server, raw)) {
    const field = Value.Errors(server, raw)[0]?.instancePath.split("/")[1];
    if (!field) return "expected a server with url, headers and description";
    return Object.hasOwn(server.properties, field) ? `invalid ${field}` : "unsupported server field";
  }
  const url = URL.parse(raw.url);
  if (!/^https:\/\//i.test(raw.url) || !url || url.username || url.password) return "expected an HTTPS URL without credentials";
  if (!raw.description.trim() || /[\r\n\u2028\u2029]/.test(raw.description)) return "expected a one-line description";
  const variable = /^Bearer \$\{([A-Za-z_][A-Za-z0-9_]*)\}$/.exec(raw.headers.Authorization)?.[1];
  if (!variable) return "invalid Authorization reference";
  const surrogate = Object.hasOwn(process.env, variable) && process.env[variable];
  if (!surrogate) return "missing or empty surrogate variable";
  return { ...raw, exposure: raw.exposure ?? "codemode", headers: { Authorization: `Bearer ${surrogate}` } };
}

async function readServers(file: string, log: Log): Promise<McpServerEntry[]> {
  const servers: McpServerEntry[] = [];
  if (!isAbsolute(file)) {
    log("PENELOPE_MCP_CONFIG_FILE: expected an absolute path");
    return servers;
  }
  let raw: unknown;
  try {
    raw = JSON.parse(await readFile(file, "utf8"));
  } catch (error) {
    log(`MCP config ${file}: ${error instanceof SyntaxError ? "invalid JSON" : "cannot read file"}`);
    return servers;
  }
  if (!Value.Check(deployment, raw)) {
    log(`MCP config ${file}: expected only an mcpServers object`);
    return servers;
  }
  const namespaces = new Set<string>();
  for (const [name, value] of Object.entries(raw.mcpServers)) {
    if (!/^[A-Za-z0-9_-]+$/.test(name)) {
      log(`MCP: invalid server name ${JSON.stringify(name)}`);
      continue;
    }
    const namespace = mcpNamespace(name);
    if (namespaces.has(namespace)) {
      log(`MCP ${name}: duplicate namespace ${namespace}`);
      continue;
    }
    const config = parseServer(value);
    if (typeof config === "string") {
      log(`MCP ${name}: ${config}`);
      continue;
    }
    namespaces.add(namespace);
    servers.push({ name, source: file, config });
  }
  return servers;
}

export function deploymentMcp(file: string, log: Log): ExtensionFactory {
  return async (pi) => {
    const servers = await readServers(file, log);
    if (!servers.length) return;
    const mcp = createMcpExtension({
      loadConfig: () => ({ servers, errors: [] }),
      // Server notifications and exception messages can include the response body.
      logPath: devNull,
      createTransport({ name, config }) {
        if (!("url" in config)) throw new Error("Expected an HTTP server");
        return new StreamableHttpTransport({
          url: config.url, headers: config.headers,
          async fetch(input, init) {
            const response = await fetch(input, { ...init, redirect: "error" }).catch((error: unknown) => {
              if (init?.method === "DELETE") log(`MCP ${name}: session termination failed`);
              else if (!init?.signal?.aborted) log(`MCP ${name}: network request failed`);
              throw error;
            });
            if (!response.ok && (init?.method === "POST" || response.status === 401 || response.status === 403)) {
              log(`MCP ${name}: HTTP ${response.status}`);
            }
            return response;
          },
        });
      },
    });
    return mcp({
      ...pi,
      getMcpServers: () => [],
      registerCommand: () => {}, // No /mcp sign-in or changes to the deployment's settings.
      registerPendingNamespace(namespace, ready) {
        void ready.catch(() => log(`MCP ${namespace.name}: connection failed`));
        pi.registerPendingNamespace(namespace, ready);
      },
    });
  };
}
