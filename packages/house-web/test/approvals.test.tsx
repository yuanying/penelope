import assert from "node:assert/strict";
import { afterEach, it } from "node:test";

import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";

import { HOUSE_ERRORS, type HouseAccessDetail, type HouseApprovalDetail } from "@penelope/contract";

import { App } from "../src/ui/App.tsx";
import { FakeHouse } from "./fake-house.ts";

afterEach(cleanup);

const emptyAccess = { pending: [], history: [], unavailable: [] };
const request: HouseApprovalDetail = {
  id: "a", agent_id: "ivy", room_id: "living", tool: "calendar__create",
  source: { kind: "house-tool", name: "Calendar", asker: "Example" },
  requested_at: "2030-05-01T12:00:00Z", expires_at: "2030-05-08T12:00:00Z",
  title: "Book club", summary: "Friday", question: "Invite Lee?", fields: [{ label: "Guest", value: "lee@example.com" }],
  effect: "Sends invitations", choices: ["once", "always", "deny"], always: { scope: "Every guest" },
  state: { status: "pending" },
};

async function open(answer: typeof fetch) {
  const house = new FakeHouse();
  render(<App open={house.open} fetch={(path, init) => String(path).startsWith("/api/approvals") ? answer(path, init) : house.fetch(path, init)} />);
  await act(async () => { house.ready(); });
  return house;
}

const button = (name: RegExp) => screen.getByRole("button", { name }) as HTMLButtonElement;
const choose = (name: string) => fireEvent.click(screen.getByRole("radio", { name }));

async function detail(answer: typeof fetch) {
  const house = await open((path, init) => String(path) === "/api/approvals"
    ? Promise.resolve(Response.json({ enabled: true, pending: [request], history: [], access: emptyAccess })) : answer(path, init));
  fireEvent.click(button(/承認待ち 1 件/));
  await act(async () => { fireEvent.click(button(/Book club/)); });
  return house;
}

const access: HouseAccessDetail = {
  id: "access.ivy.request-1", agent_id: "ivy", request_id: "request-1", agent: "ivy-deployment",
  origin: "access", answer: "elsewhere", title: "ssh: node-a", requested_at: request.requested_at,
  expires_at: "2030-05-02T12:00:00Z", status: "pending", fields: [{ label: "理由", value: "repair", claimed: true }],
};

it("copies just the displayed command with the deployment name and original request ID, never a newline", async t => {
  let copied = "";
  t.mock.method(navigator.clipboard, "writeText", async (text: string) => { copied = text; });
  const kube = {
    ...access, id: "access.ivy.request-2", request_id: "request-2", title: "kube: example-repair（60 分）",
    fields: [{ label: "権限", value: "example-repair", claimed: false }, ...access.fields],
  };
  await open(async path => Response.json(String(path) === "/api/approvals" ? {
    enabled: true, pending: [request], history: [], access: { pending: [access, kube], history: [], unavailable: [] },
  } : kube));
  fireEvent.click(button(/承認待ち 3 件/));
  assert.ok(button(/ssh: node-a/));
  await act(async () => { fireEvent.click(button(/kube: example-repair/)); });
  assert.equal(screen.queryByRole("radio"), null);
  assert.ok(screen.getByText("example-repair"));
  const command = screen.getByText("penelope-grant --agent ivy-deployment grant request-2");
  await act(async () => { fireEvent.click(button(/コマンドをコピー/)); });
  assert.equal(copied, command.textContent);
  assert.ok(!copied.includes("\n"));
  assert.ok(screen.getByText(/コピーしました/));
});

it("announces a clipboard refusal and leaves the command available for manual selection", async t => {
  t.mock.method(navigator.clipboard, "writeText", async () => { throw new Error("denied"); });
  await open(async path => Response.json(String(path) === "/api/approvals" ? {
    enabled: true, pending: [], history: [], access: { pending: [access], history: [], unavailable: [] },
  } : access));
  fireEvent.click(button(/承認待ち 1 件/));
  await act(async () => { fireEvent.click(button(/ssh: node-a/)); });
  await act(async () => { fireEvent.click(button(/コマンドをコピー/)); });
  assert.ok(screen.getByText(/コピーできませんでした/).closest('[role="status"]'));
  const command = screen.getByText(/^penelope-grant --agent/);
  command.focus();
  assert.equal(document.getSelection()?.toString(), command.textContent);
});

for (const inside of [true, false]) {
  it(inside ? "moves focus from the disappearing copy button to the result" : "leaves focus outside the command alone when a result arrives", async () => {
    let item = access;
    const house = await open(async path => {
      if (String(path) !== "/api/approvals") return Response.json(item);
      const pending = item.status === "pending";
      return Response.json({ enabled: true, pending: [], history: [],
        access: { pending: pending ? [item] : [], history: pending ? [] : [item], unavailable: [] } });
    });
    fireEvent.click(button(/承認待ち 1 件/));
    await act(async () => { fireEvent.click(button(/ssh: node-a/)); });
    const back = button(/一覧に戻る/);
    (inside ? button(/をコピー$/) : back).focus();
    item = { ...access, status: "denied", fields: [], outcome: { at: access.requested_at } };
    await act(async () => house.sources[0]!.emit("approvals", {}));
    const heading = screen.getByRole("heading", { name: "断った" });
    assert.ok(document.activeElement === (inside ? heading : back));
  });
}

it("hides stale access details without announcing the same request when the copy returns", async () => {
  let stale = false;
  const house = await open(async path => {
    if (String(path) !== "/api/approvals") return stale ? new Response(null, { status: 404 }) : Response.json(access);
    return Response.json({ enabled: true, pending: [], history: [],
      access: { pending: stale ? [] : [access], history: [], unavailable: stale ? ["ivy"] : [] } });
  });
  fireEvent.click(button(/承認待ち 1 件/));
  await act(async () => { fireEvent.click(button(/ssh: node-a/)); });
  assert.ok(screen.getByText("repair"));
  stale = true;
  await act(async () => house.sources[0]!.emit("approvals", {}));
  assert.equal(screen.queryByText("repair"), null);
  fireEvent.click(button(/窓口を閉じる/));
  stale = false;
  await act(async () => { house.drop(); house.ready(); });
  assert.ok(button(/承認待ち 1 件/));
  assert.equal(screen.queryByRole("status", { name: "承認の新着" }), null);
});

it("removes the owner's entrance, marks and title when the new session has no residents to approve for", async () => {
  let enabled = true;
  const house = await open(async () => Response.json({ enabled, pending: enabled ? [request] : [], history: [], access: emptyAccess }));
  assert.ok(screen.getAllByText("承").length);
  assert.match(document.title, /承認待ち/);
  enabled = false;
  await act(async () => { house.drop(); house.ready(); });
  assert.equal(screen.queryByText("承"), null);
  assert.equal(screen.queryByRole("button", { name: /承認/ }), null);
  assert.equal(document.title, house.house.name);
});

it("clears the deadline warning when only later requests remain", async () => {
  const soon = { ...request, expires_at: new Date(Date.now() + 3_600_000).toISOString() };
  const later = { ...request, id: "b", expires_at: new Date(Date.now() + 3 * 86_400_000).toISOString() };
  const pending = [soon, later];
  const house = await open(async () => Response.json({ enabled: true, pending, history: [], access: emptyAccess }));
  assert.ok(button(/承認待ち 2 件、期限間近/));
  pending.shift();
  await act(async () => house.sources[0]!.emit("approvals", {}));
  assert.ok(button(/承認待ち 1 件、最短/));
});

it("announces arrivals without leaking the subject, and keeps the entrance after dismissal", async () => {
  const pending: HouseApprovalDetail[] = [];
  const house = await open(async () => Response.json({ enabled: true, pending, history: [], access: emptyAccess }));
  pending.push(request);
  await act(async () => house.sources[0]!.emit("approvals", {}));
  const banner = screen.getByRole("status", { name: "承認の新着" });
  assert.doesNotMatch(banner.textContent!, /Book club|Friday|lee@/);
  fireEvent.click(within(banner).getByText("あとで"));
  assert.ok(button(/承認待ち 1 件/));
});

it("keeps the same request open on new arrivals and shows its receipt after reconnecting", async () => {
  const pending = [request];
  const history: HouseApprovalDetail[] = [];
  const house = await open(async (path) => {
    if (String(path) === "/api/approvals") return Response.json({ enabled: true, pending, history, access: emptyAccess });
    return Response.json([...pending, ...history].find(({ id }) => String(path) === "/api/approvals/" + id));
  });
  fireEvent.click(button(/承認待ち 1 件/));
  await act(async () => { fireEvent.click(button(/Book club/)); });
  choose("断る");
  pending.unshift({ ...request, id: "b", title: "Another request" });
  await act(async () => house.sources[0]!.emit("approvals", {}));
  assert.ok(screen.getByText("Book club"));
  assert.equal((screen.getByRole("radio", { name: "断る" }) as HTMLInputElement).checked, true);
  pending.pop();
  history.push({ ...request, state: { status: "running", choice: "once", answered_at: request.requested_at } });
  await act(async () => { house.drop(); house.ready(); });
  assert.ok(screen.getByText("実行待ち"));
  assert.equal(screen.queryByRole("radio"), null);
});

it("describes the scope to readers choosing and confirming always", async () => {
  await detail(async () => Response.json(request));
  const option = screen.getByRole("radio", { name: "いつも許す", description: "Every guest" });
  fireEvent.click(option);
  assert.ok(screen.getByRole("checkbox", { description: "Every guest" }));
});

it("requires a fresh scope check each time always is selected", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  await detail(async () => Response.json(request));
  choose("いつも許す");
  act(() => t.mock.timers.tick(1000));
  assert.equal(button(/Every guest/).disabled, true);
  fireEvent.click(screen.getByRole("checkbox"));
  assert.equal(button(/Every guest/).disabled, false);
  choose("断る");
  choose("いつも許す");
  act(() => t.mock.timers.tick(1000));
  assert.equal(button(/Every guest/).disabled, true);
  assert.equal((screen.getByRole("checkbox") as HTMLInputElement).checked, false);
});

it("sends only one answer when confirmation is pressed twice before the next render", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const sent: unknown[] = [];
  await detail(async (path, init) => {
    if (String(path) !== "/api/approvals/a/answer") return Response.json(request);
    sent.push(JSON.parse(String(init?.body)));
    return new Promise(() => {});
  });
  choose("この 1 回だけ許す");
  const confirm = button(/この 1 回だけ許す/);
  fireEvent.click(confirm);
  assert.deepEqual(sent, []);
  act(() => t.mock.timers.tick(1000));
  act(() => {
    confirm.click();
    confirm.click();
  });
  assert.deepEqual(sent, [{ choice: "once" }]);
});

it("replaces the selection with the other device's receipt after a conflict", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  let closed = false;
  await detail(async (path) => {
    if (String(path).endsWith("/answer")) {
      closed = true;
      return Response.json({ error: HOUSE_ERRORS.approvalClosed }, { status: 409 });
    }
    return Response.json(closed ? { ...request, state: {
      status: "failed", choice: "once", answered_at: request.requested_at, finished_at: request.requested_at,
      reason: "Calendar was full", delivery: { status: "pending" },
    } } : request);
  });
  choose("断る");
  act(() => t.mock.timers.tick(1000));
  await act(async () => { fireEvent.click(button(/断る/)); });
  assert.ok(screen.getByText("Calendar was full"));
  assert.equal(screen.queryByRole("radio"), null);
});

it("does not offer a second answer until the house confirms pending after an uncertain submission", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  let uncertain = false;
  const house = await detail(async (path) => {
    if (String(path).endsWith("/answer")) uncertain = true;
    return uncertain ? new Response(null, { status: 503 }) : Response.json(request);
  });
  choose("断る");
  act(() => t.mock.timers.tick(1000));
  await act(async () => { fireEvent.click(button(/断る/)); });
  assert.equal(screen.queryByRole("radio"), null);
  uncertain = false;
  await act(async () => house.sources[0]!.emit("approvals", {}));
  assert.equal((screen.getByRole("radio", { name: "断る" }) as HTMLInputElement).checked, false);
});

it("stops confirmation at the deadline and asks the house for the expired receipt", async (t) => {
  const end = Date.parse(request.expires_at);
  t.mock.timers.enable({ apis: ["Date", "setTimeout"], now: end - 2000 });
  await detail(async () => Response.json(Date.now() < end ? request : { ...request, state: {
    status: "expired", finished_at: request.expires_at, delivery: { status: "pending" },
  } }));
  choose("この 1 回だけ許す");
  await act(async () => { t.mock.timers.tick(2000); });
  assert.ok(screen.getByText(/自動で断りました/));
  assert.equal(screen.queryByRole("radio"), null);
});
