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
  const [removing, setRemoving] = useState(false);

  const read = useCallback(async () => {
    setReading(true);
    const before = revision.current;
    try {
      const next = await api.outfits();
      const changedDuringRead = revision.current !== before;
      setData((now) => now && changedDuringRead ? { ...now, wearing: next.wearing } : next);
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
              <Button className="pose-jump" label="追加欄へ" variant="secondary" onClick={() => document.getElementById(`${heading}-name`)?.focus()} />
            </div>
            {data.outfits.length === 0 ? <p className="settings-note">服はまだありません。</p> : <ul>{data.outfits.map((item) => {
              const worn = item.id === data.wearing?.id;
              return <WardrobeRow key={item.id} item={item} sampleUrl={outfitSampleUrl(item.id)} onRemove={worn ? undefined : () => setAsked(item)}>
                {worn && <div className="pose-badges"><Badge label="いま着ている服" /></div>}
              </WardrobeRow>;
            })}</ul>}
          </div>
          <OutfitForm id={heading} api={api} onAdd={(item) => {
            revision.current++;
            setData((now) => now && { ...now, outfits: [...now.outfits.filter(({ id }) => id !== item.id), item] });
          }} />
        </div>
      )}
      <WardrobeRemoveDialog kind="服" name={asked?.name} removing={removing}
        onCancel={() => setAsked(undefined)} onConfirm={() => { if (asked) void remove(asked); }} />
    </section>
  );
}

function OutfitForm({ id, api, onAdd }: { id: string; api: Api; onAdd: (item: Sampled<Outfit>) => void }) {
  const [name, setName] = useState("");
  const [tags, setTags] = useState("");
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState<{ kind: "error" | "saved"; text: string }>();
  const { run, waiting, start, invalidate, clear, expire, sample, setVisibleTrial } = useTrial(api, describeError);
  const prompt = tags.trim();

  const save = async () => {
    if (saving || waiting || !name.trim() || !prompt) return;
    setSaving(true);
    setMessage(undefined);
    try {
      const outfit = await api.addOutfit({ name: name.trim(), prompt, ...(sample && { trial: sample }) });
      onAdd(outfit);
      setName("");
      setTags("");
      clear();
      setMessage({ kind: "saved", text: `「${outfit.name}」を足しました。` });
    } catch (failure) {
      if (sample && failure instanceof Refused && failure.code === "stale-trial") expire(sample);
      else setMessage({ kind: "error", text: describeError(failure, "服を足せませんでした。入力を残したので、もう一度お試しください。") });
    } finally {
      setSaving(false);
    }
  };

  return (
    <form className="pose-form settings-form" onSubmit={(event) => { event.preventDefault(); void save(); }}>
      <Heading level={3}>服を足す</Heading>
      <fieldset className="pose-fields" disabled={saving}>
        <WardrobeTextFields id={id} name={name} tags={tags} placeholder="例: yellow raincoat, rain boots"
          onName={(value) => { setName(value); setMessage(undefined); }} onTags={(value) => { setTags(value); setMessage(undefined); invalidate(); }} />
      </fieldset>
      <div className="pose-trial">
        <p className="settings-note">見本と同じ立ち方と顔で試し描きします。</p>
        <p className="settings-note">試し描きの絵はカメラには出ません。</p>
        <TrialPreview api={api} run={run} describeError={describeError} onExpire={expire} onVisibleTrialChange={setVisibleTrial} />
        <div className="settings-actions">
          <Button type="button" label={run ? "もう一度描く" : "試し描き"} variant="secondary" isDisabled={saving || run?.kind === "starting" || !prompt}
            onClick={() => { setMessage(undefined); void start({ outfit: { prompt } }); }} />
        </div>
      </div>
      {message?.kind === "error" && <Banner status="error" title={message.text} />}
      <div className="settings-actions">
        <Button type="submit" label="服を足す" variant="primary" isLoading={saving} isDisabled={saving || waiting || !name.trim() || !prompt} />
        {sample && <span className="settings-note">この絵が服の見本になります。</span>}
        {message?.kind === "saved" && <span role="status">{message.text}</span>}
      </div>
    </form>
  );
}
