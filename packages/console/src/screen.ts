import {
  Editor, isKeyRelease, matchesKey, ProcessTerminal, ScrollView, SelectList, truncateToWidth, TuiAltScreen, visibleWidth,
  VStack, wrapTextWithAnsi, type OverlayHandle,
} from "@earendil-works/pi-tui";
import { modelRef, type AgentStatus, type ConsoleEvent, type ConsoleSnapshot, type ModelSelection } from "@penelope/contract";

import { Approvals } from "./approvals.ts";
import { ModelRefused, poster, settings, submit } from "./client.ts";
import { accent, dim, inline, owner, safeText, thinking, warning } from "./text.ts";
import { Transcript, type Row } from "./transcript.ts";

const clock = new Intl.DateTimeFormat("ja-JP", { hour: "2-digit", minute: "2-digit", second: "2-digit" });
const dateTime = new Intl.DateTimeFormat("ja-JP", { month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit" });
const selectList = { selectedPrefix: accent, selectedText: accent, description: dim, scrollInfo: dim, noMatch: dim };

function pick<T>(
  tui: TuiAltScreen, title: string[], choices: T[], label: (choice: T) => string, initial: T | undefined, action: string,
): Promise<T | undefined> {
  const items = choices.map((choice, i) => ({ value: String(i), label: inline(label(choice)) }));
  const list = new SelectList(items, Math.max(1, Math.min(10, tui.terminal.rows - title.length - 4)), selectList);
  if (initial !== undefined) list.setSelectedIndex(choices.indexOf(initial));
  return new Promise(resolve => {
    const dialog = tui.showOverlay({
      render(width) {
        const help = choices.length ? `↑↓ 選択  Enter ${action}  Esc 取消` : "Esc 閉じる";
        return [
          ...title.map(line => accent(truncateToWidth(inline(line), width, "…"))),
          ...(choices.length ? list.render(width) : []),
          dim(truncateToWidth(help, width, "…")),
        ];
      },
      handleInput: key => list.handleInput(key),
      invalidate() {},
    }, { width: "100%" });
    list.onCancel = () => { dialog.hide(); resolve(undefined); };
    list.onSelect = item => { dialog.hide(); resolve(choices[Number(item.value)]); };
  });
}

function pair(selection: ModelSelection | null): string {
  return selection ? `${selection.model} · ${selection.thinking}` : "なし";
}

async function changeModel(tui: TuiAltScreen, socketPath: string, signal: AbortSignal) {
  const when = "本体・サブエージェント・振り返りの次のターンから反映";
  let chosen: ModelSelection | undefined;
  try {
    const { selection, default: fallback, models } = await settings(socketPath, signal);
    const current = selection ?? fallback;
    const model = await pick(tui, [
      `日中のモデル  保存済み: ${pair(selection)}`,
      `既定: ${pair(fallback)}`,
      models.length ? when : "runner からの候補が未着か期限切れです。後で /model を開き直してください",
    ], models, m => `${modelRef(m)}  ${m.name}  ${m.context_window} tokens`, models.find(m => modelRef(m) === current?.model), "次へ");
    if (!model) return "";
    const ref = modelRef(model);
    if (!model.thinking_levels.length) return "選べる思考の深さがありません";
    const thinking = await pick(tui, [
      `思考の深さ  ${ref}`, `${model.name}  ${model.context_window} tokens`, when,
    ], model.thinking_levels, level => level, current?.model === ref ? current.thinking : undefined, "保存");
    if (!thinking) return "";
    chosen = { model: ref, thinking };
    await settings(socketPath, signal, chosen);
    return `保存しました。次のターンから反映  ${pair(chosen)}`;
  } catch (error) {
    if (error instanceof ModelRefused) return `保存が拒否されました: ${error.message}。/model を開き直してください`;
    const action = chosen ? "保存を確認できません" : "設定を読めません";
    return `${action}。/model を開き直してください (${String(error)})`;
  }
}

function state({ paused, paused_at, sleep }: AgentStatus): string {
  const stop = paused ? `停止中${paused_at ? ` ${dateTime.format(Date.parse(paused_at))}から` : ""}  ` : "";
  if (sleep.state === "awake") return `${stop}起きています`;
  const label = sleep.state === "asleep" ? "睡眠中" : "記憶を整理中";
  return `${stop}${label}  起床予定 ${dateTime.format(Date.parse(sleep.wake_at))}`;
}

function lines(row: Row, width: number): string[] {
  const short = (text: string) => truncateToWidth(inline(text), width, "…");
  const wrap = (label: string) => wrapTextWithAnsi(`${label}  ${safeText(row.text)}`, width);
  switch (row.kind) {
    case "turn": return [dim(short(`── ${clock.format(Date.parse(row.at))}  ターン ${row.text}`))];
    case "owner": {
      const label = `あなた ${clock.format(Date.parse(row.at))}`;
      return wrap(row.trigger ? `${label} ▸ ${inline(row.trigger)}` : label).map(owner);
    }
    case "draft": return wrap(row.content === "thinking" ? "思考 · 書きかけ" : "本文 · 書きかけ").map(dim);
    case "thinking": return wrap("思考").map(thinking);
    case "message": return wrap("本文");
    case "call": return [accent(short(`呼出  ${row.text}`))];
    case "error":
    case "result": {
      const failed = row.kind === "error";
      const heading = short(`${failed ? "失敗" : "結果"}  ${row.text}`);
      return [heading, ...row.preview.map(line => short(`  │ ${line}`))].map(failed ? warning : dim);
    }
  }
}

export function openScreen(snapshot: ConsoleSnapshot, socketPath: string, quit: AbortController) {
  const tui = new TuiAltScreen(new ProcessTerminal(), false, undefined, { mouse: false });
  const editor = new Editor(tui, { borderColor: accent, selectList });
  const post = poster(socketPath, quit.signal);
  const approvals = new Approvals(snapshot.approvals);
  let approvalsDialog: OverlayHandle | undefined;
  let view = new Transcript(snapshot);
  let selected = "main";
  let reconnecting = false;
  let pending = "";
  let notice = "";

  const history = new ScrollView({
    render: width => view.rows(selected).flatMap(row => lines(row, width)),
    invalidate() {},
  }, { follow: "end", primary: true });

  function select(agent: string) {
    selected = agent;
    tui.setFocus(agent === "main" ? editor : null);
    history.scrollToEnd();
    tui.requestRender();
  }

  function header(width: number) {
    const name = truncateToWidth(inline(view.name), Math.floor(width / 3), "…");
    const mood = view.status.mood ? `  気分 ${inline(view.status.mood)}` : "";
    const badge = approvals.badge;
    const title = `${accent(name)}  ${badge ? warning(badge) + "  " : ""}${state(view.status)}${mood}`;
    const active = accent(`[${inline(selected)}]`);
    const tabs = view.agents.map(a => a === selected ? active : inline(a)).join("  ");
    const compact = `${active}  ${view.agents.indexOf(selected) + 1}/${view.agents.length}`;
    return [
      truncateToWidth(title, width, "…"),
      visibleWidth(tabs) <= width ? tabs : truncateToWidth(compact, width, "…"),
    ];
  }

  function footer(width: number) {
    const commands = approvals.enabled ? "/approvals  /model  /wake  /quit" : "/model  /wake  /quit";
    const help = selected === "main" ? `Enter 送信  Ctrl+J 改行  ${commands}` : "見るだけ · 本体に切り替えると入力できます";
    const keys = approvalsDialog ? "申請は見るだけです" : `Tab 切替  PgUp/PgDn  ${help}`;
    const full = `${keys}  Ctrl+C 終了`;
    const result = [dim(visibleWidth(full) <= width ? full : truncateToWidth(keys, width, "…"))];
    if (reconnecting) result.push(warning("再接続中…"));
    if (!tui.hasOverlay() && (pending || notice)) result.push(warning(truncateToWidth(pending || inline(notice), width, "…")));
    return result;
  }

  function closeApprovals() {
    approvalsDialog?.hide();
    approvalsDialog = undefined;
  }

  async function enter() {
    const text = editor.getExpandedText().trim();
    if (!text) return;
    if (text === "/quit") return quit.abort();
    if (reconnecting) return;
    if (text === "/approvals") {
      editor.setText("");
      notice = approvals.enabled ? "" : "この配置では /approvals は無効です";
      if (approvals.enabled) {
        approvalsDialog = tui.showOverlay({
          render: width => approvals.render(width, tui.terminal.rows),
          handleInput(key) { if (approvals.handleInput(key) === "close") closeApprovals(); },
          invalidate() {},
        }, { width: "100%" });
      }
      tui.requestRender();
      return;
    }
    pending = text === "/model" ? "設定を確認中…" : "送信中…";
    tui.requestRender();
    const result = text === "/model"
      ? { clear: true, notice: await changeModel(tui, socketPath, quit.signal) }
      : await submit(text, view.status, post);
    pending = "";
    if (quit.signal.aborted) return;
    if (result.clear) editor.setText("");
    notice = result.notice;
    history.scrollToEnd();
    tui.requestRender();
  }

  editor.disableSubmit = true;
  editor.onChange = text => {
    const safe = safeText(text);
    if (text !== safe) editor.setText(safe);
  };
  tui.setLayoutRoot(new VStack([
    { render: header, invalidate() {} },
    { component: history, basis: 0, grow: 1 },
    { render: footer, invalidate() {} },
    { component: editor, visible: () => selected === "main" },
  ]));
  tui.addInputListener(key => {
    if (isKeyRelease(key)) return;
    if (matchesKey(key, "ctrl+c")) quit.abort();
    else if (tui.hasOverlay()) return;
    else if (pending) return { consume: true };
    else if (matchesKey(key, "tab") || matchesKey(key, "shift+tab")) {
      const agents = view.agents;
      const step = matchesKey(key, "tab") ? 1 : -1;
      select(agents[(agents.indexOf(selected) + step + agents.length) % agents.length]!);
    } else if (selected === "main" && matchesKey(key, "enter") && !matchesKey(key, "ctrl+j")) void enter();
    else return;
    return { consume: true };
  });
  select(selected);
  tui.start();
  return {
    receive(event: ConsoleEvent) {
      if (event.event === "snapshot") {
        view = new Transcript(event.data);
        approvals.replace(event.data.approvals);
        if (!approvals.enabled) closeApprovals();
        reconnecting = false;
        history.scrollToEnd();
      } else if (event.event === "approvals") approvals.replace(event.data.items);
      else view.receive(event);
      if (!view.agents.includes(selected)) select("main");
      tui.requestRender();
    },
    disconnected() {
      reconnecting = true;
      tui.requestRender();
    },
    stop() { tui.stop(); },
  };
}
