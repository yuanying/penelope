import { Badge } from "@astryxdesign/core/Badge";
import { Banner } from "@astryxdesign/core/Banner";
import { Button } from "@astryxdesign/core/Button";
import { Heading } from "@astryxdesign/core/Heading";
import { useCallback, useEffect, useId, useState } from "react";

import { modelRef, type AvailableModel, type ModelSelection, type SettingsResponse, type ThinkingLevel } from "@penelope/contract";

import type { Api } from "../model/api.ts";
import { Outfits } from "./Outfits.tsx";
import { Poses } from "./Poses.tsx";

const thinkingNames: Record<ThinkingLevel, string> = {
  off: "オフ", minimal: "最小", low: "低い", medium: "標準", high: "高い", xhigh: "とても高い", max: "最大",
};
const tokens = new Intl.NumberFormat("ja-JP");

type Effective = { selection: ModelSelection; label: string } | undefined;

const offered = (settings: SettingsResponse, model: string | undefined) => settings.models.some((m) => modelRef(m) === model);

/** What the runner uses by day: the saved selection while it is offered, else the default. */
function daytime(settings: SettingsResponse): Effective {
  if (settings.selection && offered(settings, settings.selection.model)) return { selection: settings.selection, label: "保存した設定" };
  return settings.default ? { selection: settings.default, label: "既定" } : undefined;
}

/**
 * What the runner uses for the verifier and curator (ADR-0044): the saved night
 * selection, the daytime one if that is no longer offered, else the daytime one
 * with the night defaults in its place, or as it is if the default night model
 * is not offered.
 */
function night(settings: SettingsResponse): Effective {
  if (settings.night_selection && offered(settings, settings.night_selection.model)) return { selection: settings.night_selection, label: "保存した設定" };
  const day = daytime(settings)?.selection;
  const fallback = settings.night_default;
  if (settings.night_selection || !fallback || (fallback.model && !offered(settings, fallback.model))) return day && { selection: day, label: "日中と同じ" };
  const model = fallback.model ?? day?.model;
  const thinking = fallback.thinking ?? day?.thinking;
  return model && thinking ? { selection: { model, thinking }, label: "既定" } : undefined;
}

function Current({ effective, models }: { effective: Effective; models: AvailableModel[] }) {
  if (!effective) return <div className="settings-current">モデルの情報はまだありません。</div>;
  const { selection, label } = effective;
  const model = models.find((m) => modelRef(m) === selection.model);
  return (
    <div className="settings-current">
      <Badge label={label} />
      <span><code>{selection.model}</code> ・ {model && !model.thinking_levels.includes(selection.thinking)
        ? "思考の深さは Pi が調整します" : thinkingNames[selection.thinking]}</span>
    </div>
  );
}

function initialDraft(models: AvailableModel[], start: ModelSelection | undefined): ModelSelection | null {
  const capabilities = models.find((m) => modelRef(m) === start?.model)?.thinking_levels;
  const level = start && capabilities?.includes(start.thinking) ? start.thinking : capabilities?.[0];
  return start && level ? { model: start.model, thinking: level } : null;
}

function ModelForm({ models, start, saved, labels, save, reset }: {
  models: AvailableModel[];
  start: ModelSelection | undefined;
  saved: ModelSelection | null;
  labels: { model: string; thinking: string };
  save: (selection: ModelSelection) => Promise<boolean>;
  reset?: () => Promise<boolean>;
}) {
  const [edit, setEdit] = useState(() => reset ? undefined : initialDraft(models, start));
  const draft = edit === undefined ? initialDraft(models, start) : edit;
  const [saving, setSaving] = useState(false);
  const [done, setDone] = useState(false);
  const model = models.find((candidate) => modelRef(candidate) === draft?.model);
  const submit = async (selection: ModelSelection) => {
    setSaving(true);
    setDone(await save(selection));
    setSaving(false);
  };

  const resetButton = reset && saved && (
    <Button type="button" variant="secondary" label="日中と同じに戻す" isDisabled={saving} onClick={async () => {
      setSaving(true);
      setDone(false);
      if (await reset()) setEdit(undefined);
      setSaving(false);
    }} />
  );
  if (!models.length) return <div className="settings-actions">{resetButton}</div>;

  return (
    <form className="settings-form" onSubmit={(event) => { event.preventDefault(); if (draft) void submit(draft); }}>
      <label>
        {labels.model}
        <select value={draft?.model ?? ""} disabled={saving} onChange={(event) => {
          const next = models.find((m) => modelRef(m) === event.target.value);
          if (!next) return;
          const level = draft && next.thinking_levels.includes(draft.thinking) ? draft.thinking : next.thinking_levels[0];
          setEdit(level ? { model: modelRef(next), thinking: level } : null);
          setDone(false);
        }}>
          <option value="" disabled>モデルを選ぶ</option>
          {models.map((entry) => <option key={modelRef(entry)} value={modelRef(entry)}>{entry.name} — {modelRef(entry)}</option>)}
        </select>
      </label>
      {model && <p className="settings-note settings-model-detail"><code>{modelRef(model)}</code> ・ {tokens.format(model.context_window)} トークン</p>}
      <label>
        {labels.thinking}
        <select value={draft?.thinking ?? ""} disabled={!model || saving} onChange={(event) => {
          const level = model?.thinking_levels.find((entry) => entry === event.target.value);
          if (draft && level) setEdit({ ...draft, thinking: level });
          setDone(false);
        }}>
          {model?.thinking_levels.map((level) => <option key={level} value={level}>{thinkingNames[level]}</option>)}
        </select>
      </label>
      <div className="settings-actions">
        <Button type="submit" label="保存" isLoading={saving} isDisabled={!draft || (saved?.model === draft.model && saved.thinking === draft.thinking)} />
        {resetButton}
        {done && <span role="status">保存しました</span>}
      </div>
    </form>
  );
}

function SubAgentSettings({ settings, save }: {
  settings: SettingsResponse;
  save: (selection: ModelSelection | null) => Promise<boolean>;
}) {
  const { models, sub_agent_selection: saved } = settings;
  const missing = saved && models.length > 0 && !offered(settings, saved.model);
  const bridge = missing && saved.model.startsWith("claude-bridge/");
  const day = daytime(settings)?.selection;
  const effective = saved && (!missing || bridge)
    ? { selection: saved, label: bridge ? "利用不可" : "保存した設定" }
    : day && { selection: day, label: "日中と同じ" };
  return (
    <>
      <Heading level={3}>サブエージェント</Heading>
      <p className="settings-note">本体は仕事ごとにモデルや思考の深さを変えられます。別の provider を選ぶと、その仕事の内容や履歴もその provider に送られます。</p>
      <Current effective={effective} models={models} />
      {missing && <Banner status="warning" title={`保存したモデル (${saved.model}) は利用できません。${bridge
        ? "Claude bridge は別のモデルで代用しないため、実行は失敗します。" : "日中の設定を使います。"}`} />}
      <p className="settings-note">本体が指定しない項目には、次のターンからこの設定を使います。今は日中と同じでも、保存するとこの組み合わせに固定されます。</p>
      {(models.length > 0 || saved) && (
        <ModelForm models={models} start={effective?.selection} saved={saved}
          labels={{ model: "サブエージェントのモデル", thinking: "サブエージェントの思考の深さ" }} save={save} reset={() => save(null)} />
      )}
    </>
  );
}

export function Settings({ api, agentName }: { api: Api; agentName: string }) {
  const heading = useId();
  const [settings, setSettings] = useState<SettingsResponse>();
  // Each read starts the forms again from what is in effect; a save keeps them as they are.
  const [reads, setReads] = useState(0);
  const [failed, setFailed] = useState<string>();
  const removed = settings?.selection && !offered(settings, settings.selection.model);
  const nightRemoved = settings?.night_selection && !offered(settings, settings.night_selection.model);

  const read = useCallback(async () => {
    setFailed(undefined);
    try {
      setSettings(await api.settings());
      setReads((count) => count + 1);
    } catch {
      setFailed("設定を読み込めませんでした。");
    }
  }, [api]);
  useEffect(() => { void read(); }, [read]);

  const saver = <T extends ModelSelection | null,>(send: (selection: T) => Promise<SettingsResponse>) => async (selection: T) => {
    setFailed(undefined);
    try {
      setSettings(await send(selection));
      return true;
    } catch {
      setFailed("保存できませんでした。一覧を読み直してから、もう一度お試しください。");
      return false;
    }
  };

  return (
    <div className="page">
      <section className="page-body settings-page" aria-labelledby={heading}>
        <Heading level={1}><span id={heading}>設定</span></Heading>
        <div className="settings-card">
          <Heading level={2}>モデルと思考</Heading>
          <p className="settings-note">保存した設定は、本体と夜の振り返りの次のターンから使われます。</p>
          {failed && <Banner status="error" title={failed} />}
          {settings ? (
            <>
              <Current effective={daytime(settings)} models={settings.models} />
              {removed && settings.models.length > 0 && <Banner status="warning" title={`保存したモデル (${settings.selection?.model}) は利用できません。既定を使います。`} />}
              {settings.models.length > 0 ? (
                <ModelForm key={`day-${reads}`} models={settings.models} start={daytime(settings)?.selection} saved={settings.selection}
                  labels={{ model: "モデル", thinking: "思考の深さ" }} save={saver(api.saveSettings)} />
              ) : <p className="settings-note">利用できるモデルの一覧を受け取っていません。</p>}
              <SubAgentSettings key={`sub-agent-${reads}`} settings={settings} save={saver(api.saveSubAgentSettings)} />
              <Heading level={3}>夜の照合係と整理係</Heading>
              <p className="settings-note">夜の照合係と整理係の次のターンから使われます。日中と別の provider を選ぶと、照合と整理で渡す記憶と原本はその provider に送られます。</p>
              <Current effective={night(settings)} models={settings.models} />
              {nightRemoved && settings.models.length > 0 && <Banner status="warning" title={`保存した夜のモデル (${settings.night_selection?.model}) は利用できません。日中のモデルの設定を使います。`} />}
              {settings.models.length > 0 && (
                <ModelForm key={`night-${reads}`} models={settings.models} start={night(settings)?.selection} saved={settings.night_selection}
                  labels={{ model: "夜のモデル", thinking: "夜の思考の深さ" }} save={saver(api.saveNightSettings)} />
              )}
            </>
          ) : !failed && <p role="status">読み込み中…</p>}
          {(failed || settings?.models.length === 0) && <div><Button label="読み直す" variant="secondary" onClick={() => void read()} /></div>}
        </div>
        <Outfits api={api} />
        <Poses api={api} />
        <div className="settings-card">
          <Heading level={2}>エージェント</Heading>
          <p className="settings-note">名前: {agentName}</p>
        </div>
      </section>
    </div>
  );
}
