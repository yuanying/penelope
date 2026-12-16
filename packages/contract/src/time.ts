/** Format an instant's `YYYY-MM-DD` in the given zone or the process's own zone. */
export function dayIn(timeZone?: string): (ms: number) => string {
  return new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" }).format;
}

const RFC3339 = /^\d{4}-\d{2}-\d{2}[Tt ]\d{2}:\d{2}:\d{2}(\.\d+)?([Zz]|[+-]\d{2}:\d{2})$/;

/** The time syntax accepted by the backend, including the space separator. */
export function isTime(value: unknown): value is string {
  return typeof value === "string" && RFC3339.test(value) && !Number.isNaN(Date.parse(value));
}

export function isRfc3339Instant(value: unknown): value is string {
  if (!isTime(value) || value[10] === " ") return false;
  // Date.parse also accepts out-of-range days and 24:00:00 by rolling them forward.
  const wall = value.slice(0, 19).toUpperCase();
  return new Date(`${wall}Z`).toISOString().slice(0, 19) === wall;
}

function formatTimeIn(timeZone: string | undefined, isInstant: (value: string) => boolean): (value: string) => string {
  const format = new Intl.DateTimeFormat("en-US", { timeZone, timeZoneName: "longOffset" });
  return (value) => {
    if (!isInstant(value)) return value;
    const ms = Date.parse(value);
    const zone = format.formatToParts(ms).find((part) => part.type === "timeZoneName")?.value;
    // Some historical offsets have seconds and cannot be written in RFC 3339.
    const offset = zone === "GMT" ? "+00:00" : zone?.match(/^GMT([+-]\d{2}:\d{2})$/)?.[1];
    if (!offset) return value;
    const minutes = Number(offset.slice(1, 3)) * 60 + Number(offset.slice(4, 6));
    const local = new Date(ms + (offset[0] === "-" ? -minutes : minutes) * 60_000).toISOString();
    if (local.length !== 24) return value; // RFC 3339 requires a four-digit year.
    // Keep the input's fractional seconds, even beyond Date's millisecond precision.
    const fraction = value.match(/\.\d+/)?.[0] ?? "";
    return local.slice(0, 19) + fraction + offset;
  };
}

/** Format a stored backend time for delivery, using its existing accepted syntax. */
export function deliveryTimeIn(timeZone: string): (value: string) => string {
  return formatTimeIn(timeZone, isTime);
}

/** Render an RFC 3339 instant in the given zone or the process's own zone. */
export function timeIn(timeZone?: string): (value: string) => string {
  return formatTimeIn(timeZone, isRfc3339Instant);
}

/** Copy a JSON value with its RFC 3339 instants rendered, or return the original if the walk fails. */
export function jsonTimesIn(timeZone?: string): <T>(value: T) => T {
  const localTime = timeIn(timeZone);
  function visit(value: unknown): unknown {
    if (typeof value === "string") return localTime(value);
    if (Array.isArray(value)) return value.map(visit);
    if (value !== null && typeof value === "object") {
      return Object.fromEntries(Object.entries(value).map(([key, entry]) => [key, visit(entry)]));
    }
    return value;
  }
  return <T>(value: T): T => {
    try {
      return visit(value) as T;
    } catch {
      return value;
    }
  };
}
