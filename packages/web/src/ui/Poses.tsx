import { AlertDialog } from "@astryxdesign/core/AlertDialog";
import { Badge } from "@astryxdesign/core/Badge";
import { Banner } from "@astryxdesign/core/Banner";
import { Button } from "@astryxdesign/core/Button";
import { Heading } from "@astryxdesign/core/Heading";
import { useCallback, useEffect, useId, useRef, useState } from "react";

import {
  HOUSE_EXPRESSIONS, WARDROBE_NAME_MAX, WARDROBE_PROMPT_MAX,
  type HouseExpression, type OutfitRef, type Pose, type PosesResponse, type PoseSketch, type Sampled,
} from "@penelope/contract";

import { type Api, poseSampleUrl, Refused, Unauthorized } from "../model/api.ts";
import { BUILT_ICON, useAgent } from "./agent.tsx";
import { type PoseError, TrialPreview, usePoseTrial } from "./pose-trial.tsx";
import { faceWord } from "./words.ts";

const refusals: Record<string, string> = {
  "invalid-request": "名前やタグ、気分の指定を確かめてください。",
  exists: "同じ ID のポーズがすでにあります。",
  full: "ポーズまたは指名できるポーズの上限に達しました。",
  "no-figure": "アバターの姿が設定されていません。",
  "wardrobe-unreadable": "たんすやポーズのファイルを読み取れません。",
  "wardrobe-dirty": "たんすやポーズに未確定の変更があります。変更が確定してからお試しください。",
  editing_disabled: "この配置ではオーナーによる変更が無効です。",
};

export function Poses({ api, onUnauthorized }: { api: Api; onUnauthorized: () => void }) {
  const heading = useId();
  const [data, setData] = useState<PosesResponse>();
  const posesRevision = useRef(0);
  const [reading, setReading] = useState(true);
  const [error, setError] = useState<string>();
  const [asked, setAsked] = useState<Sampled<Pose>>();
  const [removing, setRemoving] = useState(false);
  const describeError = useCallback<PoseError>((failure, fallback) => {
    if (failure instanceof Unauthorized) {
      onUnauthorized();
      return;
    }
    return failure instanceof Refused ? (refusals[failure.message] ?? fallback) : fallback;
  }, [onUnauthorized]);

  const read = useCallback(async () => {
    setReading(true);
    setError(undefined);
    const revision = posesRevision.current;
    try {
      const next = await api.poses();
      const posesChangedDuringRead = posesRevision.current !== revision;
      setData((now) => now && posesChangedDuringRead ? { ...next, poses: now.poses } : next);
    } catch (failure) {
      setError(describeError(failure, "ポーズの一覧を読み込めませんでした。"));
    } finally {
      setReading(false);
    }
  }, [api, describeError]);
  useEffect(() => { void read(); }, [read]);

  const remove = async (pose: Pose) => {
    setRemoving(true);
    setError(undefined);
    try {
      await api.removePose(pose.id);
      posesRevision.current++;
      setData((now) => now && { ...now, poses: now.poses.filter((item) => item.id !== pose.id) });
    } catch (failure) {
      setError(describeError(failure, "ポーズを削除できませんでした。"));
    } finally {
      setRemoving(false);
      setAsked(undefined);
    }
  };

  return (
    <section className="settings-card poses-card" aria-labelledby={heading}>
      <Heading level={2}><span id={heading}>ポーズ</span></Heading>
      <p className="settings-note">写真で使うポーズの案です。エージェントとオーナーが足した案を同じ一覧に表示します。</p>
      {error && <Banner status="error" title={error} />}
      {!data && reading && <p role="status">読み込み中…</p>}
      {!data && error && <div><Button label="ポーズを読み直す" variant="secondary" onClick={() => void read()} /></div>}
      {data && (
        <div className="poses-columns">
          <div className="poses-list">
            <div className="poses-list-heading">
              <Heading level={3}>ポーズの一覧</Heading>
              <Button className="pose-jump" label="追加欄へ" variant="secondary" onClick={() => document.getElementById(`${heading}-name`)?.focus()} />
            </div>
            {data.poses.length === 0 ? <p className="settings-note">ポーズはまだありません。</p> : (
              <ul>{data.poses.map((pose) => <PoseRow key={pose.id} pose={pose} onRemove={() => setAsked(pose)} />)}</ul>
            )}
          </div>
          <PoseForm id={heading} api={api} outfit={data.outfit} reading={reading} describeError={describeError} onRefresh={read}
            onOutfit={(outfit) => setData((now) => now && { ...now, outfit })}
            onAdd={(pose) => {
              posesRevision.current++;
              setData((now) => now && { ...now, poses: [...now.poses.filter((item) => item.id !== pose.id), pose] });
            }} />
        </div>
      )}
      <AlertDialog
        isOpen={asked !== undefined}
        onOpenChange={(open) => { if (!open && !removing) setAsked(undefined); }}
        title="ポーズを削除しますか？"
        description={asked ? `「${asked.name}」をポーズの一覧から削除します。` : ""}
        actionLabel="削除する"
        cancelLabel="取り消す"
        isActionLoading={removing}
        onAction={() => { if (asked) void remove(asked); }}
      />
    </section>
  );
}

function MoodFace({ mood }: { mood: HouseExpression }) {
  const { icons } = useAgent();
  return <><img className="pose-face" src={icons?.[mood] ?? icons?.neutral ?? BUILT_ICON} alt="" width={24} height={24} />{faceWord(mood)}</>;
}

function PoseRow({ pose, onRemove }: { pose: Sampled<Pose>; onRemove: () => void }) {
  const [brokenSample, setBrokenSample] = useState(false);
  return (
    <li className="pose-row">
      <div className="pose-sample">
        {pose.sample && !brokenSample ? (
          <img src={poseSampleUrl(pose.id)} alt={`${pose.name}の見本`} loading="lazy" onError={() => setBrokenSample(true)} />
        ) : <span>見本なし</span>}
      </div>
      <div className="pose-row-description">
        <strong>{pose.name}</strong>
        <span className="settings-note">{pose.by === "owner" ? "オーナー" : "エージェント"}が追加</span>
        <div className="pose-badges">
          {pose.named && <Badge label="指名できる" />}
          {pose.full_only && <Badge label="全身だけ" />}
          {pose.faceless ? <Badge label="気分を問わない" /> : pose.moods ? pose.moods.map((mood) => (
            <span className="pose-mood" key={mood}><MoodFace mood={mood} /></span>
          )) : <span className="settings-note">すべての気分</span>}
        </div>
      </div>
      <Button className="pose-remove" label={`${pose.name}を削除`} onClick={onRemove} variant="ghost">削除</Button>
    </li>
  );
}

const emptySketch: PoseSketch = { prompt: "", full_only: false, shape: "portrait" };

function PoseForm({ id, api, outfit, reading, describeError, onRefresh, onOutfit, onAdd }: {
  id: string;
  api: Api;
  outfit: OutfitRef | null;
  reading: boolean;
  describeError: PoseError;
  onRefresh: () => Promise<void>;
  onOutfit: (outfit: OutfitRef) => void;
  onAdd: (pose: Sampled<Pose>) => void;
}) {
  const [name, setName] = useState("");
  const [named, setNamed] = useState(false);
  const [sketch, setSketch] = useState<PoseSketch>(emptySketch);
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState<{ kind: "error" | "saved"; text: string }>();
  const [visibleTrial, setVisibleTrial] = useState<string>();
  const { run, waiting, start, invalidate, clear, expire } = usePoseTrial(api, describeError, onRefresh, onOutfit);
  const sample = run?.kind === "result" && run.trial.state === "done" && run.trial.id === visibleTrial ? visibleTrial : undefined;
  const input = { ...sketch, prompt: sketch.prompt.trim() };

  const changeSketch = (next: PoseSketch) => {
    setSketch(next);
    setMessage(undefined);
    invalidate();
  };
  const toggleMood = (mood: HouseExpression) => {
    if (sketch.faceless) return;
    const { moods: selected, ...base } = sketch;
    const moods: readonly HouseExpression[] = selected ?? [];
    const [first, ...rest] = moods.includes(mood) ? moods.filter((item) => item !== mood) : [...moods, mood];
    changeSketch(first === undefined ? base : { ...base, moods: [first, ...rest] });
  };
  const save = async () => {
    if (saving || waiting || !name.trim() || !input.prompt) return;
    setSaving(true);
    setMessage(undefined);
    try {
      const pose = await api.addPose({ ...input, name: name.trim(), named, ...(sample && { trial: sample }) });
      onAdd(pose);
      setName("");
      setNamed(false);
      setSketch(emptySketch);
      clear();
      setMessage({ kind: "saved", text: `「${pose.name}」を足しました。` });
    } catch (failure) {
      if (sample && failure instanceof Refused && failure.message === "stale-trial") {
        expire(sample);
        void onRefresh();
      } else {
        const text = describeError(failure, "ポーズを足せませんでした。入力を残したので、もう一度お試しください。");
        if (text) setMessage({ kind: "error", text });
      }
    } finally {
      setSaving(false);
    }
  };

  return (
    <form className="pose-form settings-form" onSubmit={(event) => { event.preventDefault(); void save(); }}>
      <Heading level={3}>ポーズを足す</Heading>
      <fieldset className="pose-fields" disabled={saving}>
        <label>名前<input id={`${id}-name`} value={name} required maxLength={WARDROBE_NAME_MAX} onChange={(event) => { setName(event.target.value); setMessage(undefined); }} /></label>
        <label>タグ<input value={sketch.prompt} required maxLength={WARDROBE_PROMPT_MAX} placeholder="例: waving, facing viewer" onChange={(event) => changeSketch({ ...sketch, prompt: event.target.value })} /></label>
        <fieldset className="pose-moods" disabled={sketch.faceless} aria-describedby={`${id}-mood-hint`}>
          <legend>合う気分</legend>
          <p className="settings-note" id={`${id}-mood-hint`}>選ばなければすべての気分で使います。試し描きは最初に選んだ気分の顔で描きます。</p>
          <div className="pose-badges">
            {HOUSE_EXPRESSIONS.map((mood) => (
              <label className="pose-mood" key={mood}>
                <input type="checkbox" checked={sketch.moods?.includes(mood) ?? false} onChange={() => toggleMood(mood)} />
                <MoodFace mood={mood} />
              </label>
            ))}
          </div>
        </fieldset>
        <label className="pose-option">
          <input type="checkbox" checked={sketch.faceless ?? false} aria-describedby={`${id}-faceless`} onChange={(event) => {
            const { prompt, shape, full_only } = sketch;
            changeSketch({ prompt, shape: shape ?? "portrait", full_only: full_only ?? false, ...(event.target.checked && { faceless: true }) });
          }} />気分を問わない
        </label>
        <p className="settings-note pose-option-hint" id={`${id}-faceless`}>後ろ姿など、顔が見えないポーズ。表情を付けずに描きます。</p>
        <label className="pose-option">
          <input type="checkbox" checked={sketch.full_only ?? false} aria-describedby={`${id}-full`} onChange={(event) => changeSketch({ ...sketch, full_only: event.target.checked })} />全身だけ
        </label>
        <p className="settings-note pose-option-hint" id={`${id}-full`}>膝から上やバストアップでは動きが伝わらないポーズに使います。</p>
        <label className="pose-option">
          <input type="checkbox" checked={named} aria-describedby={`${id}-named`} onChange={(event) => { setNamed(event.target.checked); setMessage(undefined); }} />指名できる
        </label>
        <p className="settings-note pose-option-hint" id={`${id}-named`}>カメラのポーズ一覧からこのポーズを呼べます。</p>
        <label>画像の形
          <select value={sketch.shape} onChange={(event) => changeSketch({ ...sketch, shape: event.target.value === "square" ? "square" : "portrait" })}>
            <option value="portrait">縦長</option>
            <option value="square">正方形</option>
          </select>
        </label>
      </fieldset>
      <div className="pose-trial">
        <p className="settings-note">{outfit ? `いまの服「${outfit.name}」で試し描きします。` : "いま着ている服がないため、試し描きできません。"}</p>
        <p className="settings-note">試し描きの絵はカメラには出ません。</p>
        <TrialPreview api={api} run={run} describeError={describeError} onExpire={expire} onVisibleTrialChange={setVisibleTrial} />
        <div className="settings-actions">
          <Button type="button" label={run ? "もう一度描く" : "試し描き"} variant="secondary" isDisabled={saving || reading || run?.kind === "starting" || !outfit || !input.prompt} onClick={() => { setMessage(undefined); void start(input); }} />
          {!outfit && <Button type="button" label="いまの服を読み直す" variant="ghost" isDisabled={reading || saving} onClick={() => void onRefresh()} />}
        </div>
      </div>
      {message?.kind === "error" && <Banner status="error" title={message.text} />}
      <div className="settings-actions">
        <Button type="submit" label="ポーズを足す" variant="primary" isLoading={saving} isDisabled={saving || waiting || !name.trim() || !input.prompt} />
        {sample && <span className="settings-note">この絵がポーズの見本になります。</span>}
        {message?.kind === "saved" && <span role="status">{message.text}</span>}
      </div>
    </form>
  );
}
