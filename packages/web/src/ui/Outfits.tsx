import { Badge } from "@astryxdesign/core/Badge";
import { Banner } from "@astryxdesign/core/Banner";
import { Button } from "@astryxdesign/core/Button";
import { Heading } from "@astryxdesign/core/Heading";
import { useCallback, useEffect, useId, useRef, useState } from "react";

import type { Outfit, OutfitRef, OutfitsResponse, Sampled } from "@penelope/contract";

import { type Api, outfitSampleUrl, Refused } from "../model/api.ts";
import { TrialPreview, useTrial, type WardrobeError } from "./trial.tsx";
import { WardrobeRemoveDialog, WardrobeRow, WardrobeTextFields } from "./wardrobe-fields.tsx";

const refusals: Record<string, string> = {
  "invalid-request": "名前やタグの指定を確かめてください。",
  exists: "同じ ID の服がすでにあります。",
  full: "服の上限に達しました。",
  "no-figure": "アバターの姿が設定されていません。",
  "not-found": "この服はたんすにありません。",
  "outfit-worn": "いま着ている服は削除できません。",
  "wardrobe-unreadable": "たんすやポーズのファイルを読み取れません。",
  "wardrobe-dirty": "たんすやポーズに未確定の変更があります。変更が確定してからお試しください。",
};

const describeError: WardrobeError = (failure, fallback) =>
  failure instanceof Refused ? (refusals[failure.code] ?? fallback) : fallback;

export function Outfits({ api }: { api: Api }) {
  const heading = useId();
  const [data, setData] = useState<OutfitsResponse>();
  const revision = useRef(0);
  const [reading, setReading] = useState(true);
  const [error, setError] = useState<string>();
  const [asked, setAsked] = useState<OutfitRef>();
  const [editing, setEditing] = useState<Sampled<Outfit>>();
  const [removing, setRemoving] = useState(false);

  const read = useCallback(async () => {
    setReading(true);
    const before = revision.current;
    try {
      const next = await api.outfits();
      setData((now) => now && revision.current !== before ? { ...now, wearing: next.wearing } : next);
    } catch (failure) {
      setError(describeError(failure, "服の一覧を読み込めませんでした。"));
    } finally {
      setReading(false);
    }
  }, [api]);
  useEffect(() => { void read(); }, [read]);

  const remove = async (item: OutfitRef) => {
    setRemoving(true);
    setError(undefined);
    try {
      await api.removeOutfit(item.id);
      setEditing((current) => current?.id === item.id ? undefined : current);
      revision.current++;
      setData((now) => now && { ...now, outfits: now.outfits.filter(({ id }) => id !== item.id) });
    } catch (failure) {
      setError(describeError(failure, "服を削除できませんでした。"));
      if (failure instanceof Refused && failure.code === "outfit-worn") void read();
    } finally {
      setRemoving(false);
      setAsked(undefined);
    }
  };

  return (
    <section className="settings-card poses-card" aria-labelledby={heading}>
      <Heading level={2}><span id={heading}>服</span></Heading>
      <p className="settings-note">たんすの服です。着替えはエージェントに頼んでください。</p>
      {error && <Banner status="error" title={error} />}
      {!data && reading && <p role="status">読み込み中…</p>}
      {!data && error && <div><Button label="服を読み直す" variant="secondary" onClick={() => { setError(undefined); void read(); }} /></div>}
      {data && (
        <div className="poses-columns">
          <div className="poses-list">
            <div className="poses-list-heading">
              <Heading level={3}>服の一覧</Heading>
              {!editing && <Button className="pose-jump" label="追加欄へ" variant="secondary" onClick={() => document.getElementById(`${heading}-name`)?.focus()} />}
            </div>
            {data.outfits.length === 0 ? <p className="settings-note">服はまだありません。</p> : <ul>{data.outfits.map((item) => {
              const worn = item.id === data.wearing?.id;
              return <WardrobeRow key={item.id} item={item} sampleUrl={outfitSampleUrl(item.id)} sampleKey={item.prompt}
                onEdit={() => setEditing(item)} onRemove={worn ? undefined : () => setAsked(item)}>
                {worn && <div className="pose-badges"><Badge label="いま着ている服" /></div>}
              </WardrobeRow>;
            })}</ul>}
          </div>
          <OutfitForm key={editing?.id ?? ""} id={heading} api={api} editing={editing} onCancel={() => setEditing(undefined)} onSave={(item) => {
            revision.current++;
            setEditing((current) => editing && current === editing ? item : current);
            setData((now) => now && {
              wearing: now.wearing?.id === item.id ? { id: item.id, name: item.name } : now.wearing,
              outfits: editing ? now.outfits.map((old) => old.id === item.id ? item : old) :
                [...now.outfits.filter(({ id }) => id !== item.id), item],
            });
          }} />
        </div>
      )}
      <WardrobeRemoveDialog kind="服" name={asked?.name} removing={removing}
        onCancel={() => setAsked(undefined)} onConfirm={() => { if (asked) void remove(asked); }} />
    </section>
  );
}

function OutfitForm({ id, api, editing, onCancel, onSave }: {
  id: string; api: Api; editing?: Sampled<Outfit>; onCancel: () => void; onSave: (item: Sampled<Outfit>) => void;
}) {
  const [name, setName] = useState(editing?.name ?? "");
  const [tags, setTags] = useState(editing?.prompt ?? "");
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState<{ kind: "error" | "saved"; text: string }>();
  const { run, waiting, start, invalidate, clear, expire, sample, setVisibleTrial } = useTrial(api, describeError);
  const prompt = editing ? tags : tags.trim();
  const canDraw = Boolean(prompt.trim()) && (!editing || editing.prompt !== prompt);
  const action = editing ? "服を直す" : "服を足す";
  const canSave = !saving && !waiting && Boolean(name.trim() && prompt.trim());

  const save = async () => {
    if (!canSave) return;
    setSaving(true);
    setMessage(undefined);
    try {
      const body = { name: editing ? name : name.trim(), prompt, ...(canDraw && sample && { trial: sample }) };
      const outfit = editing ? await api.editOutfit(editing.id, body) : await api.addOutfit(body);
      onSave(outfit);
      if (!editing) {
        setName("");
        setTags("");
      }
      clear();
      setMessage({ kind: "saved", text: `「${outfit.name}」を${editing ? "直しました" : "足しました"}。` });
    } catch (failure) {
      if (sample && failure instanceof Refused && failure.code === "stale-trial") expire(sample);
      else setMessage({ kind: "error", text: describeError(failure, editing ? "服を直せませんでした。入力は残っています。" : "服を足せませんでした。入力を残したので、もう一度お試しください。") });
    } finally {
      setSaving(false);
    }
  };

  return (
    <form className="pose-form settings-form" onSubmit={(event) => { event.preventDefault(); void save(); }}>
      <Heading level={3}>{action}</Heading>
      {editing && <p className="settings-note">名前だけを直しても見本は変わりません。</p>}
      <fieldset className="pose-fields" disabled={saving}>
        <WardrobeTextFields id={id} name={name} tags={tags} focus={Boolean(editing)} placeholder="例: yellow raincoat, rain boots"
          onName={(value) => { setName(value); setMessage(undefined); }} onTags={(value) => { setTags(value); setMessage(undefined); invalidate(); }} />
      </fieldset>
      <div className="pose-trial">
        <p className="settings-note">見本と同じ立ち方と顔で試し描きします。</p>
        <p className="settings-note">試し描きの絵はカメラには出ません。</p>
        <TrialPreview api={api} run={run} describeError={describeError} onExpire={expire} onVisibleTrialChange={setVisibleTrial} />
        <div className="settings-actions">
          <Button type="button" label={run ? "もう一度描く" : "試し描き"} variant="secondary" isDisabled={saving || run?.kind === "starting" || !canDraw}
            onClick={() => { setMessage(undefined); void start({ outfit: { prompt } }); }} />
        </div>
      </div>
      {message?.kind === "error" && <Banner status="error" title={message.text} />}
      <div className="settings-actions">
        <Button type="submit" label={action} variant="primary" isLoading={saving} isDisabled={!canSave} />
        {editing && <Button type="button" label="追加欄に戻る" variant="ghost" isDisabled={saving} onClick={onCancel} />}
        {canDraw && sample && <span className="settings-note">この絵が服の見本になります。</span>}
        {message?.kind === "saved" && <span role="status">{message.text}</span>}
      </div>
    </form>
  );
}
