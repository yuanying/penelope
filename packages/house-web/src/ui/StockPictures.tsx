import { useEffect, useId, useLayoutEffect, useRef, useState } from "react";

import { FRAMINGS, type Framing, type HouseOwnerStockPicture, type HouseStandingImage } from "@penelope/contract";

import type { StockChange } from "../model/api.ts";
import { faceName, imageUrl } from "../model/stock.ts";

const frames: Record<Framing, string> = { full: "全身", knee: "膝から上", bust: "バストアップ" };
const pageSize = 9;

export function StockPictures({ pictures, busy, change }: { pictures: HouseOwnerStockPicture[]; busy: boolean; change: (intent: StockChange) => Promise<boolean> }) {
  const [page, setPage] = useState(0);
  const [opened, setOpened] = useState<string>();
  const gallery = useRef<HTMLDivElement>(null);
  const opener = useRef<HTMLButtonElement>(null);
  const pages = Math.ceil(pictures.length / pageSize);
  const visible = Math.min(page, Math.max(0, pages - 1));
  const ordered = [...pictures].sort((a, b) => Number(a.used) - Number(b.used));
  const picture = pictures.find(({ id }) => id === opened);
  useLayoutEffect(() => {
    if (picture || !opener.current) return;
    (opener.current.isConnected ? opener.current : gallery.current)?.focus();
    opener.current = null;
  }, [picture]);
  return <div ref={gallery} tabIndex={-1} className="stock-gallery">
    <ul className="stock-pictures">
      {ordered.slice(visible * pageSize, (visible + 1) * pageSize).map((picture) => (
        <li key={picture.id}>
          <button type="button" className={picture.used ? "stock-used" : undefined}
            aria-label={`${picture.pose.name}・${faceName(picture.face)}の絵を見る（${picture.used ? "使用済み" : "未使用"}）`}
            onClick={(event) => { opener.current = event.currentTarget; setOpened(picture.id); }}>
            <Thumbnail image={picture.full_only ? picture.images.full : picture.images.bust} />
            <b>{picture.pose.name}</b><small>{faceName(picture.face)} ・ {picture.used ? "使用済み" : "未使用"}</small>
          </button>
        </li>
      ))}
    </ul>
    {pages > 1 && <div className="stock-pages">
      <button type="button" disabled={visible === 0} onClick={() => setPage(visible - 1)}>前の絵</button>
      <span>{visible + 1} / {pages}</span>
      <button type="button" disabled={visible + 1 >= pages} onClick={() => setPage(visible + 1)}>次の絵</button>
    </div>}
    {picture && <Compare key={picture.id} picture={picture} busy={busy} close={() => setOpened(undefined)} discard={async (framing) => {
      if (!await change({ kind: "discard", pictureId: picture.id, framing })) return false;
      setOpened(undefined);
      return true;
    }} />}
  </div>;
}

function Thumbnail({ image }: { image: HouseStandingImage }) {
  const box = useRef<HTMLSpanElement>(null);
  const [visible, setVisible] = useState(false);
  useEffect(() => {
    const element = box.current;
    if (typeof IntersectionObserver === "undefined") { setVisible(true); return; }
    if (!element) return;
    const observer = new IntersectionObserver(([entry]) => {
      if (!entry?.isIntersecting) return;
      setVisible(true);
      observer.disconnect();
    });
    observer.observe(element);
    return () => observer.disconnect();
  }, []);
  return <span ref={box} className="stock-thumb">
    {visible && <img src={imageUrl(image.id)} width={image.width} height={image.height} loading="lazy" alt="" />}
  </span>;
}

function Compare({ picture, busy, close, discard }: {
  picture: HouseOwnerStockPicture; busy: boolean; close: () => void; discard: (framing: Framing) => Promise<boolean>;
}) {
  const title = useId();
  const modal = useRef<HTMLDialogElement>(null);
  const cancel = useRef<HTMLButtonElement>(null);
  const [framing, setFraming] = useState<Framing>("full");
  const { full_only, images } = picture;
  const available = full_only ? [["full", images.full] as const] : FRAMINGS.map((frame) => [frame, images[frame]] as const);
  const [confirming, setConfirming] = useState(false);
  const [failed, setFailed] = useState(false);
  useLayoutEffect(() => { if (modal.current && !modal.current.open) modal.current.showModal(); }, []);
  useLayoutEffect(() => { if (confirming) cancel.current?.focus(); }, [confirming]);
  return <dialog ref={modal} className="stock-compare" aria-labelledby={title} onKeyDown={(event) => {
    if (event.key === "Escape" && (event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229)) event.preventDefault();
  }} onCancel={(event) => {
    event.preventDefault();
    event.stopPropagation();
    if (confirming) setConfirming(false);
    else close();
  }}>
    <header><h3 id={title}>{picture.pose.name} ・ {faceName(picture.face)}</h3><button type="button" onClick={close}>閉じる</button></header>
    <p>見比べて、悪いところが見えた構図を選んでください。{picture.used ? "使用済みの絵です。" : "未使用の絵です。"}</p>
    <div className="stock-frames" role="group" aria-label="構図">
      {available.map(([frame, image]) => (
        <button key={frame} type="button" aria-pressed={frame === framing} onClick={() => setFraming(frame)}>
          <b>{frames[frame]}</b>
          <img src={imageUrl(image.id)} width={image.width} height={image.height} alt="" />
        </button>
      ))}
    </div>
    {confirming ? (
      <div className="stock-confirm">
        <b>この絵を捨てますか？</b>
        <p>この絵の全構図が消えます。取り消せません。「{frames[framing]}」を見て捨てたと記録します。</p>
        <div className="stock-actions">
          <button ref={cancel} type="button" onClick={() => setConfirming(false)}>やめる</button>
          <button type="button" className="stock-danger" disabled={busy} onClick={async () => setFailed(!await discard(framing))}>{frames[framing]}を見て捨てる</button>
        </div>
        {failed && <p role="status">絵を捨てたか確認できませんでした。在庫を確認してください。</p>}
      </div>
    ) : <button type="button" className="stock-danger" disabled={busy} onClick={() => setConfirming(true)}>この絵を捨てる</button>}
  </dialog>;
}
