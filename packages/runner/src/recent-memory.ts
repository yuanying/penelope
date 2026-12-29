import { dayIn } from "@penelope/contract";

export function recentMemoryFiles(at: number, timeZone = process.env.TZ || "UTC") {
  const today = new Date(dayIn(timeZone)(at));
  const sinceMonday = (today.getUTCDay() + 6) % 7;
  function daysAgo(count: number): string {
    const date = new Date(today);
    date.setUTCDate(date.getUTCDate() - count);
    return date.toISOString().slice(0, 10);
  }

  return {
    routines: { path: "recent/routines.md" },
    days: Array.from({ length: 7 }, (_, i) => {
      const day = daysAgo(i);
      return { day, path: `recent/days/${day}.md` };
    }),
    weeks: Array.from({ length: 4 }, (_, i) => {
      const monday = sinceMonday + 7 * (i + 1);
      const start = daysAgo(monday);
      return { start, end: daysAgo(monday - 6), path: `recent/weeks/${start}.md` };
    }),
    history: { path: "recent/history.md" },
  } as const;
}
