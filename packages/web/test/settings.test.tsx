import assert from "node:assert/strict";
import { test } from "node:test";

import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import type { SettingsResponse } from "@penelope/contract";

import { createApi } from "../src/model/api.ts";
import { Settings } from "../src/ui/Settings.tsx";

test("choosing another model makes only its supported thinking levels selectable", async (t) => {
  t.after(cleanup);
  const settings: SettingsResponse = {
    models: [
      { provider: "example", id: "reasoner", name: "Reasoner", context_window: 128000, thinking_levels: ["off", "high"] },
      { provider: "example", id: "org/chat", name: "Chat", context_window: 32000, thinking_levels: ["off"] },
    ],
    default: { model: "example/reasoner", thinking: "high" },
    night_default: null,
    selection: null,
    night_selection: null,
    sub_agent_selection: null,
  };
  const api = createApi(async (path) => path === "/api/settings" ? Response.json(settings) : Response.json({ outfit: null, poses: [], wearing: null, outfits: [] }), {
    onUnauthorized: () => assert.fail("Unexpected 401"),
  });
  render(<Settings api={api} agentName="Iris" />);
  const model = await screen.findByRole("combobox", { name: "モデル" });
  fireEvent.change(model, { target: { value: "example/org/chat" } });
  const thinking = screen.getByRole("combobox", { name: "思考の深さ" });
  assert.deepEqual(within(thinking).getAllByRole("option").map((option) => option.textContent), ["オフ"]);
});

test("saving the night form sends the selection to the night setting alone", async (t) => {
  t.after(cleanup);
  const settings: SettingsResponse = {
    models: [
      { provider: "example", id: "reasoner", name: "Reasoner", context_window: 128000, thinking_levels: ["off", "high"] },
      { provider: "example", id: "chat", name: "Chat", context_window: 32000, thinking_levels: ["off"] },
    ],
    default: { model: "example/reasoner", thinking: "high" },
    night_default: null,
    selection: null,
    night_selection: null,
    sub_agent_selection: null,
  };
  const puts: { path: string; body: unknown }[] = [];
  const api = createApi(async (path, init) => {
    if (init?.method === "PUT") {
      const body = JSON.parse(String(init.body)) as typeof settings.selection;
      puts.push({ path: String(path), body });
      return Response.json({ ...settings, night_selection: body });
    }
    return path === "/api/settings" ? Response.json(settings) : Response.json({ outfit: null, poses: [], wearing: null, outfits: [] });
  }, { onUnauthorized: () => assert.fail("Unexpected 401") });
  render(<Settings api={api} agentName="Iris" />);
  // Nothing saved and no night default: the night form starts from the daytime setting.
  const nightModel = await screen.findByRole("combobox", { name: "夜のモデル" });
  assert.equal((nightModel as HTMLSelectElement).value, "example/reasoner");
  fireEvent.change(nightModel, { target: { value: "example/chat" } });
  const nightForm = nightModel.closest("form")!;
  fireEvent.click(within(nightForm).getByRole("button", { name: "保存" }));
  await within(nightForm).findByText("保存しました");
  assert.deepEqual(puts, [{ path: "/api/settings/night", body: { model: "example/chat", thinking: "off" } }]);
  assert.equal((screen.getByRole("combobox", { name: "モデル" }) as HTMLSelectElement).value, "example/reasoner");
});

test("the night setting follows the daytime pair when the night default model is not offered", async (t) => {
  t.after(cleanup);
  const models: SettingsResponse["models"] = [
    { provider: "example", id: "reasoner", name: "Reasoner", context_window: 128000, thinking_levels: ["low", "high"] },
  ];
  const show = async (night_default: SettingsResponse["night_default"]) => {
    const settings: SettingsResponse = {
      models, default: { model: "example/reasoner", thinking: "low" }, night_default, selection: null, night_selection: null, sub_agent_selection: null,
    };
    const api = createApi(async (path) => path === "/api/settings" ? Response.json(settings) : Response.json({ outfit: null, poses: [], wearing: null, outfits: [] }), {
      onUnauthorized: () => assert.fail("Unexpected 401"),
    });
    const view = render(<Settings api={api} agentName="Iris" />);
    const thinking = await screen.findByRole("combobox", { name: "夜の思考の深さ" });
    const shown = { current: view.container.querySelectorAll(".settings-current")[1]?.textContent ?? "", value: (thinking as HTMLSelectElement).value };
    cleanup();
    return shown;
  };
  // The default night model is gone: the runner uses the daytime model and thinking level as they are.
  const missing = await show({ model: "example/missing", thinking: "high" });
  assert.match(missing.current, /日中と同じ.*低い/);
  assert.equal(missing.value, "low");
  // Only the night thinking level is set: it still applies to the daytime model.
  const thinkingOnly = await show({ thinking: "high" });
  assert.match(thinkingOnly.current, /既定.*高い/);
  assert.equal(thinkingOnly.value, "high");
});
