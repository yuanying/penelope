import {
  Editor, isKeyRelease, matchesKey, ProcessTerminal, ScrollView, truncateToWidth, TuiAltScreen, visibleWidth,
  VStack, wrapTextWithAnsi,
} from "@earendil-works/pi-tui";
import type { AgentStatus, ConsoleEvent, ConsoleSnapshot } from "@penelope/contract";

import { poster, submit } from "./client.ts";
import { Transcript, type Row } from "./transcript.ts";

export function safeText(text: string): string {
  return text.replace(/[\x00-\x08\x0b-\x1f\x7f-\x9f]/g, "�").replaceAll("\t", "    ");
}

function inline(text: string): string {
  return safeText(text).replaceAll("\n", " ");
}

const clock = new Intl.DateTimeFormat("ja-JP", { hour: "2-digit", minute: "2-digit", second: "2-digit" });
const dateTime = new Intl.DateTimeFormat("ja-JP", { month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit" });
const style = (code: string) => (text: string) => `\x1b[${code}m${text}\x1b[0m`;
const accent = style("36;1");
const dim = style("2");
const thinking = style("35");
const owner = style("32");
const warning = style("33");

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
  const editor = new Editor(tui, {
    borderColor: accent,
    selectList: { selectedPrefix: accent, selectedText: accent, description: dim, scrollInfo: dim, noMatch: dim },
  });
  const post = poster(socketPath, quit.signal);
  let view = new Transcript(snapshot);
  let selected = "main";
  let reconnecting = false;
  let sending = false;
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
    const title = `${accent(name)}  ${state(view.status)}${mood}`;
    const active = accent(`[${inline(selected)}]`);
    const tabs = view.agents.map(a => a === selected ? active : inline(a)).join("  ");
    const compact = `${active}  ${view.agents.indexOf(selected) + 1}/${view.agents.length}`;
    return [
      truncateToWidth(title, width, "…"),
      visibleWidth(tabs) <= width ? tabs : truncateToWidth(compact, width, "…"),
    ];
  }

  function footer(width: number) {
    const help = selected === "main" ? "Enter 送信  Ctrl+J 改行  /wake  /quit" : "見るだけ · 本体に切り替えると入力できます";
    const result = [dim(truncateToWidth(`Tab 切替  PgUp/PgDn  ${help}  Ctrl+C 終了`, width, "…"))];
    if (reconnecting) result.push(warning("再接続中…"));
    if (sending || notice) result.push(warning(truncateToWidth(sending ? "送信中…" : inline(notice), width, "…")));
    return result;
  }

  async function enter() {
    const text = editor.getExpandedText().trim();
    if (!text) return;
    if (text === "/quit") return quit.abort();
    if (reconnecting) return;
    sending = true;
    tui.requestRender();
    const result = await submit(text, view.status, post);
    sending = false;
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
    else if (matchesKey(key, "tab") || matchesKey(key, "shift+tab")) {
      const agents = view.agents;
      const step = matchesKey(key, "tab") ? 1 : -1;
      select(agents[(agents.indexOf(selected) + step + agents.length) % agents.length]!);
    } else if (sending) return { consume: true };
    else if (selected === "main" && matchesKey(key, "enter") && !matchesKey(key, "ctrl+j")) void enter();
    else return;
    return { consume: true };
  });
  select(selected);
  tui.start();
  return {
    receive(event: ConsoleEvent) {
      if (event.event === "snapshot") {
        view = new Transcript(event.data);
        reconnecting = false;
        history.scrollToEnd();
      } else view.receive(event);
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
