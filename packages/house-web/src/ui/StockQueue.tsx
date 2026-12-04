import { useLayoutEffect, useRef } from "react";

import type { HouseOwnerStock } from "@penelope/contract";

import type { StockChange } from "../model/api.ts";
import { stockQueue } from "../model/stock.ts";

const progressWords = { queued: "順番待ち", drawing: "描いています", failed: "描けませんでした" };

export function StockQueue({ stock, busy, change, cancelId, setCancelId }: {
  stock: HouseOwnerStock; busy: boolean; change: (intent: StockChange) => Promise<boolean>;
  cancelId: string | undefined; setCancelId: (id: string | undefined) => void;
}) {
  const queue = stockQueue(stock);
  const failed = queue.some(({ progress }) => progress?.state === "failed");
  const drawing = queue.find(({ progress }) => progress?.state === "drawing");
  const stop = stock.stock_full ? "在庫の上限に達したため描画を停止しています。" : stock.drawer?.state === "unavailable" ? "いまは描画先を使えません。" : undefined;
  const state = stock.drawer?.state === "idle" ? "描き手は待っています。" : stock.drawer?.state === "working" ? "描き手は作業中です。" : "描き手の状況はまだ分かりません。";
  const confirm = useRef<HTMLButtonElement>(null);
  const summary = useRef<HTMLElement>(null);
  const cancelOpener = useRef<HTMLButtonElement>(null);
  useLayoutEffect(() => {
    if (cancelId !== undefined) confirm.current?.focus();
    else if (cancelOpener.current) {
      (cancelOpener.current.isConnected ? cancelOpener.current : summary.current)?.focus();
      cancelOpener.current = null;
    }
  }, [cancelId]);
  return (
    <div className="stock-drawing">
      <p className={stop ? "stock-warning" : undefined}>{stop ?? (drawing ? `描いています ・ ${drawing.label}` : state)}</p>
      <details className="stock-queue">
        <summary ref={summary}>描く順 <small>注文 {stock.orders.length} 件 ・ 残り {stock.orders.reduce((sum, { remaining }) => sum + remaining, 0)} 枚</small></summary>
        <p className="stock-muted">いまの服の自動補充を先に行い、その後で注文を描きます。</p>
        {queue.length ? <ol>
          {queue.map((row) => {
            const progress = row.progress;
            const blocked = row.kind === "order" && row.order.blocked;
            const status = blocked ? "停止中：服・ポーズ・表情の組が変わりました。"
              : stop ? (stock.stock_full ? "停止中：在庫の上限" : "停止中：描画先を使えません")
              : progress ? `${progressWords[progress.state]}${progress.state !== "failed" && progress.eta_seconds !== undefined ? ` ・ あと約 ${progress.eta_seconds} 秒` : ""}` : "順番待ち";
            return <li key={row.key}>
              <div className="stock-queue-row">
                <div>
                  <b>{row.label}</b>
                  <small>{row.kind === "order" ? `注文 ・ 受理済み ${row.order.count - row.order.remaining} 枚 ・ 残り ${row.order.remaining} 枚` : "自動補充"}</small>
                  <small className={blocked || stop || progress?.state === "failed" ? "stock-warning" : undefined}>{status}
                    {row.kind === "order" && !stop && progress?.state === "drawing" && "（残りのうち 1 枚）"}
                  </small>
                </div>
                {row.kind === "order" && <button type="button" hidden={row.order.id === cancelId} disabled={busy}
                  aria-label={`${row.label}の残りを取り消す`}
                  onClick={(event) => { cancelOpener.current = event.currentTarget; setCancelId(row.order.id); }}>残りを取り消す</button>}
              </div>
              {row.kind === "order" && row.order.id === cancelId && <div className="stock-confirm" role="group" aria-label="注文の取り消しを確認">
                <b>残り {row.order.remaining} 枚を取り消しますか？</b>
                <p>描いている途中でも、家が受理していない絵は取り消します。受理済みの絵は残ります。</p>
                <div className="stock-actions">
                  <button ref={confirm} type="button" onClick={() => setCancelId(undefined)}>やめる</button>
                  <button type="button" className="stock-danger" disabled={busy} onClick={async () => {
                    if (await change({ kind: "cancel", orderId: row.order.id })) setCancelId(undefined);
                  }}>取り消す</button>
                </div>
              </div>}
            </li>;
          })}
        </ol> : <p className="stock-muted">表示できる自動補充や注文はありません。</p>}
      </details>
      {failed && <div className="stock-retry">
        <p>描けなかった枠があります。描き直しはこの住人の自動補充と注文の全失敗が対象です。</p>
        <button type="button" disabled={busy} onClick={() => void change({ kind: "retry" })}>描き直しを頼む</button>
      </div>}
    </div>
  );
}
