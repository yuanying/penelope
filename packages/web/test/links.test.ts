// The addresses in what she and the owner write: only http and https, and
// without the punctuation or the closing bracket after them.
import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { emojiOf, linksOf, TextMarkdown } from "@penelope/web-ui";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";

/** The parts as [text, href] pairs; a part with no href is plain text. */
const parts = (text: string) => linksOf(text).map((part) => (part.href === undefined ? [part.text] : [part.text, part.href]));

describe("the addresses in a text", () => {
  it("finds a bare address among the words", () => {
    assert.deepEqual(parts("see https://example.com/a?b=1#c now"), [["see "], ["https://example.com/a?b=1#c", "https://example.com/a?b=1#c"], [" now"]]);
  });

  it("finds http as well as https, and more than one", () => {
    assert.deepEqual(parts("http://a.example.com and https://b.example.com"), [
      ["http://a.example.com", "http://a.example.com"],
      [" and "],
      ["https://b.example.com", "https://b.example.com"],
    ]);
  });

  it("leaves the text as it is when there is none", () => {
    assert.deepEqual(parts("ありません"), [["ありません"]]);
    assert.deepEqual(parts(""), []);
  });

  it("ends an address at Japanese words that follow it with no space", () => {
    assert.deepEqual(parts("https://example.com/pr/1を見てください"), [["https://example.com/pr/1", "https://example.com/pr/1"], ["を見てください"]]);
  });

  it("keeps the punctuation after an address out of it", () => {
    for (const end of ["。", "、", ".", ",", ":", ";", "!", "?", "'", '"', "*", "_", "~"]) {
      assert.deepEqual(parts(`https://example.com/x${end}`), [["https://example.com/x", "https://example.com/x"], [end]], end);
    }
  });

  it("keeps a closing bracket out of it, unless the address opened one", () => {
    assert.deepEqual(parts("（https://example.com/x）"), [["（"], ["https://example.com/x", "https://example.com/x"], ["）"]]);
    assert.deepEqual(parts("(https://example.com/x)"), [["("], ["https://example.com/x", "https://example.com/x"], [")"]]);
    assert.deepEqual(parts("[https://example.com/x]"), [["["], ["https://example.com/x", "https://example.com/x"], ["]"]]);
    assert.deepEqual(parts("https://example.com/wiki/Foo_(bar)."), [["https://example.com/wiki/Foo_(bar)", "https://example.com/wiki/Foo_(bar)"], ["."]]);
  });

  it("links no other scheme", () => {
    for (const text of ["javascript:alert(1)", "mailto:someone@example.com", "file:///etc/passwd", "data:text/html,x", "ftp://example.com", "www.example.com"]) {
      assert.deepEqual(parts(text), [[text]], text);
    }
  });

  it("does not take an address with nothing after its scheme", () => {
    assert.deepEqual(parts("https:// と書く"), [["https:// と書く"]]);
  });

  it("does not take https inside a word", () => {
    assert.deepEqual(parts("xhttps://example.com"), [["xhttps://example.com"]]);
  });
});

function rendered(markdown: string) {
  const box = document.createElement("div");
  box.innerHTML = renderToStaticMarkup(createElement(TextMarkdown, null, markdown));
  return box;
}

describe("inline HTML in conversation Markdown", () => {
  it("breaks the line at each spelling of br", () => {
    const box = rendered("春<br>夏<BR/>秋<br />冬");
    assert.deepEqual(Array.from(box.querySelectorAll("br"), (br) => br.nextSibling?.textContent), ["夏", "秋", "冬"]);
  });

  it("keeps Markdown, links and emoji inside paired formatting tags", () => {
    const box = rendered("<B>朝</b><strong>昼</strong><i>夕</i><em>夜</em><s>昨日</s><del>明日</del><u>**今日** [休憩](https://example.com) :coffee:</u>");
    assert.deepEqual(Array.from(box.querySelectorAll("b, strong"), (el) => el.textContent), ["朝", "昼", "今日"]);
    assert.deepEqual(Array.from(box.querySelectorAll("i, em"), (el) => el.textContent), ["夕", "夜"]);
    assert.deepEqual(Array.from(box.querySelectorAll("s, del"), (el) => el.textContent), ["昨日", "明日"]);
    assert.equal(box.querySelector("u")?.textContent, "今日 休憩 ☕");
    assert.equal(box.querySelector("u a")?.getAttribute("href"), "https://example.com");
  });

  it("leaves tags with attributes, other tags and unmatched pairs as text", () => {
    const input = '<br id=x><b title="hi">朝</b><img src=x onerror=alert(1)><a href="https://example.com">昼</a><i>夕</em><u>夜';
    const box = rendered(input);
    assert.equal(box.textContent, input);
    assert.ok(!box.querySelector("br, b, img, a, i, em, u"));
  });

  it("keeps tags literal in inline and fenced code", () => {
    const box = rendered("`<br>`\n\n```\n<b><br></b>\n```");
    assert.equal(box.textContent, "<br><b><br></b>");
  });
});

describe("emoji shortcodes in a text", () => {
  const shown = (markdown: string) => rendered(markdown).textContent;

  it("knows an emoji by its Slack name", () => {
    assert.equal(emojiOf("coffee"), "☕");
    assert.equal(emojiOf("+1"), "👍");
    assert.equal(emojiOf("no_such_emoji"), undefined);
    assert.equal(emojiOf("constructor"), undefined);
  });

  it("shows a known shortcode as its emoji and leaves an unknown one as it is", () => {
    assert.equal(shown("コーヒー :coffee: どうぞ :+1::no_such_emoji:"), "コーヒー ☕ どうぞ 👍:no_such_emoji:");
    assert.equal(shown(":white_check_mark:済み"), "✅済み");
  });

  it("leaves a shortcode in code as it is written", () => {
    assert.equal(shown("`:coffee:`"), ":coffee:");
    assert.equal(shown("```\n:coffee:\n```"), ":coffee:");
  });

  it("leaves times and addresses alone", () => {
    assert.equal(shown("12:30:45 と 10:100:00"), "12:30:45 と 10:100:00");
    assert.equal(shown("https://example.com:8080/a:b: :b:"), "https://example.com:8080/a:b: 🅱️");
  });
});
