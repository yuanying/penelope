import type { UsageDay, UsageKinds, UsagePurpose, UsageResponse, UsageRow } from "@penelope/contract";

import type { Scene } from "./scenes.ts";

type Scenario = Exclude<Scene["usage"], "fail" | undefined>;
const kinds = (input: number, output: number, cache_read: number, cache_write: number): UsageKinds => ({ input, output, cache_read, cache_write });
const models = {
  opus: { ref: "claude-bridge/claude-opus-5-6", name: "Claude Opus 5.6", price: kinds(5, 25, 0.5, 6.25) },
  sol: { ref: "openai-codex/gpt-6.1-sol", name: "GPT-6.1 Sol", price: kinds(2, 10, 0.1, 2.5) },
  luna: { ref: "openai-codex/gpt-6-luna", name: "GPT-6 Luna", price: kinds(0.1, 0.5, 0.01, 0.125) },
  flash: { ref: "orcarouter/deepseek-v4.1-flash", name: "DeepSeek V4.1 Flash", price: kinds(0.15, 0.6, 0.003, 0) },
  gemma: { ref: "local/gemma-4-31b", name: "Gemma 4 31B（手元）", price: null },
};
type Model = keyof typeof models;

const typical = {
  turn: kinds(380_000, 70_000, 5_800_000, 420_000),
  night: kinds(120_000, 30_000, 1_100_000, 150_000),
  sub_agent: kinds(260_000, 60_000, 3_000_000, 200_000),
  compaction: kinds(150_000, 12_000, 0, 0),
};

function row(model: Model, purpose: UsagePurpose, scale: number): UsageRow {
  const { ref, price } = models[model];
  const amount = (kind: keyof UsageKinds) => Math.round(typical[purpose][kind] * scale);
  const tokens = kinds(amount("input"), amount("output"), amount("cache_read"), amount("cache_write"));
  const usd = price && kinds(tokens.input * price.input / 1e6, tokens.output * price.output / 1e6,
    tokens.cache_read * price.cache_read / 1e6, tokens.cache_write * price.cache_write / 1e6);
  return { model: ref, purpose, tokens, usd };
}

function daytime(scene: Scenario, ago: number): Model[] {
  if (scene === "ordinary") return ago > 11 ? ["opus"] : ago === 11 ? ["opus", "sol"] : ["sol"];
  if (scene === "local") return ["gemma"];
  if (scene === "unpriced") {
    if (ago === 20 || ago === 11) return ["sol", "gemma"];
    if (ago > 11 && ago < 20) return ["gemma"];
  }
  return ["sol"];
}

export function usageResponse(scene: Scenario, now: number, range: number): UsageResponse {
  const date = (ago: number) => new Date(now + 9 * 3_600_000 - ago * 86_400_000).toISOString().slice(0, 10);
  const since = scene === "none" ? null : date(scene === "day2" ? 1 : 119);
  let seed = 20261228;
  function random() {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  }

  const history: UsageDay[] = [];
  for (let ago = 89; ago >= 0; ago--) {
    const day = date(ago);
    const rows: UsageRow[] = [];
    history.push({ day, rows });
    if (!since || day < since || (scene === "ordinary" && ago === 23)) continue;
    const weekend = [0, 6].includes(new Date(day).getUTCDay());
    const spike = scene === "ordinary" && ago === 16;
    const busy = (0.65 + random() * 0.7) * (weekend ? 0.55 : 1) * (ago === 0 ? 0.45 : 1) * (spike ? 3.1 : 1);
    const main = daytime(scene, ago);
    const local = scene === "local" || (scene === "unpriced" && ago >= 14 && ago <= 17);
    for (const model of main) rows.push(row(model, "turn", busy / main.length));
    if (ago > 0) rows.push(row(local ? "gemma" : "luna", "night", 0.8 + random() * 0.4));
    if (spike || random() < 0.45) rows.push(row(local ? "gemma" : "flash", "sub_agent", (0.4 + random() * 0.9) * (spike ? 6 : 1)));
    if (busy > 0.9 || random() < 0.3) rows.push(row(main.at(-1)!, "compaction", spike ? 2 : 1));
  }
  const days = history.slice(-range);
  const used = new Set(days.flatMap(({ rows }) => rows.map(({ model }) => model)));
  return {
    time_zone: "Asia/Tokyo", since, today: date(0), days,
    models: Object.values(models).filter(({ ref }) => used.has(ref)).map(({ ref, name }) => ({ ref, name })),
  };
}
