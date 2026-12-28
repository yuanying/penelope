import { type CSSProperties, type KeyboardEvent, useRef } from "react";

import { type Day, type Period, purposes } from "../model/usage.ts";
import { allUnpriced, dayLabel, describeDay, purposeNames, sinceLabel, tokens } from "./usage.ts";

function ceiling(peak: number) {
  if (!peak) return 1;
  const unit = 10 ** Math.floor(Math.log10(peak));
  for (const step of [1, 2, 2.5, 5]) if (step * unit >= peak) return step * unit;
  return 10 * unit;
}

function modelRuns(days: Day[]) {
  const runs: { start: number; end: number; model: string }[] = [];
  days.forEach(({ main }, index) => {
    if (!main) return;
    const previous = runs.at(-1);
    if (previous?.model === main && previous.end === index - 1) previous.end = index;
    else runs.push({ start: index, end: index, model: main });
  });
  return runs;
}

type PlotProps = { period: Period; shown: number | null; metric: "tokens" | "usd" };

function Plot({ period: { days, first, since, total }, shown, metric }: PlotProps) {
  const money = metric === "usd";
  const blank = money && allUnpriced(total);
  const peak = Math.max(...days.map(({ summary }) => summary[metric]));
  const max = ceiling(money && peak > 0 ? Math.max(0.02, peak) : peak);
  const tick = (n: number) => money ? `$${Number(n.toFixed(2))}` : tokens(n);
  return <>
    <p className="usage-block-title">{money ? "額の目安（API の単価で換算）" : "トークン"}</p>
    <div className="usage-row usage-block" data-metric={metric}>
      <div className="usage-axis">
        {!blank && <span style={{ top: 0 }}>{tick(max)}</span>}
        {!blank && <span style={{ top: "50%" }}>{tick(max / 2)}</span>}
        <span style={{ top: "100%" }}>0</span>
      </div>
      <div className="usage-cols usage-bars">
        {first > 0 && <div className="usage-before" style={{ gridColumn: `1 / span ${first}` }}>
          {money && first >= 4 && <span>{sinceLabel(since)}から記録</span>}
        </div>}
        {blank && <div className="usage-blank"><span>この期間はすべて単価の無いモデルの分です</span></div>}
        {days.map(({ day, summary }, i) => (
          <div key={day} className="usage-col" style={{ gridColumn: i + 1 }} data-on={shown === i || undefined}>
            {purposes.map((purpose) => {
              const value = summary.purposes[purpose][metric];
              return value > 0 && <i key={purpose} className={`usage-${purpose}`} style={{ height: `${value / max * 100}%` }} />;
            })}
            {money && summary.unpriced > 0 && <i className="usage-unpriced" />}
          </div>
        ))}
      </div>
    </div>
  </>;
}

type ChartProps = {
  period: Period;
  pinned: number | null;
  shown: number | null;
  pin: (day: number | null) => void;
  hover: (day: number | null) => void;
};

export function UsageChart({ period, pinned, shown, pin, hover }: ChartProps) {
  const { days, first, names, total } = period;
  const last = days.length - 1;
  const step = days.length === 7 ? 1 : days.length === 30 ? 7 : 14;
  const buttons = useRef<(HTMLButtonElement | null)[]>([]);

  function navigate(event: KeyboardEvent, i: number) {
    let next: number;
    switch (event.key) {
      case "ArrowLeft": next = Math.max(i - 1, first); break;
      case "ArrowRight": next = Math.min(i + 1, last); break;
      case "Home": next = first; break;
      case "End": next = last; break;
      case "Escape": pin(null); return;
      default: return;
    }
    event.preventDefault();
    pin(next);
    buttons.current[next]?.focus();
  }

  return <>
    <div className="usage-chart" style={{ "--usage-days": days.length } as CSSProperties}>
      <div className="usage-plot" aria-hidden>
        <Plot period={period} metric="usd" shown={shown} />
        <Plot period={period} metric="tokens" shown={shown} />
        <div className="usage-row usage-x">
          <span />
          <div className="usage-cols">
            {days.map(({ day, today }, i) => (last - i) % step === 0 && (
              <span key={day} style={{ gridColumn: i + 1 }}>{today ? "今日" : `${Number(day.slice(5, 7))}/${Number(day.slice(8))}`}</span>
            ))}
          </div>
        </div>
        <div className="usage-row usage-ribbon">
          <span className="usage-axis-name">日中の<br />モデル</span>
          <div className="usage-cols">
            {modelRuns(days).map(({ start, end, model }) => (
              <span key={start} style={{ gridColumn: `${start + 1} / ${end + 2}` }} data-late-start={first > last / 2 && start === first || undefined}>
                <span>{names.get(model)}</span>
              </span>
            ))}
          </div>
        </div>
      </div>
      <div className="usage-hits" role="group" aria-label="日ごとの値。左右の矢印で日を移り、Esc で期間の合計に戻ります。"
        onPointerLeave={() => hover(null)}>
        {days.map((day, i) => (
          <button key={day.day} type="button" ref={(button) => { buttons.current[i] = button; }} disabled={i < first}
            tabIndex={i === (pinned ?? last) ? 0 : -1} aria-pressed={pinned === i}
            aria-label={i < first ? `${dayLabel(day)} 記録前` : describeDay(day, names)}
            onClick={() => pin(pinned === i ? null : i)} onKeyDown={(event) => navigate(event, i)}
            onFocus={(event) => { if (event.currentTarget.matches(":focus-visible")) pin(i); }}
            onPointerEnter={(event) => { if (event.pointerType === "mouse") hover(i < first ? null : i); }} />
        ))}
      </div>
    </div>
    <ul className="usage-legend">
      {purposes.map((purpose) => total.purposes[purpose].tokens > 0 && (
        <li key={purpose}><i className={`usage-swatch usage-${purpose}`} />{purposeNames[purpose]}</li>
      ))}
      {total.unpriced > 0 && <li><i className="usage-swatch usage-swatch-unpriced" />単価なし（額に含まない）</li>}
      {first > 0 && <li><i className="usage-swatch usage-swatch-before" />記録前</li>}
    </ul>
  </>;
}
