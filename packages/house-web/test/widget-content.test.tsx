import assert from "node:assert/strict";
import { afterEach, test } from "node:test";
import { act, cleanup, fireEvent, render } from "@testing-library/react";

import WidgetContent from "../src/widget/WidgetContent.tsx";

afterEach(cleanup);

test("a repeated button resolves the pressed row's context, including function calls", async () => {
  const presses: unknown[] = [];
  const context = { id: { "@path": "id" }, label: { "@call": "formatString", args: { value: "row ${id}" } } };
  const view = render(<WidgetContent title="Board" data={{ notes: [{ id: "a" }, { id: "b" }] }}
    actions={{ done: { kind: "patch" } }} onPress={press => presses.push(press)} components={[
      { id: "root", component: "List", children: { path: "/notes", componentId: "mark" } },
      { id: "mark", component: "Button", child: "label", action: { event: { name: "done", context } } },
      { id: "label", component: "Text", text: { "@path": "id" } },
    ]} />);
  await act(async () => fireEvent.click(view.getByRole("button", { name: "b" })));
  assert.deepEqual(presses, [{ action: "done", component: "mark", context: { id: "b", label: "row b" } }]);
});

test("formatDate shows the viewer's date and time, not the timestamp's offset", (t) => {
  const previous = process.env.TZ;
  process.env.TZ = "Asia/Tokyo";
  t.after(() => {
    if (previous === undefined) delete process.env.TZ;
    else process.env.TZ = previous;
  });
  const text = { "@call": "formatDate", args: { value: "2026-12-25T20:30:00Z", format: "yyyy-MM-dd HH:mm" } };
  const view = render(<WidgetContent title="Time" components={[{ id: "root", component: "Text", text }]} />);
  assert.equal(view.container.textContent, "2026-12-26 05:30");
});

test("each repeated card reads its own row as plain text, even for Markdown links", () => {
  const notes = [{ text: "[link](https://example.com)" }, { text: "Second" }];
  const view = render(<WidgetContent title="Board" data={{ notes }} components={[
    { id: "root", component: "List", children: { path: "/notes", componentId: "card" } },
    { id: "card", component: "Card", child: "body" },
    { id: "body", component: "Text", text: { "@path": "text" } },
  ]} />);
  assert.equal(view.container.textContent, "[link](https://example.com)Second");
  assert.equal(view.queryByRole("link"), null);
});
