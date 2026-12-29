import { dayIn } from "@penelope/contract";

function shift(day: string, days: number): string {
  const date = new Date(day);
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
}

export const recentDay = (day: string) => ({ day, path: `recent/days/${day}.md` });

export function recentWeek(day: string) {
  const start = shift(day, -((new Date(day).getUTCDay() + 6) % 7));
  return { start, end: shift(start, 6), path: `recent/weeks/${start}.md` };
}

export function recentMemoryFiles(at: number, timeZone = process.env.TZ || "UTC") {
  const today = dayIn(timeZone)(at);
  return {
    routines: { path: "recent/routines.md" },
    days: Array.from({ length: 7 }, (_, i) => recentDay(shift(today, -i))),
    weeks: Array.from({ length: 4 }, (_, i) => recentWeek(shift(today, -7 * (i + 1)))),
    history: { path: "recent/history.md" },
  } as const;
}
