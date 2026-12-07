// Time zones and calendar dates, with no database and no network. Every instant the app keeps
// is UTC; a zone is always an IANA name (PRD rule "Time is explicit"). Dates are "YYYY-MM-DD"
// text and times of day are minutes after midnight, so nothing here depends on where it runs.
import { DAY, MINUTE } from "./settings.ts";

const formatters = new Map<string, Intl.DateTimeFormat>();
function formatter(zone: string): Intl.DateTimeFormat {
  let made = formatters.get(zone);
  if (!made) {
    made = new Intl.DateTimeFormat("en-US", {
      timeZone: zone,
      hourCycle: "h23",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
    });
    formatters.set(zone, made);
  }
  return made;
}

/** Whether this is a zone the runtime knows by its IANA name. */
export function isZone(name: unknown): name is string {
  if (typeof name !== "string" || name.length < 3 || name.length > 64 || !/^[A-Za-z_+\-/0-9]+$/.test(name))
    return false;
  if (name !== "UTC" && !name.includes("/")) return false;
  try {
    formatter(name);
    return true;
  } catch {
    return false;
  }
}

// A zone's offset changes a few times a year, on the hour, so one answer serves a whole hour.
const offsets = new Map<string, number>();
/** How many minutes a zone is ahead of UTC at an instant. */
export function offsetMinutes(utc: number, zone: string): number {
  if (zone === "UTC") return 0;
  const key = `${zone}|${Math.floor(utc / 3_600_000)}`;
  const kept = offsets.get(key);
  if (kept !== undefined) return kept;
  const parts: Record<string, number> = {};
  for (const part of formatter(zone).formatToParts(new Date(utc)))
    if (part.type !== "literal") parts[part.type] = Number(part.value);
  const local = Date.UTC(parts.year, parts.month - 1, parts.day, parts.hour, parts.minute, parts.second);
  const offset = Math.round((local - Math.floor(utc / 1000) * 1000) / MINUTE);
  if (offsets.size > 5000) offsets.clear();
  offsets.set(key, offset);
  return offset;
}

const two = (value: number) => String(value).padStart(2, "0");
/** A date as text from its parts. Days and months past their ends roll over. */
export const dateText = (year: number, month: number, day: number): string =>
  new Date(Date.UTC(year, month - 1, day)).toISOString().slice(0, 10);

/** Whether this is a real calendar date written as 2026-12-31. */
export function isDate(value: unknown): value is string {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const read = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(read.getTime()) && read.toISOString().slice(0, 10) === value;
}

export const addDays = (date: string, days: number): string =>
  new Date(Date.parse(`${date}T00:00:00Z`) + days * DAY).toISOString().slice(0, 10);
export const daysBetween = (from: string, to: string): number =>
  Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / DAY);

export const WEEKDAYS = ["mon", "tue", "wed", "thu", "fri", "sat", "sun"] as const;
export type Weekday = (typeof WEEKDAYS)[number];
/** The day of the week of a date: 0 for Monday to 6 for Sunday. */
export const weekdayOf = (date: string): number => (new Date(`${date}T00:00:00Z`).getUTCDay() + 6) % 7;
/** The Monday of the week a date is in. */
export const mondayOf = (date: string): string => addDays(date, -weekdayOf(date));

/** An instant as the date and the minutes after midnight it is in a zone. */
export function localOf(utc: number, zone: string): { date: string; minutes: number } {
  const local = new Date(utc + offsetMinutes(utc, zone) * MINUTE);
  return {
    date: local.toISOString().slice(0, 10),
    minutes: local.getUTCHours() * 60 + local.getUTCMinutes(),
  };
}

/**
 * The instant a date and a time of day in a zone are. `minutes` may be 1440, the end of the day.
 * A time that a clock change skips lands just after the change; one that happens twice is the
 * first of the two.
 */
export function utcOf(date: string, minutes: number, zone: string): number {
  const wall = Date.parse(`${date}T00:00:00Z`) + minutes * MINUTE;
  const first = wall - offsetMinutes(wall, zone) * MINUTE;
  const second = wall - offsetMinutes(first, zone) * MINUTE;
  if (second === first) return first;
  // Around a clock change the two guesses differ: keep the one that reads back as asked.
  const read = localOf(second, zone);
  return read.date === date && read.minutes === minutes % 1440 ? second : Math.max(first, second);
}

export const iso = (utc: number): string => new Date(utc).toISOString().replace(".000Z", "Z");

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const MONTHS_LONG = [
  "January", "February", "March", "April", "May", "June",
  "July", "August", "September", "October", "November", "December",
];
const DAYS = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];
const DAYS_LONG = ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"];

const names = new Map<string, Intl.DateTimeFormat | null>();
/** A zone's short name at an instant, such as "CT". Falls back to its offset. */
export function zoneName(utc: number, zone: string): string {
  if (zone === "UTC") return "UTC";
  let made = names.get(zone);
  if (made === undefined) {
    try {
      made = new Intl.DateTimeFormat("en-US", { timeZone: zone, timeZoneName: "shortGeneric" });
    } catch {
      made = null;
    }
    names.set(zone, made);
  }
  const said = made?.formatToParts(new Date(utc)).find((part) => part.type === "timeZoneName")?.value;
  // A zone with no everyday name in English is said as "GMT+5:30"; its offset reads better.
  return said && !/^GMT/.test(said) && !/ Time$/.test(said) ? said : offsetText(utc, zone);
}

/** A zone's offset at an instant, written as "UTC-06:00". */
export function offsetText(utc: number, zone: string): string {
  const offset = offsetMinutes(utc, zone);
  const size = Math.abs(offset);
  return `UTC${offset < 0 ? "-" : "+"}${two(Math.floor(size / 60))}:${two(size % 60)}`;
}

/** Minutes after midnight as a clock time: 870 is "2:30 PM". */
export function clock(minutes: number): string {
  const hour = Math.floor(minutes / 60) % 24;
  return `${hour % 12 === 0 ? 12 : hour % 12}:${two(minutes % 60)} ${hour < 12 ? "AM" : "PM"}`;
}

/** An instant in a zone, short: "Tue Dec 8, 2:30 PM CT". */
export function shortLabel(utc: number, zone: string): string {
  const { date, minutes } = localOf(utc, zone);
  const [, month, day] = date.split("-").map(Number);
  return `${DAYS[weekdayOf(date)]} ${MONTHS[month - 1]} ${day}, ${clock(minutes)} ${zoneName(utc, zone)}`;
}

/** An instant in a zone as an email says it: "Tuesday, December 8, 2:00 PM CT (UTC-06:00)". */
export function longLabel(utc: number, zone: string): string {
  const { date, minutes } = localOf(utc, zone);
  const [, month, day] = date.split("-").map(Number);
  return `${DAYS_LONG[weekdayOf(date)]}, ${MONTHS_LONG[month - 1]} ${day}, ${clock(minutes)} ${zoneName(utc, zone)} (${offsetText(utc, zone)})`;
}

/** The part of the day a time falls in, for a reason in plain words. */
export const partOfDay = (minutes: number): string =>
  minutes < 12 * 60 ? "morning" : minutes < 17 * 60 ? "afternoon" : "evening";
export const dayName = (date: string): string => DAYS[weekdayOf(date)];

// What candidates write for a zone, and the one zone each can mean (PRD "Normalizing rules").
const KNOWN: Record<string, string> = {
  et: "America/New_York",
  est: "America/New_York",
  edt: "America/New_York",
  eastern: "America/New_York",
  ct: "America/Chicago",
  cdt: "America/Chicago",
  central: "America/Chicago",
  mt: "America/Denver",
  mst: "America/Denver",
  mdt: "America/Denver",
  mountain: "America/Denver",
  pt: "America/Los_Angeles",
  pst: "America/Los_Angeles",
  pdt: "America/Los_Angeles",
  pacific: "America/Los_Angeles",
  utc: "UTC",
  gmt: "UTC",
};
// Abbreviations that name more than one zone. They are never guessed.
const AMBIGUOUS: Record<string, readonly string[]> = {
  cst: ["America/Chicago", "Asia/Shanghai", "America/Havana"],
  ist: ["Asia/Kolkata", "Europe/Dublin", "Asia/Jerusalem"],
  bst: ["Europe/London", "Asia/Dhaka"],
  ast: ["America/Halifax", "Asia/Riyadh"],
};

export type ZoneRead =
  | { zone: string; ambiguous?: undefined }
  | { zone: null; ambiguous: true }
  | { zone: null; ambiguous: false };

/**
 * The zone an abbreviation means, as the candidate wrote it. "ET" is America/New_York. "CST"
 * and "IST" name several zones, so they are not resolved unless `settledBy` (a zone worked out
 * from a city the candidate stated) is one of the zones the abbreviation can mean.
 */
export function zoneFromWritten(written: string, settledBy?: string | null): ZoneRead {
  const word = written.trim().toLowerCase().replace(/\s+time$/, "").replace(/\./g, "");
  if (Object.hasOwn(KNOWN, word)) return { zone: KNOWN[word] };
  if (Object.hasOwn(AMBIGUOUS, word))
    return settledBy && AMBIGUOUS[word].includes(settledBy) ? { zone: settledBy } : { zone: null, ambiguous: true };
  return isZone(written.trim()) ? { zone: written.trim() } : { zone: null, ambiguous: false };
}
