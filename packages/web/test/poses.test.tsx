import assert from "node:assert/strict";
import { test } from "node:test";

import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import type { PosesResponse, Trial } from "@penelope/contract";

import { createApi } from "../src/model/api.ts";
import { Poses } from "../src/ui/Poses.tsx";

const outfit = { id: "coat", name: "コート" };
const poses: PosesResponse = { outfit, poses: [] };
const queued: Trial = { id: "one", kind: "pose", outfit, state: "queued" };
const done: Trial = { id: "one", kind: "pose", outfit, state: "done", face: null, seconds: 14, full_only: true };

test("editing a pose opens the same fields with the current options selected", async (t) => {
  t.after(cleanup);
  const wave = { id: "wave", name: "手を振る", prompt: "waving", by: "self", full_only: true, named: true, shape: "square", faceless: true, sample: true } as const;
  const api = createApi(async (url, init) => {
    if (url === "/api/poses") return Response.json({ ...poses, poses: [wave] });
    assert.equal(url, "/api/poses/wave");
    assert.equal(init?.method, "PUT");
    assert.deepEqual(JSON.parse(String(init?.body)), { name: wave.name, prompt: wave.prompt, full_only: true, named: false, shape: "square", faceless: true });
    return Response.json({ ...wave, named: false });
  }, { onUnauthorized: () => assert.fail("Unexpected 401") });
  render(<Poses api={api} />);
  fireEvent.click(await screen.findByRole("button", { name: "手を振るを直す" }));
  fireEvent.click(screen.getByRole("checkbox", { name: "指名できる" }));
  await act(async () => { fireEvent.click(screen.getByRole("button", { name: "ポーズを直す" })); });
  assert.equal(screen.queryByText("指名できる", { selector: "li *" }), null);
});

test("the first selected mood is sent first for the trial's face", async (t) => {
  t.after(cleanup);
  let sketch: unknown;
  const api = createApi(async (url, init) => {
    if (url === "/api/poses") return Response.json(poses);
    assert.equal(url, "/api/trials");
    sketch = JSON.parse(String(init?.body));
    return Response.json(queued, { status: 202 });
  }, { onUnauthorized: () => assert.fail("Unexpected 401") });
  render(<Poses api={api} />);
  fireEvent.change(await screen.findByLabelText("タグ"), { target: { value: "waving" } });
  fireEvent.click(screen.getByRole("checkbox", { name: "考え中" }));
  fireEvent.click(screen.getByRole("checkbox", { name: "うれしい" }));
  fireEvent.click(screen.getByRole("button", { name: "試し描き" }));
  await screen.findByText(/順番待ち/);
  assert.deepEqual(sketch, { pose: { prompt: "waving", full_only: false, shape: "portrait", moods: ["thinking", "happy"] } });
});

test("editing drawing tags while a trial status is in flight prevents its use as the sample", async (t) => {
  t.after(cleanup);
  let answerStatus!: (response: Response) => void;
  const status = new Promise<Response>((resolve) => { answerStatus = resolve; });
  let statusRequested!: () => void;
  const requested = new Promise<void>((resolve) => { statusRequested = resolve; });
  let saved: unknown;
  const api = createApi(async (url, init) => {
    if (url === "/api/poses" && init?.method === "POST") {
      saved = JSON.parse(String(init.body));
      return Response.json({ id: "pose", name: "手を振る", prompt: "waving, side view", by: "owner", full_only: false, named: false, shape: "portrait", sample: false }, { status: 201 });
    }
    if (url === "/api/poses") return Response.json(poses);
    if (url === "/api/trials") return Response.json(queued, { status: 202 });
    assert.equal(url, "/api/trials/one");
    statusRequested();
    return status;
  }, { onUnauthorized: () => assert.fail("Unexpected 401") });
  render(<Poses api={api} />);
  const tags = await screen.findByLabelText("タグ");
  fireEvent.change(screen.getByLabelText("名前"), { target: { value: "手を振る" } });
  fireEvent.change(tags, { target: { value: "waving" } });
  t.mock.timers.enable({ apis: ["setTimeout"] });
  await act(async () => { fireEvent.click(screen.getByRole("button", { name: "試し描き" })); });
  await act(async () => { t.mock.timers.tick(2000); await requested; });
  fireEvent.change(tags, { target: { value: "waving, side view" } });
  await act(async () => { answerStatus(Response.json(done)); });
  assert.equal(screen.queryByText(/14秒で描けました/), null);
  await act(async () => { fireEvent.click(screen.getByRole("button", { name: "ポーズを足す" })); });
  assert.deepEqual(saved, { name: "手を振る", prompt: "waving, side view", full_only: false, shape: "portrait", named: false });
});

test("stale trials refresh the current outfit and a retry shows the outfit it actually uses", async (t) => {
  t.after(cleanup);
  const jacket = { id: "jacket", name: "ジャケット" };
  const dress = { id: "dress", name: "ワンピース" };
  let current = outfit;
  const api = createApi(async (url) => {
    if (url === "/api/poses") return Response.json({ ...poses, outfit: current });
    if (url === "/api/trials") return Response.json({ ...queued, outfit: current }, { status: 202 });
    assert.equal(url, "/api/trials/one");
    current = jacket;
    return Response.json({ ...queued, state: "stale" });
  }, { onUnauthorized: () => assert.fail("Unexpected 401") });
  render(<Poses api={api} />);
  fireEvent.change(await screen.findByLabelText("タグ"), { target: { value: "waving" } });
  t.mock.timers.enable({ apis: ["setTimeout"] });
  await act(async () => { fireEvent.click(screen.getByRole("button", { name: "試し描き" })); });
  await act(async () => { t.mock.timers.tick(2000); });
  const afterStale = screen.queryByText("いまの服「ジャケット」で試し描きします。")?.textContent;
  current = dress;
  await act(async () => { fireEvent.click(screen.getByRole("button", { name: "もう一度描く" })); });
  assert.equal(screen.getByText("順番待ち · ワンピース").textContent, "順番待ち · ワンピース");
  assert.equal(screen.queryByText("いまの服「ワンピース」で試し描きします。")?.textContent, "いまの服「ワンピース」で試し描きします。");
  assert.equal(afterStale, "いまの服「ジャケット」で試し描きします。");
});

test("a trial image that fails to display is not offered or saved as the sample", async (t) => {
  t.after(cleanup);
  let saved: unknown;
  const api = createApi(async (url, init) => {
    if (url === "/api/poses" && init?.method === "POST") {
      saved = JSON.parse(String(init.body));
      return Response.json({ id: "pose", name: "手を振る", prompt: "waving", by: "owner", full_only: false, named: false, shape: "portrait", sample: false }, { status: 201 });
    }
    if (url === "/api/poses") return Response.json(poses);
    if (url === "/api/trials") return Response.json(queued, { status: 202 });
    if (url === "/api/trials/one/full") return new Response("invalid image", { headers: { "content-type": "image/webp" } });
    assert.equal(url, "/api/trials/one");
    return Response.json({ ...done, full_only: false });
  }, { onUnauthorized: () => assert.fail("Unexpected 401") });
  render(<Poses api={api} />);
  fireEvent.change(await screen.findByLabelText("タグ"), { target: { value: "waving" } });
  fireEvent.change(screen.getByLabelText("名前"), { target: { value: "手を振る" } });
  t.mock.timers.enable({ apis: ["setTimeout"] });
  await act(async () => { fireEvent.click(screen.getByRole("button", { name: "試し描き" })); });
  await act(async () => { t.mock.timers.tick(2000); });
  fireEvent.error(screen.getByRole("img", { name: "試し描き・全身" }));
  screen.getByText("試し描きの画像を表示できませんでした。");
  const offeredSample = screen.queryByText("この絵がポーズの見本になります。")?.textContent;
  await act(async () => { fireEvent.click(screen.getByRole("button", { name: "ポーズを足す" })); });
  assert.deepEqual(saved, { name: "手を振る", prompt: "waving", full_only: false, shape: "portrait", named: false });
  assert.equal(offeredSample, undefined);
});

test("a trial that expires before save is dropped without losing the draft or saving without consent", async (t) => {
  t.after(cleanup);
  const saves: unknown[] = [];
  const api = createApi(async (url, init) => {
    if (url === "/api/poses" && init?.method === "POST") {
      saves.push(JSON.parse(String(init.body)));
      return Response.json({ error: "stale-trial" }, { status: 409 });
    }
    if (url === "/api/poses") return Response.json(poses);
    if (url === "/api/trials") return Response.json(queued, { status: 202 });
    if (url === "/api/trials/one/full") return new Response(new Uint8Array([0]), { headers: { "content-type": "image/webp" } });
    assert.equal(url, "/api/trials/one");
    return Response.json(done);
  }, { onUnauthorized: () => assert.fail("Unexpected 401") });
  render(<Poses api={api} />);
  const tags = await screen.findByLabelText("タグ") as HTMLInputElement;
  const name = screen.getByLabelText("名前") as HTMLInputElement;
  fireEvent.change(name, { target: { value: "走り去る" } });
  fireEvent.change(tags, { target: { value: "running, from behind" } });
  fireEvent.click(screen.getByRole("checkbox", { name: "気分を問わない" }));
  fireEvent.click(screen.getByRole("checkbox", { name: "全身だけ" }));
  t.mock.timers.enable({ apis: ["setTimeout"] });
  await act(async () => { fireEvent.click(screen.getByRole("button", { name: "試し描き" })); });
  await act(async () => { t.mock.timers.tick(2000); });
  fireEvent.load(screen.getByRole("img", { name: "試し描き・全身" }));
  fireEvent.change(name, { target: { value: "駆けていく後ろ姿" } });
  await act(async () => { fireEvent.click(screen.getByRole("button", { name: "ポーズを足す" })); });
  assert.match(screen.getByRole("alert").textContent ?? "", /別の試し描き/);
  assert.equal(tags.value, "running, from behind");
  assert.equal(name.value, "駆けていく後ろ姿");
  assert.deepEqual(saves, [{ name: "駆けていく後ろ姿", prompt: "running, from behind", full_only: true, shape: "portrait", faceless: true, named: false, trial: "one" }]);
});
