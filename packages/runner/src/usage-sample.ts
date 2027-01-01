import { calculateCost, type Usage } from "@earendil-works/pi-ai";
import { getBuiltinModels } from "@earendil-works/pi-ai/providers/all";
import { isRfc3339Instant, type UsageKinds, type UsagePurpose, type UsageSample } from "@penelope/contract";

import { NIGHT_REFLECTION } from "./memory-reads.ts";

export const DAY_LOOP_TOOL = "penelope:day-loop-tool";

export type Position = { offset: number; reflection: boolean; model: string };
export type SessionPurpose = Exclude<UsagePurpose, "compaction">;

function object(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function modelName(provider: unknown, id: unknown): string | undefined {
  if (provider === undefined || id === undefined) return "unknown";
  if (typeof provider !== "string" || !provider || provider.includes("/") || typeof id !== "string" || !id) return;
  const ref = `${provider}/${id}`;
  if (ref.length <= 512 && ref.trim() === ref && !/[\p{Cc}\u2028\u2029]/u.test(ref)) return ref;
}

function kinds(value: Record<string, unknown>): UsageKinds | undefined {
  const { input, output, cacheRead, cacheWrite } = value;
  if (typeof input !== "number" || typeof output !== "number" || typeof cacheRead !== "number" || typeof cacheWrite !== "number") return;
  if (![input, output, cacheRead, cacheWrite].every(n => n >= 0 && Number.isFinite(n))) return;
  return { input, output, cache_read: cacheRead, cache_write: cacheWrite };
}

function estimate(usage: Record<string, unknown>, model: string, tool: boolean): UsageKinds | null | undefined {
  let cost = usage.cost;
  if (!tool && model.startsWith("claude-bridge/")) {
    const longWrites = usage.cacheWrite1h;
    if (longWrites !== undefined && (typeof longWrites !== "number" || !Number.isSafeInteger(longWrites) ||
        longWrites < 0 || longWrites > Number(usage.cacheWrite))) return;
    const id = model.slice("claude-bridge/".length);
    const builtin = getBuiltinModels("anthropic").find(m => m.id === id);
    if (!builtin) return null;
    const rates = builtin.cost;
    if (!rates.input && !rates.output && !rates.cacheRead && !rates.cacheWrite) return null;
    cost = calculateCost(builtin, { ...usage, cost: object(cost) ? { ...cost } : {} } as Usage);
  }
  if (cost == null) return null;
  if (!object(cost)) return;
  if (cost.input === undefined && cost.output === undefined && cost.cacheRead === undefined && cost.cacheWrite === undefined) return null;
  const usd = kinds(cost);
  if (!usd) return;
  return Object.values(usd).some(n => n > 0) ? usd : null;
}

export function usageSample(entry: unknown, position: Position, source: SessionPurpose): UsageSample | undefined {
  if (!object(entry)) return;
  if (entry.type === "custom" && entry.customType === NIGHT_REFLECTION) {
    position.reflection = entry.data === true;
    return;
  }
  if (entry.type === "model_change") {
    position.model = modelName(entry.provider, entry.modelId) ?? "unknown";
    return;
  }
  const compaction = entry.type === "compaction";
  const message = entry.type === "message" ? entry.message : entry;
  if (!object(message)) return;
  const loopTool = entry.type === "usage" && entry.kind === DAY_LOOP_TOOL;
  const tool = loopTool || (entry.type === "message" && message.role === "toolResult");
  const assistant = entry.type === "message" && message.role === "assistant";
  if (!assistant && !tool && !compaction && entry.type !== "usage") return;
  const ref = loopTool ? "unknown" : modelName(message.provider, message.model);
  const model = compaction && message.model === undefined ? position.model : ref;
  if (assistant) position.model = model ?? "unknown";
  const { usage } = message;
  if (!model || !isRfc3339Instant(entry.timestamp) || !object(usage)) return;
  const tokens = kinds(usage);
  if (!tokens || !Object.values(tokens).every(Number.isSafeInteger)) return;
  const total = tokens.input + tokens.output + tokens.cache_read + tokens.cache_write;
  if (!total || !Number.isSafeInteger(total)) return;
  const usd = estimate(usage, model, tool);
  if (usd === undefined) return;
  const purpose = compaction ? "compaction" : source === "turn" && position.reflection ? "night" : source;
  return { ended_at: entry.timestamp, model, purpose, tokens, usd };
}
