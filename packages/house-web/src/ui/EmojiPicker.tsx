import { Icon } from "@astryxdesign/core/Icon";
import { useEffect, useMemo, useRef, useState } from "react";
import { EMOJI, isEmojiName } from "@penelope/contract/emoji-names";
import type { EmojiPickerGroup } from "@penelope/contract/emoji-picker";

import { findEmoji } from "../model/emoji.ts";
import { words } from "./words.ts";

export function Glyph({ name }: { name: string }) {
  return <span aria-hidden="true" className="reaction-glyph">{isEmojiName(name) ? EMOJI[name] : `:${name}:`}</span>;
}

export function ReactionLimit({ max }: { max: number }) {
  return <p className="reaction-limit" role="status"><Icon icon="info" size="xsm" />{words.reactionLimit(max)}</p>;
}

let pickerData: Promise<readonly EmojiPickerGroup[]> | undefined;
function loadPicker() {
  return pickerData ??= import("@penelope/contract/emoji-picker").then(({ EMOJI_PICKER_GROUPS }) => EMOJI_PICKER_GROUPS).catch((error: unknown) => {
    pickerData = undefined;
    throw error;
  });
}

export function EmojiPicker({ touch, frequent, mine, limit, onSelect }: {
  touch: boolean;
  frequent: string[];
  mine: ReadonlySet<string>;
  limit: number | undefined;
  onSelect: (emoji: string) => void;
}) {
  const [data, setData] = useState<readonly EmojiPickerGroup[] | "failed">();
  const [search, setSearch] = useState("");
  const [preview, setPreview] = useState<string>();
  const [tab, setTab] = useState(0);
  const field = useRef<HTMLInputElement>(null);
  const grid = useRef<HTMLDivElement>(null);
  useEffect(() => {
    let active = true;
    void loadPicker().then((groups) => { if (active) setData(groups); }, () => { if (active) setData("failed"); });
    if (!touch) field.current?.focus({ preventScroll: true });
    return () => { active = false; };
  }, [touch]);
  const entries = useMemo(() => data && data !== "failed" ? data.flatMap(({ entries }) => entries) : [], [data]);
  const query = search.trim();
  const found = useMemo(() => findEmoji(entries, query, frequent), [entries, query, frequent]);
  const groups = query ? [{ label: words.emojiResults(query, found.length), names: found }]
    : [{ label: words.frequentEmoji, names: frequent }, ...(data && data !== "failed" ? data.map(({ category, entries }) => ({ label: words.emojiGroups[category], names: entries.map(({ names }) => names[0]) })) : [])];
  const first = groups[0]?.names[0];
  const aliases = preview === undefined ? [] : entries.find(({ names }) => names.includes(preview))?.names.filter((name) => name !== preview) ?? [];
  const select = (name: string) => { if (limit === undefined || mine.has(name)) onSelect(name); };
  const focusEmoji = (index: number) => grid.current?.querySelector<HTMLButtonElement>(`button[data-grid-index="${index}"]`)?.focus();
  let index = -1;
  return (
    <div className="reaction-picker">
      <input type="search" ref={field} aria-label={words.searchEmoji} placeholder={words.searchEmojiPlaceholder} value={search}
        onChange={(event) => { setSearch(event.currentTarget.value); setPreview(undefined); setTab(0); if (grid.current) grid.current.scrollTop = 0; }}
        onKeyDown={(event) => {
          if (!first || event.nativeEvent.isComposing || event.keyCode === 229) return;
          if (event.key === "ArrowDown" || event.key === "Enter") {
            event.preventDefault();
            if (event.key === "ArrowDown") focusEmoji(0);
            else select(first);
          }
        }} />
      {limit !== undefined ? <ReactionLimit max={limit} /> : null}
      <div className="reaction-picker-scroll" ref={grid}>
        {data === "failed" ? <p role="status">{words.emojiFailed}</p> : data === undefined ? <p role="status">{words.emojiLoading}</p> : null}
        {groups.map(({ label, names }, group) => (
          <section key={query ? "results" : label}>
            <h4 role={query ? "status" : undefined}>{label}</h4>
            <div className="reaction-grid">
              {names.map((name, cell) => {
                const at = ++index;
                return <button key={name} type="button" aria-label={name} aria-pressed={mine.has(name)} aria-disabled={limit !== undefined && !mine.has(name) || undefined}
                  data-grid-index={at} tabIndex={at === tab ? 0 : -1}
                  onFocus={() => { setTab(at); setPreview(name); }} onPointerEnter={() => setPreview(name)} onClick={() => select(name)}
                  onKeyDown={(event) => {
                    const step = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -8, ArrowDown: 8 }[event.key];
                    if (step === undefined) return;
                    event.preventDefault();
                    const start = at - cell;
                    const column = cell % 8;
                    if (step === 8) {
                      if (cell - column + 8 < names.length) focusEmoji(start + Math.min(cell + 8, names.length - 1));
                      else {
                        const below = groups[group + 1]?.names.length;
                        if (below) focusEmoji(start + names.length + Math.min(column, below - 1));
                      }
                    } else if (step === -8 && cell < 8) {
                      const above = groups[group - 1]?.names.length;
                      if (above) {
                        const lastRow = Math.floor((above - 1) / 8) * 8;
                        focusEmoji(start - above + Math.min(above - 1, lastRow + column));
                      } else field.current?.focus();
                    } else focusEmoji(at + step);
                  }}><Glyph name={name} /></button>;
              })}
            </div>
          </section>
        ))}
        {data && data !== "failed" && query && !found.length ? <p>{words.noEmoji}</p> : null}
      </div>
      <div className="reaction-preview" aria-live="polite">
        {preview ? <><Glyph name={preview} /><div><b>:{preview}:</b>{aliases.length ? <small>{words.otherEmojiNames(aliases.map((name) => `:${name}:`).join(" "))}</small> : null}</div></> : null}
      </div>
    </div>
  );
}
