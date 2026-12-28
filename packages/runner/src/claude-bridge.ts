import { readFile, stat } from "node:fs/promises";
import { join } from "node:path";

import type { Api, Model } from "@earendil-works/pi-ai";
import { isContextOverflow, isRetryableAssistantError } from "@earendil-works/pi-ai/compat";
import type { ExtensionFactory } from "@earendil-works/pi-coding-agent";
import { type ClaudeLimitReportRequest, modelRef } from "@penelope/contract";
import type { Backend, Without } from "@penelope/sandbox-client";

export const CLAUDE_BRIDGE_PROVIDER = "claude-bridge";
const ENTRYPOINT = "/opt/penelope/runner/claude-bridge/node_modules/pi-claude-bridge/src/index.ts";

type Env = Readonly<Record<string, string | undefined>>;
export type ClaudeBridgeConfig = { entrypoint: string; claudeDir: string } | { problem: string };

export function readClaudeBridgeConfig(env: Env, home: string): ClaudeBridgeConfig | undefined {
  if (env.PENELOPE_CLAUDE_BRIDGE !== "on") return undefined;
  if (!/^sk-ant-oat01-\S+$/.test(env.CLAUDE_CODE_OAUTH_TOKEN ?? "")) {
    return { problem: "CLAUDE_CODE_OAUTH_TOKEN must be set to the Sentinel surrogate" };
  }
  const claudeDir = join(home, ".penelope", "claude-bridge");
  if (env.CLAUDE_CONFIG_DIR !== claudeDir) return { problem: "CLAUDE_CONFIG_DIR must point to the dedicated directory under HOME" };
  for (const name of ["NODE_EXTRA_CA_CERTS", "SSL_CERT_FILE"]) {
    if (!env[name]) return { problem: `${name} must point to the Sentinel CA bundle` };
  }
  // The extension forwards the runner's environment to Claude Code.
  for (const name of [
    "ANTHROPIC_BASE_URL", "ANTHROPIC_API_KEY", "ANTHROPIC_AUTH_TOKEN",
    "CLAUDE_CODE_USE_BEDROCK", "CLAUDE_CODE_USE_VERTEX", "CLAUDE_CODE_USE_FOUNDRY",
    "HTTP_PROXY", "HTTPS_PROXY", "ALL_PROXY", "http_proxy", "https_proxy", "all_proxy",
    "CLAUDE_BRIDGE_DEBUG", "CLAUDE_BRIDGE_TRACE_DIR", "CLAUDE_BRIDGE_TRACE_PROXY", "CLAUDE_BRIDGE_RECORD_STREAM",
  ]) {
    if (env[name]) return { problem: `${name} must be unset when using Claude bridge` };
  }
  return { entrypoint: ENTRYPOINT, claudeDir };
}

async function jsonObject(path: string): Promise<Record<string, unknown> | undefined> {
  try {
    const data: unknown = JSON.parse(await readFile(path, "utf8"));
    if (data && typeof data === "object" && !Array.isArray(data)) return data as Record<string, unknown>;
  } catch {
    // Neither parse errors nor the file contents are safe to log.
  }
  return undefined;
}

export async function bridgeExtensionPath(config: ClaudeBridgeConfig | undefined, agentDir: string, log: (line: string) => void): Promise<string | undefined> {
  if (!config) return undefined;
  const skip = (reason: string) => { log(`Claude bridge disabled: ${reason}`); return undefined; };
  if ("problem" in config) return skip(config.problem);
  try {
    if (!(await stat(config.entrypoint)).isFile()) return skip("extension entrypoint is not a file");
  } catch (error) {
    return skip((error as NodeJS.ErrnoException).code === "ENOENT" ? "extension entrypoint not found" : "cannot read extension entrypoint");
  }
  const settings = await jsonObject(join(agentDir, "claude-bridge.json"));
  const provider = settings?.provider as Record<string, unknown> | undefined;
  if (!provider || (provider.plan !== "max" && provider.plan !== "pro") || provider.systemPromptPreset !== false ||
      provider.strictMcpConfig !== true || provider.autoMemoryEnabled !== false || provider.longContextExtraUsage !== false ||
      provider.pathToClaudeCodeExecutable !== undefined) {
    return skip("claude-bridge.json is missing or does not match the deployment configuration");
  }
  const claudeSettings = await jsonObject(join(config.claudeDir, "settings.json"));
  if (!claudeSettings || Object.keys(claudeSettings).length !== 0) return skip("the dedicated Claude Code settings.json must be an empty object");
  return config.entrypoint;
}

export function isBridgeModel(ref: string): boolean {
  return ref.startsWith(`${CLAUDE_BRIDGE_PROVIDER}/`);
}

export function bridgeModels(models: readonly Model<Api>[], selected: ReadonlySet<string> = new Set()): Model<Api>[] {
  const bridge = models.filter(model => model.provider === CLAUDE_BRIDGE_PROVIDER && model.api === CLAUDE_BRIDGE_PROVIDER);
  return ["opus", "sonnet"].flatMap(family => {
    const pattern = new RegExp(`^claude-${family}-(\\d+)-(\\d+)$`);
    const versions = bridge.flatMap(model => {
      const match = pattern.exec(model.id);
      return match ? [{ model, major: Number(match[1]), minor: Number(match[2]) }] : [];
    });
    versions.sort((a, b) => b.major - a.major || b.minor - a.minor);
    return versions.filter(({ model }, index) => index < 2 || selected.has(modelRef(model))).map(({ model }) => model);
  });
}

export function claudeLimits(headers: Record<string, string>, observed: number): Without<ClaudeLimitReportRequest>[] {
  const limits: Without<ClaudeLimitReportRequest>[] = [];
  for (const window of ["5h", "7d"] as const) {
    const prefix = `anthropic-ratelimit-unified-${window}-`;
    const ratio = headers[prefix + "utilization"]?.trim();
    const seconds = headers[prefix + "reset"]?.trim();
    if (!ratio || !/^(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/i.test(ratio) || !seconds || !/^\d+$/.test(seconds)) continue;
    const utilization = Number(ratio);
    const reset = Number(seconds);
    const duration = window === "5h" ? 5 * 3600 : 7 * 86400;
    if (!Number.isFinite(utilization) || utilization > 1.5 || !Number.isSafeInteger(reset) || reset <= 0 ||
        reset * 1000 <= observed || reset * 1000 > observed + (duration + 300) * 1000) continue;
    limits.push({
      window, observed_at: new Date(observed).toISOString(), utilization: Math.min(utilization, 1),
      reset_at: new Date(reset * 1000).toISOString(),
    });
  }
  return limits;
}

export function claudeLimitExtension(backend: Backend, stop: AbortSignal): ExtensionFactory {
  return (pi) => {
    pi.on("after_provider_response", (event, ctx) => {
      try {
        if (stop.aborted || ctx.model?.provider !== CLAUDE_BRIDGE_PROVIDER) return;
        for (const limit of claudeLimits(event.headers, Date.now())) {
          const signal = AbortSignal.any([stop, AbortSignal.timeout(5_000)]);
          void backend.reportClaudeLimit(limit, signal).catch(() => {});
        }
      } catch {
        // Pi waits for this handler. Never propagate provider data through an extension error.
      }
    });
  };
}

const failure = {
  configuration: "Claude bridge is unavailable. Check the deployment configuration and runner logs.",
  auth: "Claude authentication failed. Check the Sentinel credential and deployment configuration.",
  quota: "The Claude subscription usage limit was reached. Wait for it to reset or change the model setting.",
  rate: "Claude is temporarily rate-limited or the limit type is unknown. Try again later.",
  context: "The Claude request exceeds the context window.",
  transient: "Claude returned a temporary server error. Try again later.",
  other: "The Claude request failed. Check the deployment configuration or try again later.",
} as const;

export class ClaudeBridgeUnavailable extends Error {
  constructor(ref: string) {
    super(`${ref}: ${failure.configuration}`);
  }
}

function safeFailure(error = ""): string {
  if (Object.values(failure).some((reason) => error === reason)) return error;
  if (/^(?:Failed to authenticate|Not logged in)\b|\b(?:API Error|HTTP):? 401\b|\bauthentication_error\b/i.test(error)) return failure.auth;
  // The bridge also prefixes temporary 429s with "Claude quota exceeded". Require a subscription window and reset or an explicit plan-limit message.
  if (/^Claude quota exceeded — rate limit \((?:five_hour|seven_day(?:_[a-z_]+)?|overage)\) — resets \d/i.test(error) ||
      /^(?:You've hit your limit|You're out of extra usage)\s*[·—]\s*resets\b/i.test(error)) return failure.quota;
  if (/\b(?:429|rate limit(?:ed)?)\b/i.test(error)) return failure.rate;
  if (/\b(?:ENOENT|EACCES|Cannot find (?:module|package)|has no credentials|key-unavailable|surrogate-out-of-place)\b/i.test(error) ||
      error.includes("the real key for a surrogate of this host cannot be read")) return failure.configuration;
  return failure.other;
}

export function bridgeFailure(ref: string, error?: string): string {
  return `${ref}: ${safeFailure(error)}`;
}

export const guardBridgeErrors: ExtensionFactory = (pi) => {
  pi.on("message_end", ({ message }) => {
    if (message.role !== "assistant" || message.provider !== CLAUDE_BRIDGE_PROVIDER) return;
    if (message.stopReason === "aborted" && message.errorMessage !== undefined) {
      return { message: { ...message, content: [], errorMessage: "The Claude request was cancelled." } };
    }
    if (message.stopReason !== "error") return;
    let errorMessage = safeFailure(message.errorMessage);
    if (errorMessage === failure.other) {
      if (isContextOverflow(message)) errorMessage = failure.context;
      else if (isRetryableAssistantError(message)) errorMessage = failure.transient;
    }
    // The bridge can put Claude Code's synthetic API error in content, without streaming it as text.
    return { message: { ...message, content: [], errorMessage } };
  });
};
