export function isTimeZone(value: string): boolean {
  try {
    new Intl.DateTimeFormat("en", { timeZone: value });
    return true;
  } catch {
    return false;
  }
}

function offsetMs(instant: Date, timeZone: string): number {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone, hourCycle: "h23", year: "numeric", month: "numeric", day: "numeric", hour: "numeric", minute: "numeric", second: "numeric",
  }).formatToParts(instant);
  const get = (type: string) => Number(parts.find((part) => part.type === type)?.value);
  return Date.UTC(get("year"), get("month") - 1, get("day"), get("hour"), get("minute"), get("second")) - Math.floor(instant.getTime() / 1000) * 1000;
}

/** The calendar day at `instant` in `timeZone`, as YYYY-MM-DD. */
export const localDay = (instant: Date, timeZone: string) => new Date(instant.getTime() + offsetMs(instant, timeZone)).toISOString().slice(0, 10);

const PATTERN = /^(\d{4}-\d{2}-\d{2})(?:[T ](\d{2}:\d{2}(?::\d{2}(?:\.\d{1,3})?)?))?\s*(Z|[+-]\d{2}:?\d{2})?$/;

/** Parses an ISO date or date-time. Without an offset it is read in `timeZone`. */
export function parseTimestamp(value: string, timeZone: string): Date | null {
  const match = PATTERN.exec(value.trim());
  if (!match) return null;
  const [, date, time = "00:00", offset] = match;
  const asUtc = new Date(`${date}T${time}Z`);
  if (Number.isNaN(asUtc.getTime()) || asUtc.toISOString().slice(0, 10) !== date) return null;
  if (offset) {
    const withOffset = new Date(`${date}T${time}${offset === "Z" ? "Z" : offset.replace(/^(.\d{2}):?(\d{2})$/, "$1:$2")}`);
    return Number.isNaN(withOffset.getTime()) ? null : withOffset;
  }
  // Two passes settle the offset across a daylight-saving change.
  const guess = new Date(asUtc.getTime() - offsetMs(asUtc, timeZone));
  return new Date(asUtc.getTime() - offsetMs(guess, timeZone));
}
