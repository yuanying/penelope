// Bare HTTP and HTTPS addresses become links that open in a new tab.
// Surrounding punctuation and closing brackets are not part of the link.
// Slack-style shortcodes (`:coffee:`) become their emoji.
import { Markdown, type MarkdownComponents, type MarkdownInlinePlugin } from "@astryxdesign/core/Markdown";
import { createMarkdownPlugin, type MarkdownExtensionNode } from "@astryxdesign/core/Markdown/plugins";
import { EMOJI, isEmojiName } from "@penelope/contract/emoji-names";
import { createContext, type ReactNode, useContext } from "react";

/** A candidate: http or https, not inside a word, and the characters an address may use after it. */
const ADDRESS = /(?<![A-Za-z0-9])https?:\/\/[A-Za-z0-9\-._~:/?#[\]@!$&'()*+,;=%]+/g;

/** What may close a sentence after an address, and so is not part of it. */
const TRAILING = new Set([".", ",", ":", ";", "!", "?", "'", '"', "*", "_", "~"]);
const CLOSING: Record<string, string> = { ")": "(", "]": "[" };

const count = (text: string, char: string) => text.split(char).length - 1;

/** The end of the address the candidate starts, or false when nothing is left of it after its scheme. */
function endOf(text: string, match: RegExpMatchArray): number | false {
  const start = match.index ?? 0;
  let address = match[0];
  for (;;) {
    const last = address.at(-1)!;
    const opening = CLOSING[last];
    if (TRAILING.has(last)) address = address.slice(0, -1);
    // A closing bracket the address did not open belongs to the text around it.
    else if (opening !== undefined && count(address, last) > count(address, opening)) address = address.slice(0, -1);
    else break;
  }
  if (!/^https?:\/\/[^/?#]/.test(address)) return false;
  return start + address.length;
}

export type Part = { text: string; href?: string };

/** The text as its parts: the addresses with their href, and the words between them. */
export function linksOf(text: string): Part[] {
  const parts: Part[] = [];
  let at = 0;
  for (const match of text.matchAll(ADDRESS)) {
    const start = match.index;
    const end = endOf(text, match);
    if (end === false) continue;
    if (start > at) parts.push({ text: text.slice(at, start) });
    const address = text.slice(start, end);
    parts.push({ text: address, href: address });
    at = end;
  }
  if (at < text.length) parts.push({ text: text.slice(at) });
  return parts;
}

export function WebLink({ href, children }: { href: string; children: ReactNode }) {
  if (!/^https?:\/\//i.test(href)) return <>{children}</>;
  return (
    <a className="web-link" href={href} target="_blank" rel="noopener noreferrer">
      {children}
    </a>
  );
}

/** Plain text with its addresses as links. */
export function Linked({ text }: { text: string }) {
  return (
    <>
      {linksOf(text).map((part, index) =>
        part.href === undefined ? (
          part.text
        ) : (
          <WebLink key={index} href={part.href}>
            {part.text}
          </WebLink>
        ),
      )}
    </>
  );
}

const InLink = createContext(false);

function BareAddress({ address }: { address: string }) {
  return useContext(InLink) ? address : <WebLink href={address}>{address}</WebLink>;
}

const bareAddresses: MarkdownInlinePlugin[] = [{
  pattern: ADDRESS,
  getEndIndex: endOf,
  render: (match, key) => {
    const text = match.input!;
    const address = text.slice(match.index, endOf(text, match) || undefined);
    return <BareAddress key={key} address={address} />;
  },
}];

/** A Slack-style shortcode such as `:coffee:`, not stuck to a word or a number on either side (so not `12:30:45`). */
const SHORTCODE = /(?<![A-Za-z0-9]):([a-z0-9_+-]+):(?![A-Za-z0-9])/g;

/** The emoji a shortcode's name stands for, or undefined when it names none. */
export function emojiOf(name: string): string | undefined {
  return isEmojiName(name) ? EMOJI[name] : undefined;
}

// Markdown runs these on prose only, so a shortcode in code stays as it is written.
const inlinePlugins: MarkdownInlinePlugin[] = [
  ...bareAddresses,
  {
    pattern: SHORTCODE,
    getEndIndex: (_text, match) => emojiOf(match[1]!) !== undefined && match.index! + match[0].length,
    render: (match) => emojiOf(match[1]!),
  },
];

const components: MarkdownComponents = {
  link: ({ href, children }) => <InLink.Provider value><WebLink href={href}>{children}</WebLink></InLink.Provider>,
  image: ({ alt }) => <span>{alt}</span>,
};

type Format = "strong" | "em" | "u" | "del";
const formats = new Map<string, Format>([
  ["b", "strong"], ["strong", "strong"], ["i", "em"], ["em", "em"], ["u", "u"], ["s", "del"], ["del", "del"],
]);

type ChatTag = MarkdownExtensionNode<"chat-html", "tag", { element?: Format | "br"; text: string }, "inline">;

const MAX_TAG_DEPTH = 32;
const CODE_OR_TAG = /(?<!`)(`+)(?!`)[\s\S]*?(?<!`)\1(?!`)|<(\/?)([a-z][\w-]*)(\s(?:[^"'<>]|"[^"]*"|'[^']*')*|\/\s*)?>/gi;

function chatTag(source: string): { data: ChatTag["data"]; length: number } | undefined {
  if (!/^<\/?[a-z]/i.test(source)) return;
  const tokens = source.matchAll(CODE_OR_TAG);
  const first = tokens.next().value;
  if (first?.index !== 0) return;
  const [raw, , closing, name, tail] = first;
  const length = raw.length;
  if (/^<br\s*\/?\s*>$/i.test(raw)) return { data: { element: "br", text: "" }, length };
  const tag = name!.toLowerCase();
  const element = formats.get(tag);
  const literal = { data: { text: raw }, length };
  if (!element || closing || tail?.trim()) return literal;

  const open = [tag];
  for (const token of tokens) {
    const [, , close, nested, attributes] = token;
    const next = nested?.toLowerCase();
    if (!next || !formats.has(next)) continue;
    if (!close) {
      if (open.length >= MAX_TAG_DEPTH) return literal;
      if (!attributes?.trimEnd().endsWith("/")) open.push(next);
    } else {
      if (attributes?.trim() || open.pop() !== next) return literal;
      if (!open.length) {
        const text = source.slice(length, token.index);
        return { data: { element, text }, length: token.index + token[0].length };
      }
    }
  }
  return literal;
}

const chatPlugins = [createMarkdownPlugin<"chat-html", ChatTag>({
  name: "chat-html",
  apiVersion: 1,
  parseKey: "1",
  syntax: {
    inline: [{
      startsWith: ["<"],
      maxSpan: 20_000,
      tokenize({ source, offset }) {
        const match = chatTag(source.slice(offset));
        if (!match) return { status: "no-match" };
        return {
          status: "match",
          end: offset + match.length,
          node: { type: "extension", plugin: "chat-html", name: "tag", display: "inline", data: match.data },
        };
      },
    }],
  },
  renderers: {
    tag: {
      toText: ({ data }) => data.text,
      render: ({ node }): ReactNode => {
        const { element: Tag, text } = node.data;
        if (!Tag) return text;
        if (Tag === "br") return <br />;
        return (
          <Tag>
            <Markdown display="inline" plugins={chatPlugins} inlinePlugins={inlinePlugins} components={components}>{text}</Markdown>
          </Tag>
        );
      },
    },
  },
})];

export function TextMarkdown({ children }: { children: string }) {
  return (
    <Markdown
      className="conversation-markdown" density="compact" headingLevelStart={3}
      plugins={chatPlugins} inlinePlugins={inlinePlugins} components={components}
    >
      {children}
    </Markdown>
  );
}
