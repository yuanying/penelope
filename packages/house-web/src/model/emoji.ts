import { EMOJI, isEmojiName } from "@penelope/contract/emoji-names";

const DEFAULTS = ["+1", "heart", "joy", "pray", "eyes", "tada", "sob", "clap", "ok_hand", "raised_hands", "sparkles", "coffee", "zzz", "thinking_face", "white_check_mark", "100"];
const STORAGE_KEY = "house.emoji.used";
const listeners = new Set<() => void>();
let unsaved: string[] | undefined;
let representativeByGlyph: Map<string, string> | undefined;

function representative(name: string): string {
  if (!representativeByGlyph) {
    representativeByGlyph = new Map();
    for (const each of [...DEFAULTS, ...Object.keys(EMOJI)]) {
      const glyph = EMOJI[each]!;
      if (!representativeByGlyph.has(glyph)) representativeByGlyph.set(glyph, each);
    }
  }
  return representativeByGlyph.get(EMOJI[name]!) ?? name;
}

function used(): string[] {
  if (unsaved) return unsaved;
  try {
    const stored: unknown = JSON.parse(window.localStorage.getItem(STORAGE_KEY) ?? "[]");
    return Array.isArray(stored) ? stored.filter((name): name is string => typeof name === "string" && isEmojiName(name)).slice(-100) : [];
  } catch {
    return [];
  }
}

export function recordEmoji(name: string): void {
  const next = [...used(), representative(name)].slice(-100);
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(next));
    unsaved = undefined;
  } catch {
    unsaved = next;
  }
  for (const listener of listeners) listener();
}

export function subscribeEmoji(listener: () => void): () => void {
  listeners.add(listener);
  window.addEventListener("storage", listener);
  return () => {
    listeners.delete(listener);
    window.removeEventListener("storage", listener);
  };
}

export function frequentEmoji(): string {
  const counts = new Map<string, { count: number; last: number }>();
  used().forEach((each, index) => {
    const name = representative(each);
    counts.set(name, { count: (counts.get(name)?.count ?? 0) + 1, last: index });
  });
  const ranked = [...counts].sort(([, a], [, b]) => b.count - a.count || b.last - a.last).map(([name]) => name);
  return [...new Set([...ranked, ...DEFAULTS])].slice(0, 16).join(" ");
}

export const folded = (text: string) => text.normalize("NFKC").replace(/[ぁ-ゖ]/g, (char) => String.fromCharCode(char.charCodeAt(0) + 0x60)).toLowerCase();
const NAME = /^[a-z0-9_+-]+$/;
export const isEnglishEmojiQuery = (query: string) => NAME.test(query);

function nameRank(name: string, query: string): number {
  if (name === query) return 0;
  if (name.startsWith(query)) return 1;
  if (name.split(/[_-]/).some((word) => word.startsWith(query))) return 2;
  return name.includes(query) ? 3 : Infinity;
}

type Match = { name: string; rank: number; frequent: number };
type SearchEntry = { names: readonly string[]; keywords?: readonly string[] };

export function findEmoji(entries: readonly SearchEntry[], query: string, frequent: readonly string[]): string[] {
  const normalized = folded(query.trim());
  if (!normalized) return [];
  const english = isEnglishEmojiQuery(normalized);
  const ranks = new Map(frequent.map((name, i) => [name, i]));
  const compare = (a: Match, b: Match) => a.rank - b.rank || a.frequent - b.frequent || a.name.length - b.name.length;
  const matches: Match[] = [];
  for (const { names, keywords } of entries) {
    if (!english) {
      if (keywords === undefined) continue;
      const words = keywords.map(folded);
      const rank = words.some((word) => word.startsWith(normalized)) ? 0 : words.some((word) => word.includes(normalized)) ? 1 : Infinity;
      if (Number.isFinite(rank)) matches.push({ name: names[0]!, rank, frequent: Math.min(...names.map((name) => ranks.get(name) ?? Infinity)) });
      continue;
    }
    const best = names.map((name) => ({ name, rank: nameRank(name, normalized), frequent: ranks.get(name) ?? Infinity }))
      .filter(({ rank }) => Number.isFinite(rank)).sort(compare)[0];
    if (best) matches.push(best);
  }
  return matches.sort(compare).map(({ name }) => name);
}

let namesByGlyph: SearchEntry[] | undefined;

export function completionCandidates(query: string, frequent: readonly string[]): string[] {
  if (!namesByGlyph) {
    const names = new Map<string, string[]>();
    for (const [name, glyph] of Object.entries(EMOJI)) {
      const group = names.get(glyph);
      if (group) group.push(name);
      else names.set(glyph, [name]);
    }
    namesByGlyph = [...names.values()].map((names) => ({ names }));
  }
  return findEmoji(namesByGlyph, query, frequent).slice(0, 8);
}

export function emojiPrefix(before: string, after: string): { raw: string; query: string } | undefined {
  const match = /(?:^|\s)([:：]([a-zA-Z0-9_+\-ａ-ｚＡ-Ｚ０-９＿＋－]{2,}))$/.exec(before);
  if (!match || /^[a-z0-9_+\-:]/.test(folded(after))) return;
  const text = before.slice(0, -match[1]!.length);
  if (text.split("```").length % 2 === 0 || text.slice(text.lastIndexOf("\n") + 1).split("`").length % 2 === 0) return;
  return { raw: match[1]!, query: folded(match[2]!) };
}
