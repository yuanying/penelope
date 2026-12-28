import type { UsageKinds, UsagePurpose } from "@penelope/contract";

import type { Amount, Day } from "../model/usage.ts";

export const purposeNames: Record<UsagePurpose, string> = {
  turn: "日中のターン", sub_agent: "サブエージェント", night: "夜の整理", compaction: "畳み込み",
};
export const kindNames: Record<keyof UsageKinds, string> = {
  input: "入力", output: "出力", cache_read: "キャッシュ読み", cache_write: "キャッシュ書き",
};

const dollars = new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" });
const date = new Intl.DateTimeFormat("ja-JP", { timeZone: "UTC", month: "long", day: "numeric", weekday: "short" });
const monthDay = new Intl.DateTimeFormat("ja-JP", { timeZone: "UTC", month: "long", day: "numeric" });

export const sinceLabel = (day: string) => monthDay.format(new Date(day));
export function dayLabel({ day, today }: Day) {
  const label = date.format(new Date(day));
  return today ? `今日 ・ ${label}（途中）` : label;
}

export function tokens(n: number) {
  if (n < 1_000) return String(n);
  const millions = Math.round(n / 1_000) >= 1_000;
  const unit = millions ? 1_000_000 : 1_000;
  const tenths = Math.round(n / (unit / 10));
  const value = tenths < 1_000 ? (tenths / 10).toFixed(1) : Math.round(n / unit);
  return `${value}${millions ? "M" : "K"}`;
}

export const allUnpriced = (amount: Amount) => amount.tokens > 0 && amount.unpriced === amount.tokens;

export function estimate(amount: Amount) {
  if (allUnpriced(amount)) return "単価なし";
  if (amount.usd > 0 && amount.usd + Number.EPSILON < 0.01) return "$0.01 未満";
  return dollars.format(amount.usd);
}

export function excluded(amount: Amount) {
  if (amount.unpriced === 0) return;
  if (allUnpriced(amount)) return `${tokens(amount.tokens)} トークンのすべてが、単価の無いモデルの分`;
  return `単価なしの ${tokens(amount.unpriced)} トークンは額に含まない`;
}

export function describeDay(day: Day, names: Map<string, string>) {
  const { summary, main } = day;
  if (!summary.tokens) return `${dayLabel(day)}、使っていません`;
  const note = excluded(summary);
  const money = allUnpriced(summary) ? "単価なし" : `${estimate(summary)} 相当`;
  const parts = [dayLabel(day), `額の目安 ${money}${note ? `（${note}）` : ""}`, `トークン ${tokens(summary.tokens)}`];
  if (main) parts.push(`日中のモデル ${names.get(main)}`);
  return parts.join("、");
}
