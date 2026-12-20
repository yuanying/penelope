// Bare HTTP and HTTPS addresses become links that open in a new tab.
// Surrounding punctuation and closing brackets are not part of the link.
// Slack-style shortcodes (`:coffee:`) become their emoji.
import { Markdown, type MarkdownComponents, type MarkdownInlinePlugin } from "@astryxdesign/core/Markdown";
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

export function TextMarkdown({ children }: { children: string }) {
  return (
    <Markdown className="conversation-markdown" density="compact" headingLevelStart={3} inlinePlugins={inlinePlugins} components={components}>
      {children}
    </Markdown>
  );
}
