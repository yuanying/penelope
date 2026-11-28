import type http from "node:http";

import { HttpError } from "./http.ts";
import type { ActivityRecord } from "./record.ts";

export function streamRecord(
  record: ActivityRecord, request: http.IncomingMessage, response: http.ServerResponse, url: URL, authorized: () => boolean,
): void {
  const after = request.headers["last-event-id"] ?? url.searchParams.get("after") ?? "";
  let cursor = Number(after);
  if (typeof after !== "string" || !/^\d+$/.test(after) || !Number.isSafeInteger(cursor)) throw new HttpError(400, "after must be a whole number");

  response.writeHead(200, {
    "content-type": "text/event-stream; charset=utf-8",
    "cache-control": "no-store, no-transform",
    "x-accel-buffering": "no",
  });
  response.flushHeaders();

  const pump = (heartbeat = false) => {
    if (response.destroyed || response.writableEnded) return;
    try {
      if (!authorized()) return response.end();
      if (response.writableNeedDrain) return;
      for (;;) {
        const activities = record.activitiesAfter(cursor);
        if (activities.length === 0) break;
        for (const block of activities) {
          cursor = block.id;
          if (!response.write(`id: ${cursor}\ndata: ${JSON.stringify(block)}\n\n`)) return;
        }
      }
      if (heartbeat) response.write(":\n\n");
    } catch {
      response.destroy();
    }
  };
  const stop = record.onActivities(pump);
  const resume = () => pump();
  const timer = setInterval(() => pump(true), 15_000);
  response.on("drain", resume);
  response.once("close", () => {
    stop();
    clearInterval(timer);
    response.off("drain", resume);
  });
  pump();
}
