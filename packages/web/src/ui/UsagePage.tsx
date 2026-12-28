import { Banner } from "@astryxdesign/core/Banner";
import { Button } from "@astryxdesign/core/Button";
import { EmptyState } from "@astryxdesign/core/EmptyState";
import { Heading } from "@astryxdesign/core/Heading";
import { Icon } from "@astryxdesign/core/Icon";
import { IconButton } from "@astryxdesign/core/IconButton";
import { SegmentedControl, SegmentedControlItem } from "@astryxdesign/core/SegmentedControl";
import { useEffect, useRef, useState } from "react";
import { flushSync } from "react-dom";

import type { UsagePurpose, UsageRange } from "@penelope/contract";

import type { Api } from "../model/api.ts";
import { type Amount, kinds, type Period, purposes, usagePeriod } from "../model/usage.ts";
import { ChevronLeftIcon, ChevronRightIcon } from "./icons.tsx";
import { allUnpriced, dayLabel, describeDay, estimate, excluded, kindNames, purposeNames, sinceLabel, tokens } from "./usage.ts";
import { UsageChart } from "./UsageChart.tsx";
import { words } from "./words.ts";

const ranges: UsageRange[] = [7, 30, 90];
type Tables = { purpose: boolean; model: boolean; kind: boolean };
type Report = { status: "loading" | "ready"; period: Period | null } | { status: "failed"; period: null };

export function UsagePage({ api }: { api: Api }) {
  const [request, setRequest] = useState<{ range: UsageRange }>({ range: 30 });
  const [{ status, period }, setReport] = useState<Report>({ status: "loading", period: null });
  const [open, setOpen] = useState<Tables>({ purpose: true, model: false, kind: false });

  useEffect(() => {
    let current = true;
    void api.usage(request.range).then(
      (data) => { if (current) setReport({ status: "ready", period: usagePeriod(data) }); },
      () => { if (current) setReport({ status: "failed", period: null }); },
    );
    return () => { current = false; };
  }, [api, request]);

  function read(range: UsageRange) {
    setReport({ status: "loading", period });
    setRequest({ range });
  }

  return (
    <div className="page">
      <section className="page-body usage-page" aria-label={words.places.usage}>
        <div className="status-toolbar">
          <Heading level={1}>{words.places.usage}</Heading>
          {period && <SegmentedControl label="期間" value={String(request.range)} onChange={(value) => {
            const range = ranges.find((r) => String(r) === value);
            if (range) read(range);
          }}>
            {ranges.map((range) => <SegmentedControlItem key={range} value={String(range)} label={`${range}日`} />)}
          </SegmentedControl>}
        </div>
        {status === "failed" && <div className="usage-failed">
          <Banner role="alert" status="error" title="使用量を読み込めませんでした。" />
          <Button label="読み直す" variant="secondary" onClick={() => read(request.range)} />
        </div>}
        {status === "loading" && !period && <p role="status" className="muted">読み込み中…</p>}
        {status === "ready" && !period && <EmptyState title="まだ使用量の記録はありません" headingLevel={2}
          description="エージェントが動くと、日ごとのトークン量と、API の単価に換算した額の目安がここに並びます。" />}
        {period && <Usage key={request.range} period={period} loading={status === "loading"} open={open}
          onToggle={(table, value) => setOpen((old) => ({ ...old, [table]: value }))} />}
      </section>
    </div>
  );
}

function Usage({ period, loading, open, onToggle }: {
  period: Period;
  loading: boolean;
  open: Tables;
  onToggle: (table: keyof Tables, value: boolean) => void;
}) {
  const { days, first, since, names, total, timeZone } = period;
  const [pinned, setPinned] = useState<number | null>(null);
  const [hover, setHover] = useState<number | null>(null);
  const [announcement, setAnnouncement] = useState("");
  const previous = useRef<HTMLButtonElement>(null);
  const shown = hover ?? pinned;
  const day = shown === null ? undefined : days[shown];
  const focus = day?.summary ?? total;
  const periodLabel = `直近 ${days.length} 日${first > 0 ? `（記録は ${sinceLabel(since)}から）` : ""}`;
  const label = day ? dayLabel(day) : periodLabel;
  const cache = total.kinds.cache_read;
  const note = excluded(total);

  function pin(index: number | null) {
    setHover(null);
    setPinned(index);
    setAnnouncement("");
  }

  function step(index: number) {
    pin(index);
    setAnnouncement(describeDay(days[index]!, names));
  }

  function returnToTotal() {
    flushSync(() => pin(null));
    previous.current?.focus();
  }

  return <>
    <div className="usage-summary">
      <p className="usage-summary-label">
        {periodLabel}<span role="status">{loading ? " ・ 新しい期間を読み込み中…" : ""}</span>
      </p>
      <div className="usage-figures">
        <div className="usage-figure">
          <span>額の目安</span>
          <strong>{estimate(total)}{!allUnpriced(total) && <small> 相当</small>}</strong>
          {note && <em>{note}</em>}
        </div>
        <div className="usage-figure">
          <span>トークン</span>
          <strong>{tokens(total.tokens)}</strong>
          {total.tokens > 0 && <em>
            うちキャッシュ読み {Math.round(cache.tokens / total.tokens * 100)}%
            {total.usd > 0 && `（額では ${Math.round(cache.usd / total.usd * 100)}%）`}
          </em>}
        </div>
      </div>
    </div>

    <UsageChart period={period} loading={loading} pinned={pinned} shown={shown} pin={pin} hover={setHover} />

    <div className="usage-day" inert={loading}>
      {day ? <>
        <p className="usage-day-name">
          {label}
          {day.main && <span>日中のモデル {names.get(day.main)}</span>}
        </p>
        <p className="usage-day-values">
          <strong>{estimate(focus)}</strong>{focus.tokens > 0 && !allUnpriced(focus) && <small> 相当</small>} ・ <strong>{tokens(focus.tokens)}</strong><small> トークン</small>
        </p>
        <p className="usage-day-note">{focus.tokens ? excluded(focus) : "この日は使っていません。"}</p>
      </> : <>
        <p className="usage-day-name">日を選んでいません</p>
        <p className="usage-day-values usage-day-hint">棒を押すか「前の日」を押すと、その日の値と内訳が出ます。</p>
      </>}
      <div className="usage-day-steps">
        <IconButton ref={previous} label="前の日" icon={<Icon icon={ChevronLeftIcon} />} isDisabled={pinned === first}
          onClick={() => step((pinned ?? days.length) - 1)} />
        <IconButton label="次の日" icon={<Icon icon={ChevronRightIcon} />} isDisabled={pinned === null || pinned === days.length - 1}
          onClick={() => { if (pinned !== null) step(pinned + 1); }} />
      </div>
      {pinned !== null && <div className="usage-day-back">
        <Button label="期間の合計に戻る" variant="ghost" size="sm" onClick={returnToTotal} />
      </div>}
      <p className="usage-sr" aria-live="polite">{announcement}</p>
    </div>

    <div className="usage-breakdowns">
      <Breakdown title="使いみち" label={label} open={open.purpose} onOpen={(value) => onToggle("purpose", value)}
        rows={purposes.filter((p) => total.purposes[p].tokens).map((p) => ({ key: p, name: purposeNames[p], swatch: p, amount: focus.purposes[p] }))} />
      <Breakdown title="モデル" label={label} open={open.model} onOpen={(value) => onToggle("model", value)}
        rows={period.models.map(([ref]) => ({ key: ref, name: names.get(ref)!, amount: focus.models.get(ref) }))} />
      <Breakdown title="トークンの種類" label={label} open={open.kind} onOpen={(value) => onToggle("kind", value)}
        rows={kinds.filter((k) => total.kinds[k].tokens).map((k) => ({ key: k, name: kindNames[k], amount: focus.kinds[k] }))} />
    </div>
    <p className="muted usage-note">
      額は、各モデルの API の単価で換算した目安です。請求額ではありません。定額の枠で動くモデルは、実際には従量で払っていません。
      単価の登録が無いモデル（手元のモデルなど）は額に含めず、「単価なし」と書きます。日の区切りは{timeZone === "Asia/Tokyo" ? "日本時間" : timeZone}です。
    </p>
  </>;
}

function Breakdown({ title, label, open, onOpen, rows }: {
  title: string;
  label: string;
  open: boolean;
  onOpen: (value: boolean) => void;
  rows: { key: string; name: string; swatch?: UsagePurpose; amount: Amount | undefined }[];
}) {
  return (
    <details className="usage-breakdown" open={open} onToggle={({ currentTarget }) => {
      if (currentTarget.open !== open) onOpen(currentTarget.open);
    }}>
      <summary>
        <ChevronRightIcon width={16} height={16} />
        <span>{title}</span>
        <span className="usage-breakdown-of"> ・ {label}</span>
      </summary>
      <table className="usage-table">
        <thead className="usage-sr"><tr><th scope="col">{title}</th><th scope="col">額の目安</th><th scope="col">トークン</th></tr></thead>
        <tbody>
          {rows.map(({ key, name, swatch, amount }) => (
            <tr key={key} data-zero={!amount?.tokens || undefined}>
              <th scope="row">{swatch && <i className={`usage-swatch usage-${swatch}`} />}{name}</th>
              <td>
                {amount && amount.unpriced > 0 && !allUnpriced(amount) && <>
                  <i className="usage-swatch usage-swatch-unpriced usage-cell-mark" />
                  <span className="usage-sr">単価なしの分を除いて </span>
                </>}
                {amount?.tokens ? estimate(amount) : "—"}
              </td>
              <td>{amount?.tokens ? tokens(amount.tokens) : "—"}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </details>
  );
}
