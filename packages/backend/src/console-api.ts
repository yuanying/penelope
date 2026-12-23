import { randomUUID } from "node:crypto";

import { CONSOLE_TEXT_MAX, type AgentStatus, type ConsoleMessageResponse, type ConsolePayload, type ConsoleSettingsResponse } from "@penelope/contract";

import { consoleAccess } from "./access-api.ts";
import type { AccessRequests } from "./access.ts";
import type { ConsoleStream } from "./console-stream.ts";
import { type Handler, HttpError, jsonObject, readJson, requireJson, sendJson } from "./http.ts";
import type { ModelSettings } from "./model-settings.ts";
import type { Queue } from "./queue.ts";
import { requestOwnerWake } from "./sleep-api.ts";
import type { Sleep } from "./sleep.ts";
import { SourcesWriteError } from "./sources.ts";
import { iso } from "./time.ts";

export function consoleHandler(
  stream: ConsoleStream, queue: Queue, sleep: Sleep, settings: ModelSettings, status: () => AgentStatus, now: () => number, access?: AccessRequests,
): Handler {
  return async (request, response) => {
    const { pathname } = new URL(request.url ?? "/", "http://console");
    if (pathname.startsWith("/v1/console/access/")) return consoleAccess(access, pathname, request, response);
    switch (pathname) {
      case "/v1/console/stream":
        if (request.method !== "GET") throw new HttpError(405, "only GET");
        stream.connect(response);
        return;
      case "/v1/console/settings": {
        if (request.method !== "GET" && request.method !== "PUT") throw new HttpError(405, "only GET or PUT");
        const { models, default: fallback, selection } = request.method === "GET"
          ? settings.read()
          : settings.save(await readJson(request, 16 * 1024));
        sendJson(response, 200, { models, default: fallback, selection } satisfies ConsoleSettingsResponse, { "cache-control": "no-store" });
        return;
      }
      case "/v1/console/wake":
        if (request.method !== "POST") throw new HttpError(405, "only POST");
        await requestOwnerWake(request, 1024, wakeMs => sleep.wakeByOwner(wakeMs));
        sendJson(response, 200, status());
        return;
      case "/v1/console/messages": {
        if (request.method !== "POST") throw new HttpError(405, "only POST");
        requireJson(request, "messages need application/json");
        const body = jsonObject(await readJson(request, 1024 * 1024), "invalid-request");
        const text = typeof body.text === "string" ? body.text.trim() : "";
        if (!text || text.includes("\0") || [...text].length > CONSOLE_TEXT_MAX) throw new HttpError(400, "invalid-request");
        const current = status();
        if (current.paused) throw new HttpError(409, "paused");
        const at = iso(now());
        const summary = [...text.split(/[\r\n\u0085\u2028\u2029]/, 1)[0]!].slice(0, 200).join("");
        let seq: number;
        try {
          ({ seq } = queue.accept({
            source: "console", id: randomUUID(), occurred_at: at, summary, delivery: "now", payload: { text } satisfies ConsolePayload,
          }, { builtin: true }));
        } catch (error) {
          if (error instanceof SourcesWriteError) throw new HttpError(503, "sources-unavailable");
          throw error;
        }
        stream.message({ seq, at, text, turn_id: null });
        sendJson(response, 202, { seq, held: current.sleep.state !== "awake" } satisfies ConsoleMessageResponse);
        return;
      }
      default:
        throw new HttpError(404, "no such path");
    }
  };
}
