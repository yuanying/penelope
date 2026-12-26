// The house's API for people (docs/house/people.md, 人の画面の API). To enter, to
// leave and to speak carry the connection of the stream open in this tab.
import type { HouseAccessDetail, HouseApprovalAnswer, HouseApprovalChoice, HouseApprovalDetail, HouseApprovals } from "@penelope/contract";
import type { Framing, HouseAppDevicesResponse, HouseConversationRef, HouseConversationViewRequest, HouseDirectHistory, HouseLocationReadsResponse, HouseOutingHistory, HouseOwnerStock, HousePauseAccepted, HousePersonSleepRequest, HousePersonStatusNoteRequest, HousePersonView, HousePersonWidget, HouseWidgetPress, HouseReadRequest, HouseHistory, HouseSpeech, HouseSpeechResult, HouseStockOrderDraft, HouseSleepAccepted, HouseSleepRequest, HouseWakeAccepted, HouseWakeRequest } from "@penelope/contract";

import type { ResidenceAction } from "./dm.ts";

export type Fetch = typeof fetch;

export class Unauthorized extends Error {}

/** `code` is the `error` of the house's answer. */
export class Refused extends Error {
  readonly status: number;
  readonly code: string;

  constructor(status: number, code: string) {
    super(`${status} ${code}`);
    this.status = status;
    this.code = code;
  }
}

export type StockChange =
  | { kind: "order"; draft: HouseStockOrderDraft }
  | { kind: "cancel"; orderId: string }
  | { kind: "discard"; pictureId: string; framing: Framing }
  | { kind: "retry" };

export type PersonStatusChange =
  | { kind: "sleep"; body: HousePersonSleepRequest }
  | { kind: "note"; body: HousePersonStatusNoteRequest };

export type Api = {
  house: () => Promise<HousePersonView>;
  resetDescription: (room: string) => Promise<void>;
  widgets: (room: string, signal: AbortSignal) => Promise<HousePersonWidget[]>;
  pressWidget: (room: string, widget: HousePersonWidget, press: HouseWidgetPress, connection: string) => Promise<void>;
  seen: (room: string, widget: HousePersonWidget, connection: string) => Promise<void>;
  orderWidgets: (room: string, ids: string[], connection: string) => Promise<void>;
  removeWidget: (room: string, widget: HousePersonWidget) => Promise<void>;
  approvals: () => Promise<HouseApprovals>;
  approval: (id: string) => Promise<HouseApprovalDetail | HouseAccessDetail>;
  answerApproval: (id: string, choice: HouseApprovalChoice) => Promise<HouseApprovalAnswer>;
  /** A page of a room's record, newest first. `before` is the cursor the page read before it gave. */
  history: (conversation: HouseConversationRef, before?: string) => Promise<HouseHistory | HouseDirectHistory | HouseOutingHistory>;
  read: (conversation: HouseConversationRef, body: HouseReadRequest) => Promise<void>;
  view: (body: HouseConversationViewRequest, connection: string) => Promise<void>;
  enter: (room: string, connection: string) => Promise<HousePersonView>;
  leave: (connection: string) => Promise<void>;
  say: (conversation: HouseConversationRef, speech: HouseSpeech, connection: string) => Promise<HouseSpeechResult>;
  react: (conversation: HouseConversationRef, id: string, emoji: string, added: boolean) => Promise<void>;
  locationReads: () => Promise<HouseLocationReadsResponse>;
  changeResidence: (id: string, action: ResidenceAction) => Promise<HousePauseAccepted | undefined>;
  setCompanion: (id: string, together: boolean) => Promise<void>;
  move: (id: string, room: string) => Promise<void>;
  sleep: (id: string, body: HouseSleepRequest) => Promise<HouseSleepAccepted>;
  wake: (id: string, body: HouseWakeRequest) => Promise<HouseWakeAccepted>;
  changePersonStatus: (change: PersonStatusChange) => Promise<void>;
  stock: (id: string, signal: AbortSignal) => Promise<HouseOwnerStock>;
  changeStock: (id: string, change: StockChange) => Promise<void>;
  devices: () => Promise<HouseAppDevicesResponse>;
  revokeDevice: (id: string) => Promise<void>;
  logout: () => Promise<void>;
};

export function createApi(fetch: Fetch): Api {
  const call = async (path: string, init: { method?: string; connection?: string; body?: unknown; signal?: AbortSignal } = {}): Promise<Response> => {
    const headers: Record<string, string> = {};
    if (init.connection !== undefined) headers["x-house-connection"] = init.connection;
    if (init.body !== undefined) headers["content-type"] = "application/json";
    const response = await fetch(path, {
      method: init.method ?? "GET",
      credentials: "same-origin",
      headers,
      ...(init.signal === undefined ? {} : { signal: init.signal }),
      ...(init.body === undefined ? {} : { body: JSON.stringify(init.body) }),
    });
    if (response.status === 401) throw new Unauthorized();
    if (!response.ok) {
      const body = (await response.json().catch(() => ({}))) as { error?: unknown };
      throw new Refused(response.status, typeof body.error === "string" ? body.error : "");
    }
    return response;
  };
  const room = (id: string) => `/api/rooms/${encodeURIComponent(id)}`;
  const stock = (id: string) => `/api/agents/${encodeURIComponent(id)}/stock`;
  const pathOf = (conversation: HouseConversationRef) => conversation.kind === "room" ? room(conversation.room_id)
    : conversation.kind === "dm" ? `/api/dms/${encodeURIComponent(conversation.agent_id)}` : "/api/outing";
  return {
    house: async () => (await (await call("/api/house")).json()) as HousePersonView,
    resetDescription: async id => {
      await call(`${room(id)}/description`, { method: "DELETE" });
    },
    widgets: async (id, signal) => {
      const response = await call(`${room(id)}/widgets`, { signal });
      return (await response.json() as { widgets: HousePersonWidget[] }).widgets;
    },
    pressWidget: async (roomId, { name, id, rev }, press, connection) => {
      await call(`${room(roomId)}/widgets/${encodeURIComponent(name)}/actions`, {
        method: "POST", body: { id, rev, ...press }, connection,
      });
    },
    seen: async (roomId, { name, id, rev }, connection) => {
      await call(`${room(roomId)}/widgets/${encodeURIComponent(name)}/seen`, { method: "POST", body: { id, rev }, connection });
    },
    orderWidgets: async (id, ids, connection) => {
      await call(`${room(id)}/widget-order`, { method: "PUT", body: { ids }, connection });
    },
    removeWidget: async (roomId, { name, id }) => {
      await call(`${room(roomId)}/widgets/${encodeURIComponent(name)}?${new URLSearchParams({ id })}`, { method: "DELETE" });
    },
    approvals: async () => await (await call("/api/approvals")).json() as HouseApprovals,
    approval: async (id) => await (await call(`/api/approvals/${encodeURIComponent(id)}`)).json() as HouseApprovalDetail | HouseAccessDetail,
    answerApproval: async (id, choice) => {
      const request = new AbortController();
      const timeout = setTimeout(() => request.abort(), 30_000);
      try {
        const response = await call(`/api/approvals/${encodeURIComponent(id)}/answer`, { method: "POST", body: { choice }, signal: request.signal });
        return await response.json() as HouseApprovalAnswer;
      } finally {
        clearTimeout(timeout);
      }
    },
    history: async (conversation, before) => {
      const query = before === undefined ? "" : `?${new URLSearchParams({ before })}`;
      const response = await call(`${pathOf(conversation)}/history${query}`);
      return (await response.json()) as HouseHistory | HouseDirectHistory | HouseOutingHistory;
    },
    read: async (conversation, body) => {
      await call(`${pathOf(conversation)}/read`, { method: "POST", body });
    },
    view: async (body, connection) => {
      await call("/api/stream/view", { method: "PUT", connection, body });
    },
    enter: async (id, connection) => (await (await call(`${room(id)}/enter`, { method: "POST", connection })).json()) as HousePersonView,
    leave: async (connection) => {
      await call("/api/room", { method: "DELETE", connection });
    },
    say: async (conversation, speech, connection) => {
      const { to, ...message } = speech;
      const body = conversation.kind === "dm" ? message : speech;
      return (await (await call(`${pathOf(conversation)}/say`, { method: "POST", connection, body })).json()) as HouseSpeechResult;
    },
    react: async (conversation, id, emoji, added) => {
      const request = new AbortController();
      const timeout = setTimeout(() => request.abort(), 15_000);
      try {
        await call(`${pathOf(conversation)}/messages/${encodeURIComponent(id)}/reactions/${encodeURIComponent(emoji)}`, {
          method: added ? "PUT" : "DELETE",
          signal: request.signal,
        });
      } finally {
        clearTimeout(timeout);
      }
    },
    locationReads: async () => (await (await call("/api/location/reads")).json()) as HouseLocationReadsResponse,
    changeResidence: async (id, action) => {
      const resource = action === "leave" || action === "join" ? "residence" : "pause";
      const method = action === "join" || action === "stop" ? "PUT" : "DELETE";
      const request = new AbortController();
      const timeout = setTimeout(() => request.abort(), 15_000);
      try {
        const response = await call(`/api/agents/${encodeURIComponent(id)}/${resource}`, { method, signal: request.signal });
        if (resource === "pause") return await response.json() as HousePauseAccepted;
      } finally {
        clearTimeout(timeout);
      }
    },
    setCompanion: async (id, together) => {
      await call(`/api/outing/companions/${encodeURIComponent(id)}`, { method: together ? "PUT" : "DELETE" });
    },
    move: async (id, destination) => {
      const request = new AbortController();
      const timeout = setTimeout(() => request.abort(), 15_000);
      try {
        await call(`/api/agents/${encodeURIComponent(id)}/rooms/${encodeURIComponent(destination)}/enter`, { method: "POST", signal: request.signal });
      } finally {
        clearTimeout(timeout);
      }
    },
    sleep: async (id, body) => (await (await call(`/api/agents/${encodeURIComponent(id)}/sleep`, { method: "POST", body })).json()) as HouseSleepAccepted,
    wake: async (id, body) => (await (await call(`/api/agents/${encodeURIComponent(id)}/wake`, { method: "POST", body })).json()) as HouseWakeAccepted,
    changePersonStatus: async ({ kind, body }) => {
      const request = new AbortController();
      const timeout = setTimeout(() => request.abort(), 15_000);
      try {
        await call(`/api/me/status/${kind}`, { method: "PUT", body, signal: request.signal });
      } finally {
        clearTimeout(timeout);
      }
    },
    stock: async (id, signal) => (await (await call(stock(id), { signal })).json()) as HouseOwnerStock,
    changeStock: async (id, change) => {
      const request = new AbortController();
      const { signal } = request;
      const timeout = setTimeout(() => request.abort(), 15_000);
      try {
        switch (change.kind) {
          case "order":
            await call(`${stock(id)}/orders`, { method: "POST", body: change.draft, signal });
            break;
          case "cancel":
            await call(`${stock(id)}/orders/${encodeURIComponent(change.orderId)}`, { method: "DELETE", signal });
            break;
          case "discard":
            await call(`/api/camera/pictures/${encodeURIComponent(change.pictureId)}?framing=${change.framing}`, { method: "DELETE", signal });
            break;
          case "retry":
            await call(`/api/camera/agents/${encodeURIComponent(id)}/retry`, { method: "POST", signal });
            break;
        }
      } finally {
        clearTimeout(timeout);
      }
    },
    devices: async () => (await (await call("/api/app/devices")).json()) as HouseAppDevicesResponse,
    revokeDevice: async (id) => {
      await call(`/api/app/devices/${encodeURIComponent(id)}`, { method: "DELETE" });
    },
    logout: async () => {
      await call("/auth/logout", { method: "POST" });
    },
  };
}
