export function localDateTime(date: Date): string {
  return new Date(date.getTime() - date.getTimezoneOffset() * 60_000).toISOString().slice(0, 23);
}

export function parseWakeTime(value: string): string | undefined {
  const parts = /^(\d{4}-\d\d-\d\dT\d\d:\d\d)(?::(\d\d)(?:\.(\d{1,3}))?)?$/.exec(value);
  if (!parts) return undefined;
  const [, minute, second = "00", fraction = ""] = parts;
  const local = `${minute}:${second}.${fraction.padEnd(3, "0")}`;
  const date = new Date(local);
  return date.getTime() > Date.now() && localDateTime(date) === local ? date.toISOString() : undefined;
}
