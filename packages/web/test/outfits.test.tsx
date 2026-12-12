import assert from "node:assert/strict";
import { test } from "node:test";

import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import type { OutfitsResponse } from "@penelope/contract";

import { createApi } from "../src/model/api.ts";
import { Outfits } from "../src/ui/Outfits.tsx";
import { Settings } from "../src/ui/Settings.tsx";

const path = "/api/wardrobe/outfits";
const coat = { id: "coat", name: "コート", prompt: "red coat", by: "self", sample: true } as const;
const knit = { id: "knit", name: "ニット", prompt: "white knit", by: "gift", from: "helper", sample: false } as const;

function openSettings(outfits: OutfitsResponse, reply: (url: string, init?: RequestInit) => Promise<Response>) {
  const api = createApi(async (url, init) => {
    if (url === "/api/settings") return Response.json({ models: [], selection: null, night_selection: null, default: null, night_default: null });
    if (url === "/api/poses") return Response.json({ outfit: null, poses: [] });
    if (url === path && !init?.method) return Response.json(outfits);
    return reply(String(url), init);
  }, { onUnauthorized: () => assert.fail("Unexpected 401") });
  render(<Settings api={api} agentName="Iris" />);
  return within(screen.getByRole("region", { name: "服" }));
}

test("the owner can attach a visible outfit trial while no outfit is worn", async (t) => {
  t.after(cleanup);
  const draft = { name: "レインコート", prompt: "yellow raincoat" };
  const trial = { id: "one", kind: "outfit" };
  const view = openSettings({ wearing: null, outfits: [] }, async (url, init) => {
    if (url === "/api/trials") {
      assert.deepEqual(JSON.parse(String(init?.body)), { outfit: { prompt: draft.prompt } });
      return Response.json({ ...trial, state: "queued" }, { status: 202 });
    }
    if (url === "/api/trials/one") return Response.json({ ...trial, state: "done", face: "neutral", seconds: 4, full_only: false });
    if (url === "/api/trials/one/full") return new Response(new Uint8Array([0]), { headers: { "content-type": "image/webp" } });
    assert.equal(url, path);
    assert.deepEqual(JSON.parse(String(init?.body)), { ...draft, trial: "one" });
    return Response.json({ ...draft, id: "raincoat", by: "owner", sample: true }, { status: 201 });
  });
  fireEvent.change(await view.findByLabelText("タグ"), { target: { value: draft.prompt } });
  t.mock.timers.enable({ apis: ["setTimeout"] });
  await act(async () => { fireEvent.click(view.getByRole("button", { name: "試し描き" })); });
  await act(async () => { t.mock.timers.tick(2000); });
  fireEvent.load(view.getByRole("img", { name: "試し描き・全身" }));
  fireEvent.change(view.getByLabelText("名前"), { target: { value: draft.name } });
  await act(async () => { fireEvent.click(view.getByRole("button", { name: "服を足す" })); });
  const sample = view.getByRole("img", { name: "レインコートの見本" }) as HTMLImageElement;
  assert.equal(new URL(sample.src).pathname, `${path}/raincoat/sample`);
});

test("the owner can rename the worn outfit without sending a trial", async (t) => {
  t.after(cleanup);
  const view = openSettings({ wearing: { id: coat.id, name: coat.name }, outfits: [coat, knit] }, async (url, init) => {
    assert.equal(url, `${path}/coat`);
    assert.equal(init?.method, "PUT");
    assert.deepEqual(JSON.parse(String(init?.body)), { name: "冬のコート", prompt: coat.prompt });
    return Response.json({ ...coat, name: "冬のコート" });
  });
  fireEvent.click(await view.findByRole("button", { name: "コートを直す" }));
  fireEvent.change(view.getByLabelText("名前"), { target: { value: "冬のコート" } });
  await act(async () => { fireEvent.click(view.getByRole("button", { name: "服を直す" })); });
  const row = within(view.getByRole("img", { name: "冬のコートの見本" }).closest("li")!);
  row.getByText("いま着ている服");
});

test("refreshing the worn outfit still applies when an edit was saved during the refresh", async (t) => {
  t.after(cleanup);
  let finishRefresh!: (response: Response) => void;
  const refresh = new Promise<Response>((resolve) => { finishRefresh = resolve; });
  let reads = 0;
  const api = createApi(async (url, init) => {
    if (url === path) {
      return ++reads === 1 ? Response.json({ wearing: { id: coat.id, name: coat.name }, outfits: [coat, knit] }) : refresh;
    }
    if (url === `${path}/knit` && init?.method === "DELETE") return Response.json({ error: "outfit-worn" }, { status: 409 });
    assert.equal(url, `${path}/coat`);
    assert.equal(init?.method, "PUT");
    return Response.json({ ...coat, name: "冬のコート" });
  }, { onUnauthorized: () => assert.fail("Unexpected 401") });
  render(<Outfits api={api} />);
  fireEvent.click(await screen.findByRole("button", { name: "ニットを削除" }));
  const dialog = screen.getByRole("alertdialog", { name: "服を削除しますか？" });
  await act(async () => { fireEvent.click(within(dialog).getByRole("button", { name: "削除する" })); });
  fireEvent.click(screen.getByRole("button", { name: "コートを直す" }));
  fireEvent.change(screen.getByLabelText("名前"), { target: { value: "冬のコート" } });
  await act(async () => { fireEvent.click(screen.getByRole("button", { name: "服を直す" })); });
  await act(async () => {
    finishRefresh(Response.json({ wearing: { id: knit.id, name: knit.name }, outfits: [coat, knit] }));
  });

  assert.ok(!screen.queryByRole("button", { name: "ニットを削除" }));
  screen.getByRole("button", { name: "冬のコートを削除" });
});

test("only unworn outfits can be deleted from settings, after confirmation", async (t) => {
  t.after(cleanup);
  let deleted = false;
  const view = openSettings({ wearing: { id: coat.id, name: coat.name }, outfits: [coat, knit] }, async (url, init) => {
    assert.equal(url, `${path}/knit`);
    assert.equal(init?.method, "DELETE");
    deleted = true;
    return new Response(null, { status: 204 });
  });
  fireEvent.click(await view.findByRole("button", { name: "ニットを削除" }));
  assert.equal(deleted, false);
  const confirmation = screen.getByRole("alertdialog", { name: "服を削除しますか？" });
  await act(async () => { fireEvent.click(within(confirmation).getByRole("button", { name: "削除する" })); });
  assert.equal(view.queryByText("ニット"), null);
  assert.equal(view.queryByRole("button", { name: "コートを削除" }), null);
});
