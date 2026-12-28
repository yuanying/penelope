import assert from "node:assert/strict";
import { test } from "node:test";

import { cleanup, fireEvent, render, screen, waitForElementToBeRemoved, within } from "@testing-library/react";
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

function showSubAgent(saved: SettingsResponse["sub_agent_selection"], catalog = true) {
  const settings: SettingsResponse = {
    models: catalog ? [
      { provider: "example", id: "reasoner", name: "Reasoner", context_window: 128000, thinking_levels: ["low", "high"] },
      { provider: "example", id: "chat", name: "Chat", context_window: 32000, thinking_levels: ["off"] },
    ] : [],
    default: catalog ? { model: "example/chat", thinking: "off" } : null,
    selection: { model: "example/reasoner", thinking: "high" },
    night_default: null,
    night_selection: null,
    sub_agent_selection: saved,
  };
  const puts: { path: string; body: unknown }[] = [];
  const api = createApi(async (path, init) => {
    if (init?.method === "PUT") {
      const body = JSON.parse(String(init.body)) as SettingsResponse["sub_agent_selection"];
      puts.push({ path: String(path), body });
      return Response.json({ ...settings, sub_agent_selection: body });
    }
    return path === "/api/settings" ? Response.json(settings) : Response.json({ outfit: null, poses: [], wearing: null, outfits: [] });
  }, { onUnauthorized: () => assert.fail("Unexpected 401") });
  render(<Settings api={api} agentName="Iris" />);
  return puts;
}

test("saving the daytime pair explicitly pins it for sub-agents alone", async (t) => {
  t.after(cleanup);
  const puts = showSubAgent(null);
  const model = await screen.findByRole("combobox", { name: "サブエージェントのモデル" });
  fireEvent.click(within(model.closest("form")!).getByRole("button", { name: "保存" }));
  await screen.findByRole("button", { name: "日中と同じに戻す" });
  assert.deepEqual(puts, [{ path: "/api/settings/sub-agent", body: { model: "example/reasoner", thinking: "high" } }]);
});

test("resetting the sub-agent selection sends null and shows the daytime model and thinking again", async (t) => {
  t.after(cleanup);
  const puts = showSubAgent({ model: "example/chat", thinking: "off" });
  const reset = await screen.findByRole("button", { name: "日中と同じに戻す" });
  fireEvent.click(reset);
  await waitForElementToBeRemoved(reset);
  assert.deepEqual(puts, [{ path: "/api/settings/sub-agent", body: null }]);
  assert.equal((screen.getByRole("combobox", { name: "サブエージェントのモデル" }) as HTMLSelectElement).value, "example/reasoner");
  assert.equal((screen.getByRole("combobox", { name: "サブエージェントの思考の深さ" }) as HTMLSelectElement).value, "high");
});

test("a missing sub-agent model warns that the daytime pair will be used", async (t) => {
  t.after(cleanup);
  showSubAgent({ model: "example/gone", thinking: "low" });
  await screen.findByText(/example\/gone.*利用できません。日中の設定を使います/);
});

test("a missing Claude bridge sub-agent model warns of failure instead of showing a daytime fallback", async (t) => {
  t.after(cleanup);
  showSubAgent({ model: "claude-bridge/gone", thinking: "low" });
  await screen.findByText(/claude-bridge\/gone.*利用できません。.*失敗します/);
  assert.equal((screen.getByRole("combobox", { name: "サブエージェントのモデル" }) as HTMLSelectElement).value, "");
});

test("without a catalog the owner can still clear a saved sub-agent selection", async (t) => {
  t.after(cleanup);
  const puts = showSubAgent({ model: "example/chat", thinking: "off" }, false);
  const reset = await screen.findByRole("button", { name: "日中と同じに戻す" });
  fireEvent.click(reset);
  await waitForElementToBeRemoved(reset);
  assert.deepEqual(puts, [{ path: "/api/settings/sub-agent", body: null }]);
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
    const shown = { current: Array.from(view.container.querySelectorAll(".settings-current")).at(-1)?.textContent ?? "", value: (thinking as HTMLSelectElement).value };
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
