import { isTime } from "@penelope/contract";

import { type Handler, HttpError, isJsonObject, readJson, requireJson } from "./http.ts";
import { SleepRefusal } from "./sleep.ts";

export function wakeTime(value: unknown): number {
  if (!isTime(value)) throw new HttpError(400, "wake_at must be an RFC 3339 time");
  return Date.parse(value);
}

export function sleepAction<T>(action: () => T): T {
  try {
    return action();
  } catch (error) {
    if (error instanceof SleepRefusal) throw new HttpError(error.status, error.message);
    throw error;
  }
}

export async function requestOwnerWake(request: Parameters<Handler>[0], limit: number, wake: (ms: number) => void): Promise<void> {
  requireJson(request, "wake requests need application/json");
  const body = await readJson(request, limit);
  const wakeMs = wakeTime(isJsonObject(body) ? body.wake_at : undefined);
  sleepAction(() => wake(wakeMs));
}
