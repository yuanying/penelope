import assert from "node:assert/strict";
import { test } from "node:test";

import { validateWidget } from "../src/index.ts";

const widget = (text: unknown) => ({ title: "Today", components: [{ id: "root", component: "Text", text }] });

test("strict validation rejects undeclared component fields", () => {
  const input = widget("hello");
  Object.assign(input.components[0]!, { href: "https://example.com/" });
  assert.match(validateWidget(input).problems[0]!.path, /components\/0/);
});

test("a forbidden call inside a formatString argument points to the template", () => {
  const text = { "@call": "formatString", args: { value: "${not(value:unknown())}" } };
  const [problem] = validateWidget(widget(text)).problems;
  assert.equal(problem?.path, "/components/0/text/args/value");
  assert.match(problem.message, /unknown/);
});

test("the function allowlist also applies to call without an @ in component declarations", () => {
  const input = { ...widget({ call: "openUrl", args: {} }), data: { call: "not a function" } };
  assert.deepEqual(validateWidget(input).problems.map(p => p.path), ["/components/0/text"]);
});

test("data is not parsed as an expression", () => {
  const text = { "@call": "formatString", args: { value: "${/note}" } };
  assert.deepEqual(validateWidget({ ...widget(text), data: { note: "${unknown()}" } }).problems, []);
});

test("a template cannot come from data that can change after validation", () => {
  const text = { "@call": "formatString", args: { value: { "@path": "/note" } } };
  assert.ok(validateWidget(widget(text)).problems.length);
});

test("the house checks literal badge tones and progress values but allows data bindings", () => {
  const input = { title: "Tasks", components: [
    { id: "root", component: "Column", children: ["tag", "bar"] },
    { id: "tag", component: "Badge", text: "Open", tone: "bad" },
    { id: "bar", component: "Progress", value: -1 },
  ] };
  assert.deepEqual(validateWidget(input).problems.map(p => p.path), ["/components/1/tone", "/components/2/value"]);
  Object.assign(input.components[1]!, { tone: { "@path": "/tone" } });
  Object.assign(input.components[2]!, { value: { "@path": "/value" } });
  assert.deepEqual(validateWidget(input).problems, []);
});

test("nesting counts references, including the repeated component in a template", () => {
  const components = Array.from({ length: 19 }, (_, i) => ({ id: `c${i}`, component: "Card", child: `c${i + 1}` }));
  const input = { title: "Deep", components: [
    { id: "root", component: "List", children: { path: "/items", componentId: "c0" } },
    ...components, { id: "c19", component: "Divider" },
  ] };
  assert.match(validateWidget(input).problems[0]!.message, /nesting exceeds 20/);
});

test("nested list templates cannot multiply a small input past 2000 rendered components", () => {
  const lists = Array.from({ length: 8 }, (_, i) => ({
    id: i === 0 ? "root" : `c${i}`, component: "List", children: { path: "/a", componentId: `c${i + 1}` },
  }));
  const components = [...lists, { id: "c8", component: "Divider" }];
  const result = validateWidget({ title: "Nested", components, data: { a: Array(10).fill(0) } });
  assert.match(result.problems[0]!.message, /2000/);
});

test("the byte limit counts UTF-8 and fills in omitted data", () => {
  const input = widget("あ".repeat(10_000));
  const room = 32768 - Buffer.byteLength(JSON.stringify({ ...input, data: {} }));
  assert.deepEqual(validateWidget(widget(input.components[0]!.text + "x".repeat(room))).problems, []);
  assert.ok(validateWidget(widget(input.components[0]!.text + "x".repeat(room + 1))).problems.length);
});
