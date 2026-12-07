/** `YYYY-MM-DD` of the instant in the time zone. */
export function dayIn(ms: number, timeZone: string): string {
  // en-CA writes dates as YYYY-MM-DD.
  return new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" }).format(ms);
}

export const iso = (ms: number): string => new Date(ms).toISOString();

/**
 * How often a clock ticks that watches for a time `everyMs` apart: every
 * 15 s, or every second when that is under a minute, as only the tests set.
 */
export function tickMs(everyMs: number): number {
  return everyMs < 60_000 ? 1_000 : 15_000;
}
