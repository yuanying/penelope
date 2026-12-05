// The house's API for people (docs/house.md, 人の画面の API). To enter, to
// leave and to speak carry the connection of the stream open in this tab.
import type { Framing, HouseAppDevicesResponse, HouseConversationViewRequest, HouseDirectHistoryWithOutfit, HouseLocationReadsResponse, HouseOutingHistoryWithOutfit, HouseOwnerStock, HousePersonSleepRequest, HousePersonStatusNoteRequest, HousePersonView, HouseReadRequest, HouseRoomHistoryWithOutfit, HouseSpeech, HouseSpeechResult, HouseStockOrderDraft, HouseWakeAccepted, HouseWakeRequest } from "@penelope/contract";

import type { Conversation } from "./log.ts";

export type Fetch = typeof fetch;
export const OUTFIT_STREAM = "/api/stream?events=outfit";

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
  rejectsOutfitStream: () => Promise<boolean>;
  /** A page of a room's record, newest first. `before` is the cursor the page read before it gave. */
  history: (conversation: Conversation, before?: string) => Promise<HouseRoomHistoryWithOutfit | HouseDirectHistoryWithOutfit | HouseOutingHistoryWithOutfit>;
  read: (conversation: Conversation, body: HouseReadRequest) => Promise<void>;
  view: (body: HouseConversationViewRequest, connection: string) => Promise<void>;
  enter: (room: string, connection: string) => Promise<HousePersonView>;
  leave: (connection: string) => Promise<void>;
  say: (conversation: Conversation, speech: HouseSpeech, connection: string) => Promise<HouseSpeechResult>;
  react: (conversation: Conversation, id: string, emoji: string, added: boolean) => Promise<void>;
  locationReads: () => Promise<HouseLocationReadsResponse>;
  setCompanion: (id: string, together: boolean) => Promise<void>;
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
  const pathOf = ({ kind, id }: Conversation) => kind === "room" ? room(id) : kind === "outing" ? "/api/outing" : `/api/dms/${encodeURIComponent(id)}`;
  return {
    house: async () => (await (await call("/api/house")).json()) as HousePersonView,
    rejectsOutfitStream: async () => {
      // EventSource does not expose the HTTP status of a refused stream.
      try {
        const response = await fetch(OUTFIT_STREAM, {
          headers: { accept: "text/event-stream" },
          credentials: "same-origin",
          signal: AbortSignal.timeout(5_000),
        });
        await response.body?.cancel();
        return response.status === 400;
      } catch {
        return false;
      }
    },
    history: async (conversation, before) => {
      const path = `${pathOf(conversation)}/history`;
      const query = new URLSearchParams({ events: "outfit" });
      if (before !== undefined) query.set("before", before);
      let response: Response;
      try {
        response = await call(`${path}?${query}`);
      } catch (error) {
        if (!(error instanceof Refused) || error.status !== 400) throw error;
        query.delete("events");
        response = await call(query.size ? `${path}?${query}` : path);
      }
      return (await response.json()) as HouseRoomHistoryWithOutfit | HouseDirectHistoryWithOutfit | HouseOutingHistoryWithOutfit;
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
    setCompanion: async (id, together) => {
      await call(`/api/outing/companions/${encodeURIComponent(id)}`, { method: together ? "PUT" : "DELETE" });
    },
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
