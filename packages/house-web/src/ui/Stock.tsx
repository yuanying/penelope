import { Icon } from "@astryxdesign/core/Icon";
import { IconButton } from "@astryxdesign/core/IconButton";
import { type KeyboardEvent, useEffect, useLayoutEffect, useRef, useState } from "react";

import { type Expression, EXPRESSIONS, HOUSE_ERRORS, HOUSE_STOCK_ORDER_COUNT_MAX, HOUSE_STOCK_ORDERS_MAX, type HouseOwnerStock, type HouseStockOrderDraft } from "@penelope/contract";

import { type Api, Refused, type StockChange, Unauthorized } from "../model/api.ts";
import { currentPlan, faceName, orderDraft, poolFaces, sampleUrl, type StockPose, type StockRow, stockOutfits, stockRows, validOrder } from "../model/stock.ts";
import { StockPictures } from "./StockPictures.tsx";
import { StockQueue } from "./StockQueue.tsx";
import { words } from "./words.ts";

const mib = new Intl.NumberFormat("ja-JP", { maximumFractionDigits: 1 });
const measure = (bytes: number) => mib.format(bytes / 2 ** 20);
const countMax = HOUSE_STOCK_ORDER_COUNT_MAX;
const orderingReason = {
  [HOUSE_ERRORS.staleSource]: "住人の最新のたんすを確認できないため、注文できません。",
  [HOUSE_ERRORS.drawerUnsupported]: "注文に対応した描き手を確認できません。",
  [HOUSE_ERRORS.orderLimit]: `残っている注文が ${HOUSE_STOCK_ORDERS_MAX} 件に達しました。`,
};

type Props = {
  agent: string; name: string; api: Pick<Api, "stock" | "changeStock">; wide: boolean; phone: boolean;
  onBack: () => void; onClose: () => void;
};
type Feedback = { kind: "done" | "error"; text: string };

export function Stock({ agent, name, api, wide, phone, onBack, onClose }: Props) {
  const heading = useRef<HTMLHeadingElement>(null);
  const drawer = useRef<HTMLDialogElement>(null);
  const [data, setData] = useState<HouseOwnerStock>();
  const [problem, setProblem] = useState<"unavailable" | "failed">();
  const [feedback, setFeedback] = useState<Feedback>();
  const [busy, setBusy] = useState(false);
  const [cancelId, setCancelId] = useState<string>();
  const confirming = data?.orders.some(({ id }) => id === cancelId) ? cancelId : undefined;
  const changing = useRef(false);
  const refresh = useRef<() => Promise<void>>(async () => {});

  useLayoutEffect(() => {
    if (drawer.current && !drawer.current.open) drawer.current.showModal();
    heading.current?.focus();
  }, [wide]);
  useEffect(() => {
    let running: AbortController | undefined;
    const read = async (replace = false) => {
      if (running && !replace) return;
      running?.abort();
      const request = new AbortController();
      running = request;
      const timeout = setTimeout(() => request.abort(), 15_000);
      try {
        const stock = await api.stock(agent, request.signal);
        if (running !== request) return;
        setData(stock);
        setProblem(undefined);
      } catch (error) {
        if (running !== request || error instanceof Unauthorized) return;
        if (error instanceof Refused && error.status === 404) {
          setData(undefined);
          setProblem("unavailable");
        } else {
          setProblem("failed");
        }
      } finally {
        clearTimeout(timeout);
        if (running === request) running = undefined;
      }
    };
    refresh.current = () => read(true);
    void read();
    const interval = setInterval(() => { void read(); }, 5_000);
    return () => {
      clearInterval(interval);
      running?.abort();
      running = undefined;
      refresh.current = async () => {};
    };
  }, [agent, api]);

  const change = async (intent: StockChange): Promise<boolean> => {
    if (changing.current) return false;
    changing.current = true;
    setBusy(true);
    setFeedback(undefined);
    let ok = false;
    let signedOut = false;
    try {
      await api.changeStock(agent, intent);
      ok = true;
      const text = intent.kind === "order" ? `${intent.draft.count} 枚の注文を受け付けました。` : {
        cancel: "注文の残りを取り消しました。", discard: "絵を捨てました。", retry: "描き直しを頼みました。",
      }[intent.kind];
      setFeedback({ kind: "done", text });
    } catch (error) {
      if (error instanceof Unauthorized) {
        signedOut = true;
        return false;
      }
      const specific = error instanceof Refused
        ? Object.hasOwn(orderingReason, error.code) ? orderingReason[error.code as keyof typeof orderingReason]
          : error.status === 400 ? "指定を受け付けられませんでした。" : undefined
        : undefined;
      setFeedback({ kind: "error", text: specific ?? (intent.kind === "order"
        ? "注文できたか確認できません。描く順を確認してから、必要ならもう一度注文してください。"
        : "操作の結果を確認できませんでした。在庫を確認してください。") });
    } finally {
      if (!signedOut) await refresh.current();
      changing.current = false;
      setBusy(false);
    }
    return ok;
  };

  const escape = (event: KeyboardEvent<HTMLElement>) => {
    if (event.key !== "Escape" || event.defaultPrevented || !(event.target instanceof Element)) return;
    const modal = event.target.closest("dialog");
    if (modal && modal !== drawer.current) return;
    const editing = event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229 || event.target.matches("input, select");
    event.preventDefault();
    if (editing) return;
    if (confirming !== undefined) {
      event.stopPropagation();
      setCancelId(undefined);
    } else {
      onBack();
    }
  };
  const content = (
    <>
      <header className="stock-head">
        <button type="button" className="stock-back" onClick={onBack}><span aria-hidden="true">‹</span> プロフィール</button>
        <IconButton icon={<Icon icon="close" />} label="在庫を閉じる" variant="ghost" onClick={onClose} />
        <h2 tabIndex={-1} ref={heading}>{words.stock}</h2>
        <p><span translate="no">{name}</span> ・ オーナーだけに表示</p>
      </header>
      {problem && <div className="stock-notice" role="status">
        {problem === "unavailable" ? "この家では立ち絵の在庫を利用できません。" : "在庫を読み込めませんでした。"}
        {problem === "failed" && <button type="button" onClick={() => void refresh.current()}>もう一度読み込む</button>}
      </div>}
      {!data && !problem && <p className="stock-notice" role="status">在庫を読み込んでいます…</p>}
      {data && <StockView stock={data} agent={agent} busy={busy || !!problem} feedback={feedback} change={change}
        clearFeedback={() => setFeedback(undefined)} cancelId={confirming} setCancelId={setCancelId} />}
    </>
  );
  return wide ? <aside className="stock-pane" aria-label={words.stock} onKeyDown={escape}>{content}</aside> : (
    <dialog ref={drawer} className="stock-pane stock-drawer profile-drawer" aria-label={words.stock}
      closedby={phone ? undefined : "any"} onKeyDown={escape} onCancel={(event) => {
        if (event.target !== event.currentTarget) return;
        event.preventDefault();
        onClose();
      }}>
      {content}
    </dialog>
  );
}

type ViewProps = {
  stock: HouseOwnerStock; agent: string; busy: boolean; feedback: Feedback | undefined;
  change: (intent: StockChange) => Promise<boolean>; clearFeedback: () => void;
  cancelId: string | undefined; setCancelId: (id: string | undefined) => void;
};

function StockView({ stock, agent, busy, feedback, change, clearFeedback, cancelId, setCancelId }: ViewProps) {
  const outfits = stockOutfits(stock);
  const [selected, setSelected] = useState<string>();
  const [search, setSearch] = useState("");
  const [tab, setTab] = useState<"pool" | "poses" | "pictures">("pool");
  const [poseFace, setPoseFace] = useState<Expression>();
  const [draft, setDraft] = useState<HouseStockOrderDraft>();
  const orderOutfit = useRef<HTMLSelectElement>(null);
  const focusOrder = useRef(false);
  useLayoutEffect(() => {
    if (focusOrder.current) {
      focusOrder.current = false;
      orderOutfit.current?.focus();
    }
  }, [draft]);
  const outfit = outfits.find(({ id }) => id === selected) ?? outfits[0];
  const current = outfit !== undefined && outfit.id === stock.status?.outfit_id;
  const mood = stock.status?.mood_face ?? "neutral";
  const visibleFace = poseFace ?? mood;
  const pictures = stock.pictures.filter(({ outfit_id }) => outfit_id === outfit?.id);
  const rows = stockRows(stock, outfit?.id ?? "", pictures, visibleFace);
  const catalog = stock.catalog;
  const pool = catalog ? poolFaces(catalog.poses) : [];
  const disabledReason = !catalog ? "たんすの一覧が届くまで注文できません。"
    : stock.ordering !== "ready" ? orderingReason[stock.ordering]
    : stock.orders.length >= HOUSE_STOCK_ORDERS_MAX ? orderingReason[HOUSE_ERRORS.orderLimit]
    : catalog.poses.length === 0 ? "注文できるポーズがありません。" : undefined;
  const orderable = !disabledReason;
  const chooseOutfit = (id: string) => {
    setSelected(id);
    setDraft((value) => value && { ...value, outfit_id: id });
  };
  const startOrder = (face: Expression | null, pose: StockPose | undefined, count = 1) => {
    if (!outfit || !catalog) return;
    clearFeedback();
    setSelected(outfit.id);
    focusOrder.current = true;
    setDraft(orderDraft(outfit.id, face, pose, Math.min(countMax, count)));
  };
  const offerOrder = () => startOrder(pool.includes(mood) ? mood : pool[0] ?? mood, pool.length ? undefined : catalog?.poses[0]);
  const ask = (row: StockRow) => startOrder(row.face, row.pose, Math.max(1, (row.target ?? 0) - row.unused));
  const searchKey = search.trim().toLocaleLowerCase();

  return (
    <>
      <div className="stock-toolbar">
        <span className="stock-meter"><progress className={stock.stock_full ? "stock-full" : undefined} aria-label="在庫の容量" max={stock.max_size || 1} value={stock.size} /> {measure(stock.size)} / {measure(stock.max_size)} MiB</span>
        <button type="button" className="stock-primary" disabled={busy || !orderable || !outfit} onClick={offerOrder}>＋ 注文する</button>
      </div>
      <div className="stock-main">
        <div className="stock-wardrobe">
          <h3>たんす <small>{catalog && `${catalog.outfits.length} 着`}</small></h3>
          {catalog === null && <p className="stock-muted">たんすの一覧はまだ届いていません。</p>}
          {outfits.length > 0 && <>
            <input type="search" aria-label="服を探す" placeholder="服を探す" value={search} onChange={(event) => setSearch(event.target.value)} />
            <ul>
              {outfits.filter(({ name }) => name.toLocaleLowerCase().includes(searchKey)).map(({ id, name, sample }) => (
                <li key={id}>
                  <button type="button" aria-pressed={id === outfit?.id} onClick={() => chooseOutfit(id)}>
                    {sample && <img src={sampleUrl(agent, sample)} width={32} height={44} loading="lazy" alt="" />}
                    <span>{name}<small>{id === stock.status?.outfit_id ? "いまの服" : `未使用 ${stock.pictures.filter((pic) => pic.outfit_id === id && !pic.used).length} 枚`}</small></span>
                  </button>
                </li>
              ))}
            </ul>
          </>}
        </div>
        <div className="stock-inventory">
          {outfit && <div className="stock-summary">
            {outfit.sample && <img src={sampleUrl(agent, outfit.sample)} width={50} height={66} alt={words.outfitSample(outfit.name)} loading="lazy" />}
            <div>
              <small>{current ? "いまの服" : stock.status ? "いま着ていない服" : "着用状況は不明"}</small>
              <h3>{outfit.name}</h3>
              <small>{current ? `いまの気分：${faceName(mood)}` : stock.status ? "自動補充の対象外" : "自動補充の目標は不明"}</small>
            </div>
            <div className="stock-totals"><strong>{rows.unused} 枚</strong><small>未使用 ・ 使用済み {rows.used} 枚</small></div>
          </div>}
          <StockQueue stock={stock} busy={busy} change={change} cancelId={cancelId} setCancelId={setCancelId} />
          {disabledReason && <p className="stock-muted">{disabledReason}</p>}
          {outfit && <>
            {current && (rows.gaps.length > 0 ? (
              <section aria-label="足りない枠">
                <h3>足りない枠 <small>{rows.gaps.length} 枠 ・ あと {rows.gaps.reduce((total, row) => total + row.target! - row.unused, 0)} 枚</small></h3>
                <ul className="stock-rows stock-gaps">
                  {rows.gaps.map((row) => <Slot key={row.key} row={row} disabled={busy || !orderable} ask={ask} />)}
                </ul>
              </section>
            ) : <p className="stock-coverage">{currentPlan(stock) && catalog ? "✓ 自動補充の枠はそろっています。" : "自動補充の目標はまだ確認できません。"}</p>)}
            <div className="stock-switch" role="group" aria-label="在庫の見方">
              <button type="button" aria-pressed={tab === "pool"} onClick={() => setTab("pool")}>おまかせ</button>
              <button type="button" aria-pressed={tab === "poses"} onClick={() => setTab("poses")}>ポーズ別</button>
              <button type="button" aria-pressed={tab === "pictures"} onClick={() => setTab("pictures")}>絵一覧</button>
            </div>
            {!pictures.length && <p className="stock-muted">この服の絵はまだありません。</p>}
            {tab === "pool" && <>
              <p className="stock-muted">未使用の枚数{current && currentPlan(stock) && catalog ? " / 自動補充の目標" : ""}</p>
              <ul className="stock-rows stock-pool">
                {rows.pool.map((row) => <Slot key={row.key} row={row} disabled={busy || !orderable} ask={ask} />)}
              </ul>
            </>}
            {tab === "poses" && catalog && <>
              <label className="stock-face">ポーズを数える表情
                <select value={visibleFace} onChange={(event) => setPoseFace(event.target.value as Expression)}>
                  {EXPRESSIONS.map((face) => <option key={face} value={face}>{faceName(face)}</option>)}
                </select>
              </label>
              <ul className="stock-rows stock-poses">
                {rows.poses.map((row) => <Slot key={row.key} row={row} disabled={busy || !orderable} ask={ask} agent={agent} />)}
              </ul>
            </>}
            {tab === "poses" && !catalog && <p className="stock-muted">ポーズの一覧はまだ届いていません。絵一覧から在庫を見られます。</p>}
            {tab === "pictures" && <StockPictures key={outfit.id} pictures={pictures} busy={busy} change={change} />}
          </>}
        </div>
      </div>
      {draft && catalog && (
        <form className="stock-order" aria-label="立ち絵を注文する" onSubmit={(event) => {
          event.preventDefault();
          if (!busy && orderable && validOrder(draft, catalog)) void change({ kind: "order", draft });
        }}>
          <div className="stock-order-head"><h3>立ち絵を注文する</h3><button type="button" onClick={() => setDraft(undefined)}>注文欄を閉じる</button></div>
          <div className="stock-fields">
            <label>服<select ref={orderOutfit} aria-label="注文する服" value={draft.outfit_id} onChange={(event) => chooseOutfit(event.target.value)}>
              {!catalog.outfits.some(({ id }) => id === draft.outfit_id) && <option value={draft.outfit_id} disabled>選んだ服はありません</option>}
              {catalog.outfits.map(({ id, name }) => <option key={id} value={id}>{name}</option>)}
            </select></label>
            <OrderFields draft={draft} poses={catalog.poses} pool={pool} setDraft={setDraft} />
            <label>枚数<select value={draft.count} onChange={(event) => setDraft({ ...draft, count: Number(event.target.value) })}>
              {Array.from({ length: countMax }, (_, i) => <option key={i + 1} value={i + 1}>{i + 1}</option>)}
            </select></label>
            <button className="stock-primary" type="submit" disabled={busy || !orderable || !validOrder(draft, catalog)}>{draft.count} 枚を注文する</button>
          </div>
          <p className="stock-muted">自動補充の後に描く、一回限りの追加分です。服や気分は変わりません。</p>
          {disabledReason && <p className="stock-muted">{disabledReason}</p>}
          {!validOrder(draft, catalog) && <p className="stock-muted">注文できる服・ポーズ・表情を選んでください。</p>}
        </form>
      )}
      <div className={feedback ? `stock-feedback stock-${feedback.kind}` : "stock-feedback"} role="status">{feedback?.text}</div>
    </>
  );
}

function Slot({ row, disabled, ask, agent }: { row: StockRow; disabled: boolean; ask: (row: StockRow) => void; agent?: string }) {
  const isPool = row.key.startsWith("pool/");
  const label = isPool ? faceName(row.face) : row.pose?.name ?? "";
  const detail = isPool ? "おまかせ" : `${faceName(row.face)} ・ ${row.pose?.named ? "指名" : "おまかせ"}`;
  return (
    <li>
      {agent && row.pose?.sample && <img src={sampleUrl(agent, row.pose.sample)} width={32} height={44} loading="lazy" alt="" />}
      <div><b>{label}</b><small>{detail}</small></div>
      <span className="stock-count"><b>{row.unused}{row.target !== undefined ? ` / ${row.target}` : " 枚"}</b>{row.used > 0 && <small>使用済み {row.used}</small>}</span>
      <button type="button" aria-label={`${isPool ? label : `${label}・${faceName(row.face)}`}を注文`} disabled={disabled || !row.orderable} onClick={() => ask(row)}>＋ 注文</button>
    </li>
  );
}

function OrderFields({ draft, poses, pool, setDraft }: { draft: HouseStockOrderDraft; poses: StockPose[]; pool: Expression[]; setDraft: (draft: HouseStockOrderDraft) => void }) {
  const pose = poses.find(({ id }) => id === draft.pose_id);
  const allowed: readonly (Expression | null)[] = pose?.faceless ? [null] : pose ? pose.moods ?? EXPRESSIONS : pool;
  return <>
    <label>ポーズ<select value={draft.pose_id ?? ""} onChange={(event) => {
      const next = poses.find(({ id }) => id === event.target.value);
      const face = next || (draft.face && pool.includes(draft.face)) ? draft.face : pool[0] ?? null;
      setDraft(orderDraft(draft.outfit_id, face, next, draft.count));
    }}>
      <option value="" disabled={!pool.length}>おまかせ</option>
      {draft.pose_id && !pose && <option value={draft.pose_id} disabled>選んだポーズはありません</option>}
      {poses.map(({ id, name, named }) => <option key={id} value={id}>{name}{named ? "（指名）" : ""}</option>)}
    </select></label>
    <label>表情<select value={draft.face ?? ""} disabled={pose?.faceless} onChange={(event) => setDraft(orderDraft(draft.outfit_id, event.target.value as Expression, pose, draft.count))}>
      {!allowed.includes(draft.face) && <option value={draft.face ?? ""} disabled>表情を選び直す</option>}
      {allowed.map((face) => <option key={face ?? "none"} value={face ?? ""}>{faceName(face)}</option>)}
    </select></label>
  </>;
}
