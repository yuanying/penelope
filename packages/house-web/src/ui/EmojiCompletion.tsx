import { type KeyboardEvent, type ReactNode, useEffect, useId, useLayoutEffect, useRef, useState } from "react";

import { completionCandidates, emojiPrefix, folded, frequentEmoji, recordEmoji } from "../model/emoji.ts";
import { Glyph } from "./EmojiPicker.tsx";
import { words } from "./words.ts";

type Choices = { query: string; names: string[]; start: number; active: number; left: number; bottom: number };

function textOf(node: Node): string {
  if (node.nodeType === Node.TEXT_NODE) return node.textContent ?? "";
  if (node.nodeName === "BR") return "\n";
  const text = Array.from(node.childNodes, textOf).join("");
  return node.nodeName === "DIV" || node.nodeName === "P" ? `\n${text}` : text;
}

function cursor(editor: HTMLElement) {
  const selection = window.getSelection();
  const caret = selection?.rangeCount ? selection.getRangeAt(0) : undefined;
  if (!caret?.collapsed || !editor.contains(caret.startContainer)) return;
  const before = caret.cloneRange();
  before.setStart(editor, 0);
  const after = caret.cloneRange();
  after.setEnd(editor, editor.childNodes.length);
  return { caret, before: textOf(before.cloneContents()), after: textOf(after.cloneContents()) };
}

function replacementRange(editor: HTMLElement, caret: Range, length: number): Range | undefined {
  const walker = document.createTreeWalker(editor, NodeFilter.SHOW_TEXT);
  const end = caret.startContainer;
  if (end.nodeType === Node.TEXT_NODE) walker.currentNode = end;
  else {
    const node = end.childNodes[caret.startOffset - 1];
    if (!node) return;
    walker.currentNode = node;
    while (walker.currentNode.lastChild) walker.currentNode = walker.currentNode.lastChild;
  }
  let node: Node | null = walker.currentNode;
  let available = end === node ? caret.startOffset : node.textContent?.length ?? 0;
  while (node && available < length) {
    length -= available;
    node = walker.previousNode();
    available = node?.textContent?.length ?? 0;
  }
  if (!node || node.nodeType !== Node.TEXT_NODE) return;
  const range = caret.cloneRange();
  range.setStart(node, available - length);
  return range;
}

export function EmojiCompletion({ children, touch, online }: { children: ReactNode; touch: boolean; online: boolean }) {
  const wrapper = useRef<HTMLDivElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const composing = useRef(false);
  const dismissed = useRef<number>(undefined);
  const [choices, setChoices] = useState<Choices>();
  const id = useId();
  const editorOf = () => wrapper.current?.querySelector<HTMLElement>('[contenteditable="true"]');
  const refresh = () => {
    const editor = editorOf();
    const at = online && !composing.current && editor && document.activeElement === editor ? cursor(editor) : undefined;
    const prefix = at && emojiPrefix(at.before, at.after);
    const start = at && prefix ? at.before.length - prefix.raw.length : undefined;
    if (dismissed.current !== undefined && dismissed.current !== start && (!at || !/^[:：][\p{Letter}\p{Number}_+＿＋－-]*$/u.test(at.before.slice(dismissed.current)))) dismissed.current = undefined;
    if (!editor || !at || !prefix || start === undefined || dismissed.current === start) { setChoices(undefined); return; }
    const names = completionCandidates(prefix.query, frequentEmoji().split(" "));
    if (!names.length) { setChoices(undefined); return; }
    const rect = at.caret.getBoundingClientRect?.();
    const field = editor.getBoundingClientRect();
    const left = Math.max(8, Math.min(rect?.left || field.left, innerWidth - 244));
    const bottom = innerHeight - Math.min(rect?.top || field.top, innerHeight - 8) + 6;
    setChoices((prior) => {
      const active = prior?.start === start && prior.query === prefix.query ? prior.active : touch ? -1 : 0;
      if (prior?.start === start && prior.query === prefix.query && prior.left === left && prior.bottom === bottom) return prior;
      return { query: prefix.query, names, start, active, left, bottom };
    });
  };
  const refreshRef = useRef(refresh);
  refreshRef.current = refresh;
  useEffect(() => {
    const refresh = () => refreshRef.current();
    document.addEventListener("selectionchange", refresh);
    window.addEventListener("resize", refresh);
    return () => { document.removeEventListener("selectionchange", refresh); window.removeEventListener("resize", refresh); };
  }, []);
  const visible = online ? choices : undefined;
  useLayoutEffect(() => {
    const editor = editorOf();
    if (!visible || !editor) return;
    const values = new Map<string, string>([["role", "combobox"], ["aria-expanded", "true"], ["aria-controls", id], ["aria-haspopup", "listbox"], ["data-emoji-completion", ""]]);
    if (visible.active >= 0) values.set("aria-activedescendant", `${id}-${visible.active}`);
    const previous = new Map([...values].map(([attr]) => [attr, editor.getAttribute(attr)]));
    const multiline = editor.getAttribute("aria-multiline");
    editor.removeAttribute("aria-multiline");
    for (const [attr, value] of values) editor.setAttribute(attr, value);
    if (visible.active >= 0) document.getElementById(`${id}-${visible.active}`)?.scrollIntoView?.({ block: "nearest" });
    return () => {
      for (const [attr, value] of previous) {
        if (editor.getAttribute(attr) !== values.get(attr)) continue;
        if (value === null) editor.removeAttribute(attr);
        else editor.setAttribute(attr, value);
      }
      if (multiline !== null && editor.getAttribute("role") === "textbox") editor.setAttribute("aria-multiline", multiline);
    };
  }, [visible, id]);
  useLayoutEffect(() => { if (list.current && !list.current.matches(":popover-open")) list.current.showPopover?.(); });

  const select = (name: string) => {
    const editor = editorOf();
    if (!editor || composing.current) return;
    const at = cursor(editor);
    const prefix = at && emojiPrefix(at.before, at.after);
    if (!at || !prefix || prefix.query !== visible?.query) return;
    const range = replacementRange(editor, at.caret, prefix.raw.length);
    const selection = window.getSelection();
    if (!range || !selection) return;
    selection.removeAllRanges();
    selection.addRange(range);
    const text = `:${name}:${/^\s/.test(at.after) ? "" : " "}`;
    if (!document.execCommand?.("insertText", false, text)) {
      range.deleteContents();
      const inserted = document.createTextNode(text);
      range.insertNode(inserted);
      selection.collapse(inserted, text.length);
      editor.dispatchEvent(new InputEvent("input", { bubbles: true }));
    }
    recordEmoji(name);
    setChoices(undefined);
  };
  const keys = (event: KeyboardEvent<HTMLDivElement>) => {
    if (composing.current || event.nativeEvent.isComposing || event.keyCode === 229) {
      if (event.key === "Enter") event.stopPropagation();
      return;
    }
    if (!visible) return;
    if (event.key === "Escape") {
      dismissed.current = visible.start;
      setChoices(undefined);
    } else if (!touch && (event.key === "ArrowDown" || event.key === "ArrowUp")) {
      const offset = event.key === "ArrowDown" ? 1 : -1;
      setChoices({ ...visible, active: (visible.active + offset + visible.names.length) % visible.names.length });
    } else if (!touch && (event.key === "Enter" || event.key === "Tab") && !event.shiftKey && !event.altKey && !event.metaKey && !event.ctrlKey) {
      const selected = visible.names[visible.active];
      if (!selected) return;
      select(selected);
    } else return;
    // In particular, Escape dismisses only these choices, not the enclosing DM drawer.
    event.preventDefault();
    event.stopPropagation();
  };
  return (
    <div ref={wrapper} onInput={refresh} onKeyDownCapture={keys} onBlur={() => { dismissed.current = undefined; setChoices(undefined); }}
      onCompositionStart={() => { composing.current = true; setChoices(undefined); }}
      onCompositionEnd={() => { composing.current = false; refresh(); }}>
      {children}
      {visible ? <div ref={list} popover="manual" className="emoji-completion" id={id} role="listbox" aria-label={words.emojiCandidates}
        data-touch={touch || undefined} style={{ left: visible.left, bottom: visible.bottom }}>
        {visible.names.map((name, index) => {
          const mark = folded(name).indexOf(visible.query);
          return <div key={name} id={`${id}-${index}`} role="option" aria-selected={index === visible.active} aria-label={`:${name}:`}
            onPointerDown={(event) => event.preventDefault()} onClick={() => select(name)}>
            <Glyph name={name} />
            <span>:{name.slice(0, mark)}<b>{name.slice(mark, mark + visible.query.length)}</b>{name.slice(mark + visible.query.length)}:</span>
          </div>;
        })}
      </div> : null}
    </div>
  );
}
