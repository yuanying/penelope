import assert from "node:assert/strict";
import { afterEach, it } from "node:test";

import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";

import type { UsageResponse, UsageRow } from "@penelope/contract";

import { App } from "../src/ui/App.tsx";
import { FakeBackend } from "./fake-backend.ts";

afterEach(() => {
  cleanup();
  window.history.replaceState(null, "", "/");
});

const input = (n: number) => ({ input: n, output: 0, cache_read: 0, cache_write: 0 });
const turn: UsageRow = { model: "a", purpose: "turn", tokens: input(100), usd: input(1) };

function usage(...lastDays: UsageRow[][]): UsageResponse {
  const days = Array.from({ length: 30 }, (_, i) => ({
    day: `2026-11-${String(i + 1).padStart(2, "0")}`,
    rows: lastDays[i + lastDays.length - 30] ?? [],
  }));
  return {
    time_zone: "Asia/Tokyo", today: "2026-11-30", days,
    since: days.find((day) => day.rows.length)?.day ?? null,
    models: lastDays.length ? [{ ref: "a", name: "Alpha" }] : [],
  };
}

function open(report: UsageResponse | ((path: string) => Response | Promise<Response>)) {
  const backend = new FakeBackend();
  window.history.replaceState(null, "", "/#/usage");
  render(<App fetch={async (path, init) => {
    if (typeof path !== "string" || !path.startsWith("/api/usage?")) return backend.fetch(path, init);
    return typeof report === "function" ? report(path) : Response.json(report);
  }} />);
}

it("keeps the period total when a bar switches the breakdown to one day", async () => {
  open(usage([turn], [{ ...turn, tokens: input(250), usd: input(2) }]));
  await screen.findByRole("row", { name: /日中のターン \$3.00 350/ });
  fireEvent.click(screen.getByRole("button", { name: /11月29日/ }));
  screen.getByRole("row", { name: /日中のターン \$1.00 100/ });
  screen.getByText("$3.00", { selector: "strong" });
  screen.getByText("350", { selector: "strong" });
});

it("includes unpriced tokens but excludes them from the estimate even for the same model and purpose", async () => {
  open(usage([turn, { ...turn, usd: null }]));
  await screen.findByText("単価なしの 100 トークンは額に含まない");
  screen.getByRole("row", { name: /日中のターン 単価なしの分を除いて \$1.00 200/ });
});

it("never calls an unpriced period or day free, including in the bar's accessible name", async () => {
  open(usage([{ ...turn, usd: null }]));
  fireEvent.click(await screen.findByRole("button", { name: /額の目安 単価なし/ }));
  screen.getByRole("row", { name: /日中のターン 単価なし 100/ });
  assert.doesNotMatch(document.body.textContent, /\$0\.00|相当/);
});

it("adds fractional cents before rounding and marks an individual day below one cent", async () => {
  const small = { ...turn, usd: input(0.006) };
  open(usage([small], [small]));
  await screen.findByText("$0.01", { selector: "strong" });
  fireEvent.click(screen.getByRole("button", { name: /前の日/ }));
  screen.getByText("$0.01 未満", { selector: "strong" });
});

it("distinguishes a cent summed across kinds from an amount just below a cent", async () => {
  const cent = {
    ...turn,
    tokens: { ...turn.tokens, output: 10, cache_read: 100 },
    usd: { input: 0.0001, output: 0.0003, cache_read: 0.0096, cache_write: 0 },
  };
  open(usage([cent], [{ ...turn, usd: input(0.0099) }]));
  await screen.findByRole("button", { name: /11月29日.*\$0\.01 相当/ });
  screen.getByRole("button", { name: /11月30日.*\$0\.01 未満/ });
});

it("breaks the daytime model ribbon across days with only night work or no usage", async () => {
  const week = Array<UsageRow[]>(7).fill([turn]);
  open(usage(...week, [{ ...turn, purpose: "night" }], ...week, [], ...week));
  const labels = await screen.findAllByText("Alpha", { selector: "span" });
  assert.equal(labels.length, 3);
});

it("allows an unused day at zero dollars but not a day before recording started", async () => {
  open(usage([turn], []));
  fireEvent.click(await screen.findByRole("button", { name: /11月30日/ }));
  screen.getByText("この日は使っていません。");
  screen.getByText("$0.00", { selector: "strong" });
  assert.ok(screen.getByRole("button", { name: /11月28日.*記録前/ }).matches(":disabled"));
});

it("moves between recorded days with the keyboard and returns to the period on Escape", async () => {
  open(usage([turn], [turn]));
  fireEvent.keyDown(await screen.findByRole("button", { name: /11月30日/ }), { key: "ArrowLeft" });
  const yesterday = screen.getByRole("button", { name: /11月29日/, pressed: true });
  assert.equal(document.activeElement, yesterday);
  fireEvent.keyDown(yesterday, { key: "Escape" });
  screen.getByRole("row", { name: /日中のターン \$2.00 200/ });
});

it("returns focus to the previous-day button even when leaving the first recorded day", async () => {
  open(usage([turn]));
  const previous = await screen.findByRole("button", { name: "前の日" });
  fireEvent.click(previous);
  fireEvent.click(screen.getByRole("button", { name: "期間の合計に戻る" }));
  assert.ok(document.activeElement === previous);
});

it("rounds token counts before choosing their units and decimal places", async () => {
  open(usage([{ ...turn, tokens: input(99_950) }], [{ ...turn, tokens: input(999_950) }], [{ ...turn, tokens: input(99_950_000) }]));
  await screen.findByRole("button", { name: /11月28日.*トークン 100K/ });
  screen.getByRole("button", { name: /11月29日.*トークン 1\.0M/ });
  screen.getByRole("button", { name: /11月30日.*トークン 100M/ });
});

it("shows an empty state when the resident has no record yet", async () => {
  open(usage());
  await screen.findByText("まだ使用量の記録はありません");
});

it("reads the report again after a failure when the owner retries", async () => {
  let failed = true;
  open(() => failed ? new Response(null, { status: 500 }) : Response.json(usage([turn])));
  await screen.findByText("使用量を読み込めませんでした。");
  failed = false;
  fireEvent.click(screen.getByRole("button", { name: "読み直す" }));
  await screen.findByRole("button", { name: /11月30日.*トークン 100/ });
});

it("keeps the last graph while switching ranges and ignores a late response after switching back", async () => {
  let finish!: (response: Response) => void;
  const week = new Promise<Response>((resolve) => { finish = resolve; });
  open((path) => path === "/api/usage?days=30" ? Response.json(usage([turn], [turn])) : week);
  fireEvent.click(await screen.findByRole("button", { name: /11月30日/ }));
  fireEvent.click(screen.getByRole("radio", { name: "7日" }));
  screen.getByRole("button", { name: /11月30日/, pressed: false });
  screen.getByRole("row", { name: /日中のターン \$2.00 200/ });
  fireEvent.click(screen.getByRole("radio", { name: "30日" }));
  await act(async () => finish(new Response(null, { status: 500 })));
  screen.getByRole("row", { name: /日中のターン \$2.00 200/ });
});
