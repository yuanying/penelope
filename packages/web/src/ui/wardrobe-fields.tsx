import { AlertDialog } from "@astryxdesign/core/AlertDialog";
import { Button } from "@astryxdesign/core/Button";
import { type ReactNode, useEffect, useId, useRef, useState } from "react";

import { type OutfitAuthor, type OutfitRef, type Sampled, WARDROBE_NAME_MAX, WARDROBE_PROMPT_MAX } from "@penelope/contract";

export function WardrobeRow({ item, sampleUrl, sampleKey, onEdit, onRemove, children }: {
  item: Sampled<OutfitRef & OutfitAuthor>;
  sampleUrl: string;
  sampleKey: string;
  onEdit: () => void;
  onRemove?: () => void;
  children?: ReactNode;
}) {
  const author = item.by === "gift" ? item.from : item.by === "owner" ? "オーナー" : "エージェント";
  return (
    <li className="pose-row">
      <div className="pose-sample">
        {item.sample ? <WardrobeSample key={sampleKey} url={sampleUrl} name={item.name} /> : <span>見本なし</span>}
      </div>
      <div className="pose-row-description">
        <strong>{item.name}</strong>
        <span className="settings-note">{author}が追加</span>
        {children}
      </div>
      <div className="pose-row-actions">
        <Button label={`${item.name}を直す`} onClick={onEdit} variant="ghost">直す</Button>
        {onRemove && <Button label={`${item.name}を削除`} onClick={onRemove} variant="ghost">削除</Button>}
      </div>
    </li>
  );
}

function WardrobeSample({ url, name }: { url: string; name: string }) {
  // A new URL on each mount also handles editing back to an earlier drawing input.
  const version = useId();
  const [broken, setBroken] = useState(false);
  return broken ? <span>見本なし</span> :
    <img src={`${url}?v=${encodeURIComponent(version)}`} alt={`${name}の見本`} loading="lazy" onError={() => setBroken(true)} />;
}

export function WardrobeRemoveDialog({ kind, name, removing, onCancel, onConfirm }: {
  kind: "服" | "ポーズ";
  name: string | undefined;
  removing: boolean;
  onCancel: () => void;
  onConfirm: () => void;
}) {
  return <AlertDialog
    isOpen={name !== undefined}
    onOpenChange={(open) => { if (!open && !removing) onCancel(); }}
    title={`${kind}を削除しますか？`}
    description={name === undefined ? "" : `「${name}」を${kind}の一覧から削除します。`}
    actionLabel="削除する"
    cancelLabel="取り消す"
    isActionLoading={removing}
    onAction={onConfirm}
  />;
}

export function WardrobeTextFields({ id, name, tags, placeholder, focus, onName, onTags }: {
  id: string;
  name: string;
  tags: string;
  placeholder: string;
  focus?: boolean;
  onName: (value: string) => void;
  onTags: (value: string) => void;
}) {
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => { if (focus) input.current?.focus(); }, [focus]);
  return <>
    <label>名前<input ref={input} id={`${id}-name`} value={name} required maxLength={WARDROBE_NAME_MAX} onChange={(event) => onName(event.target.value)} /></label>
    <label>タグ<input value={tags} required maxLength={WARDROBE_PROMPT_MAX} placeholder={placeholder} onChange={(event) => onTags(event.target.value)} /></label>
  </>;
}
