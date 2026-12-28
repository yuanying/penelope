import type { UsageKinds, UsagePurpose, UsageResponse, UsageRow } from "@penelope/contract";

export const purposes = ["turn", "sub_agent", "night", "compaction"] as const;
export const kinds = ["input", "output", "cache_read", "cache_write"] as const;

export type Amount = { tokens: number; usd: number; unpriced: number };
export type Summary = Amount & {
  purposes: Record<UsagePurpose, Amount>;
  kinds: Record<keyof UsageKinds, Amount>;
  models: Map<string, Amount & { turnTokens: number }>;
};

const empty = (): Amount => ({ tokens: 0, usd: 0, unpriced: 0 });

function add(amount: Amount, tokens: number, usd: number | null) {
  amount.tokens += tokens;
  if (usd === null) amount.unpriced += tokens;
  else amount.usd += usd;
}

function summarize(rows: UsageRow[]): Summary {
  const total: Summary = {
    ...empty(),
    purposes: { turn: empty(), sub_agent: empty(), night: empty(), compaction: empty() },
    kinds: { input: empty(), output: empty(), cache_read: empty(), cache_write: empty() },
    models: new Map(),
  };
  for (const row of rows) {
    const model = total.models.get(row.model) ?? { ...empty(), turnTokens: 0 };
    total.models.set(row.model, model);
    for (const kind of kinds) {
      const tokens = row.tokens[kind];
      const usd = row.usd?.[kind] ?? null;
      add(total, tokens, usd);
      add(total.purposes[row.purpose], tokens, usd);
      add(total.kinds[kind], tokens, usd);
      add(model, tokens, usd);
      if (row.purpose === "turn") model.turnTokens += tokens;
    }
  }
  return total;
}

export function usagePeriod(data: UsageResponse) {
  const { since, time_zone: timeZone } = data;
  if (since === null) return null;
  const names = new Map(data.models.map(({ ref, name }) => [ref, name]));
  const total = summarize(data.days.flatMap(({ rows }) => rows));
  const models = [...total.models].sort(([, a], [, b]) => b.usd - a.usd || b.tokens - a.tokens);
  const days = data.days.map(({ day, rows }) => {
    const summary = summarize(rows);
    let main: string | undefined;
    let most = 0;
    for (const [ref, { turnTokens }] of summary.models) {
      if (turnTokens > most) {
        main = ref;
        most = turnTokens;
      }
    }
    return { day, summary, main, today: day === data.today };
  });
  const first = days.findIndex(({ day }) => day >= since);
  return { total, models, names, days, first, since, timeZone };
}

export type Period = NonNullable<ReturnType<typeof usagePeriod>>;
export type Day = Period["days"][number];
