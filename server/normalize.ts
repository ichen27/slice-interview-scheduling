// Turns what the assistant extracted from a reply into time windows in UTC (PRD C3, "Normalizing
// rules"). The assistant copies the candidate's words into a small form and leaves relative
// words as written; everything here is fixed rules with no database, no network and no
// randomness, so the same reply sent at the same time always gives the same windows.
import { type Settings, minutesOf } from "./settings.ts";
import {
  WEEKDAYS,
  addDays,
  dateText,
  isDate,
  iso,
  localOf,
  mondayOf,
  utcOf,
  weekdayOf,
} from "./time.ts";

export type Scope = "this_week" | "next_week" | "upcoming" | "every";
/** Which days a statement is about, in the candidate's own terms. */
export interface DaysSaid {
  /**
   * "dates": the days listed. "weekdays": named days of the week. "range": from one day to
   * another. "until": from the message date to the day before `to` ("away until the 14th").
   * "from": from a day onward ("free from the 14th"). "any": no particular day.
   */
  type: "dates" | "weekdays" | "range" | "until" | "from" | "any";
  /** Days as written: "2026-12-14", "12-14" (no year), "14" (the 14th), "today" or "tomorrow". */
  dates?: string[];
  weekdays?: string[];
  /** For "weekdays" and "any": "next Tuesday" is next_week, "Fridays" is every. */
  scope?: Scope;
  from?: string;
  to?: string;
}
export type Part = "morning" | "afternoon" | "evening" | "all_day" | "custom";
/** One time statement as the assistant filed it. */
export interface WindowSaid {
  kind: "can" | "cannot";
  strength: "hard" | "soft";
  days: DaysSaid;
  part: Part;
  fromTime: string | null;
  toTime: string | null;
  /** True when the candidate wrote a clock time with no am or pm ("3 works"). */
  noMeridiem?: boolean;
  phrase: string | null;
  confidence: number;
}
/** One window the rest of the system can use. */
export interface Window {
  kind: "can" | "cannot";
  strength: "hard" | "soft";
  /** UTC, as ISO text. */
  start: string;
  end: string;
  /**
   * True when `end` is the latest time an interview may start ("after 3pm", "any time"), not
   * the time it must be over by.
   */
  openEnd: boolean;
  evidence: string | null;
  confidence: number;
  /** What the rules noticed: no_meridiem, two_readings, unclear_time, empty. */
  flags: string[];
  /** Which filed statement this came from, counted from 0. */
  from: number;
}
export interface Normalized {
  windows: Window[];
  /** What a person should know, in plain words. Each one sends the reply to review. */
  problems: string[];
}

const BUSINESS = [0, 1, 2, 3, 4];
const isBusinessDay = (date: string) => BUSINESS.includes(weekdayOf(date));

/**
 * The date a day reference means, on or after the message date: "2026-12-14" is itself, "12-14"
 * and "14" are the next such day, "today" and "tomorrow" count from the message date. Null when
 * it is not a day.
 */
export function dayOf(written: unknown, sent: string): string | null {
  if (typeof written !== "string") return null;
  const said = written.trim().toLowerCase();
  if (said === "today") return sent;
  if (said === "tomorrow") return addDays(sent, 1);
  if (isDate(said)) return said;
  const [year, month] = sent.split("-").map(Number);
  const monthDay = /^(\d{1,2})-(\d{1,2})$/.exec(said);
  if (monthDay) {
    for (const each of [year, year + 1]) {
      const date = `${each}-${monthDay[1].padStart(2, "0")}-${monthDay[2].padStart(2, "0")}`;
      if (isDate(date) && date >= sent) return date;
    }
    return null;
  }
  if (/^\d{1,2}$/.test(said)) {
    const day = Number(said);
    if (day < 1 || day > 31) return null;
    // The next month that has such a day: "the 31st" said on June 30 is July 31.
    for (let ahead = 0; ahead < 4; ahead++) {
      const first = dateText(year, month + ahead, 1);
      const date = `${first.slice(0, 8)}${String(day).padStart(2, "0")}`;
      if (isDate(date) && date >= sent) return date;
    }
  }
  return null;
}

type Days = { dates: string[]; twoReadings: boolean; problems: string[] };

/** The dates a statement is about, inside the horizon, oldest first. */
function datesOf(days: DaysSaid, kind: "can" | "cannot", sent: string, last: string): Days {
  const problems: string[] = [];
  let twoReadings = false;
  const found = new Set<string>();
  const within = (date: string, why = true) => {
    if (date < sent) {
      if (why) problems.push("A day the candidate named is already past.");
    } else if (date > last) {
      if (why) problems.push("A day the candidate named is further ahead than the app looks.");
    } else found.add(date);
  };
  const span = (from: string, to: string, businessOnly: boolean) => {
    for (let date = from < sent ? sent : from; date <= to && date <= last; date = addDays(date, 1))
      if (!businessOnly || isBusinessDay(date)) found.add(date);
  };
  const named = (written: unknown): string | null => {
    const date = dayOf(written, sent);
    if (date === null) problems.push("A day could not be read.");
    return date;
  };
  switch (days.type) {
    case "dates":
      for (const written of days.dates ?? []) {
        const date = named(written);
        if (date) within(date);
      }
      break;
    case "weekdays": {
      const scope = days.scope ?? "upcoming";
      const monday = mondayOf(sent);
      for (const name of days.weekdays ?? []) {
        const day = WEEKDAYS.indexOf(name as (typeof WEEKDAYS)[number]);
        if (day < 0) {
          problems.push("A day of the week could not be read.");
          continue;
        }
        const ahead = (day - weekdayOf(sent) + 7) % 7;
        if (scope === "every") {
          // "Not Fridays": every such day the app looks ahead to.
          for (let date = addDays(sent, ahead); date <= last; date = addDays(date, 7)) found.add(date);
        } else if (scope === "this_week") within(addDays(monday, day));
        else if (scope === "next_week") {
          // "Next Tuesday" is the first Tuesday after the message date. Said earlier in the same
          // week it could also mean the Tuesday after that, so a person checks it.
          const date = addDays(sent, ahead === 0 ? 7 : ahead);
          if (mondayOf(date) === monday) twoReadings = true;
          within(date);
        } else within(addDays(sent, ahead));
      }
      break;
    }
    case "range": {
      const from = named(days.from);
      const to = named(days.to);
      if (from && to) {
        if (to < from) problems.push("A range of days ends before it starts.");
        else if (to < sent) problems.push("A day the candidate named is already past.");
        else span(from, to, false);
      }
      break;
    }
    case "until": {
      const to = named(days.to);
      if (to) span(sent, addDays(to, -1), false);
      break;
    }
    case "from": {
      const from = named(days.from);
      if (from) {
        if (from > last) problems.push("A day the candidate named is further ahead than the app looks.");
        else span(from, last, false);
      }
      break;
    }
    case "any": {
      const scope = days.scope ?? "upcoming";
      const monday = mondayOf(sent);
      // "Any time" is about business days for times that work; a "cannot" covers every day.
      if (scope === "this_week") span(sent, addDays(monday, 6), kind === "can");
      else if (scope === "next_week") span(addDays(monday, 7), addDays(monday, 13), kind === "can");
      else span(sent, last, kind === "can");
      break;
    }
    default:
      problems.push("The days could not be read.");
  }
  return { dates: [...found].sort(), twoReadings, problems };
}

type Times = { start: number; end: number; openEnd: boolean; flags: string[] };

/** A clock time written with no am or pm, read by the app's own hours: "3" is 15:00. */
function withoutMeridiem(minutes: number, earliest: number, latest: number): { minutes: number; flags: string[] } {
  const hour = Math.floor(minutes / 60);
  if (hour < 1 || hour > 11) return { minutes, flags: ["no_meridiem"] };
  const later = minutes + 12 * 60;
  const morning = minutes >= earliest && minutes <= latest;
  const afternoon = later >= earliest && later <= latest;
  if (morning && afternoon) return { minutes, flags: ["no_meridiem", "two_readings"] };
  if (afternoon) return { minutes: later, flags: ["no_meridiem"] };
  if (morning) return { minutes, flags: ["no_meridiem"] };
  return { minutes, flags: ["no_meridiem", "unclear_time"] };
}

/** The part of each day a statement covers, as minutes after midnight in the candidate's zone. */
function timesOf(said: WindowSaid, settings: Settings): Times {
  const earliest = minutesOf(settings.EARLIEST_START)!;
  const latest = minutesOf(settings.LATEST_START)!;
  const flags: string[] = [];
  const read = (time: string | null): number | null => {
    const minutes = minutesOf(time);
    if (minutes === null) return null;
    if (!said.noMeridiem) return minutes;
    const guessed = withoutMeridiem(minutes, earliest, latest);
    for (const flag of guessed.flags) if (!flags.includes(flag)) flags.push(flag);
    return guessed.minutes;
  };
  const from = read(said.fromTime);
  const to = read(said.toTime);
  const whole = said.part === "all_day" || said.part === "custom";
  let start: number;
  let end: number;
  let openEnd = false;
  if (whole) {
    // A time that works is bounded by the hours the app proposes. A time that does not work
    // covers the whole day unless the candidate gave its edges.
    start = from ?? (said.kind === "can" ? earliest : 0);
    end = to ?? (said.kind === "can" ? latest : 1440);
    openEnd = said.kind === "can" && to === null;
  } else {
    const [first, last] = settings[said.part === "morning" ? "MORNING" : said.part === "afternoon" ? "AFTERNOON" : "EVENING"];
    // "Tuesday afternoon, not before 2pm" narrows the afternoon; it never widens it.
    start = Math.max(minutesOf(first)!, from ?? 0);
    end = Math.min(minutesOf(last)!, to ?? 1440);
  }
  if (start > end || (start === end && !openEnd)) flags.push("empty");
  return { start, end, openEnd, flags };
}

/**
 * The windows a reply's statements become. `sentAt` is when the message was sent and `zone` is
 * the candidate's; relative words are resolved against that date in that zone. Days outside the
 * next SEARCH_HORIZON_DAYS are left out and said in `problems`.
 */
export function normalizeWindows(
  said: readonly WindowSaid[],
  context: { sentAt: number; zone: string; settings: Settings },
): Normalized {
  const { settings, zone } = context;
  const sent = localOf(context.sentAt, zone).date;
  const last = addDays(sent, settings.SEARCH_HORIZON_DAYS);
  const windows: Window[] = [];
  const problems: string[] = [];
  said.forEach((each, from) => {
    const days = datesOf(each.days, each.kind, sent, last);
    const times = timesOf(each, settings);
    for (const problem of days.problems) if (!problems.includes(problem)) problems.push(problem);
    if (days.dates.length === 0 && days.problems.length === 0)
      problems.push("A statement names no day inside the time the app looks ahead.");
    const flags = [...times.flags];
    if (days.twoReadings && !flags.includes("two_readings")) flags.push("two_readings");
    const evidence = each.phrase ? each.phrase.trim().slice(0, settings.MAX_EVIDENCE_CHARS) || null : null;
    const confidence = Math.min(1, Math.max(0, Number(each.confidence) || 0));
    const add = (firstDate: string, lastDate: string) =>
      windows.push({
        kind: each.kind,
        strength: each.strength,
        start: iso(utcOf(firstDate, times.start, zone)),
        end: iso(utcOf(lastDate, times.end, zone)),
        openEnd: times.openEnd,
        evidence,
        confidence,
        flags: [...flags],
        from,
      });
    const wholeDays = each.kind === "cannot" && times.start === 0 && times.end === 1440;
    if (wholeDays) {
      // Days in a row that do not work are one window: "away until the 14th".
      let first: string | null = null;
      days.dates.forEach((date, at) => {
        first ??= date;
        if (days.dates[at + 1] !== addDays(date, 1)) {
          add(first, date);
          first = null;
        }
      });
    } else for (const date of days.dates) add(date, date);
  });
  windows.sort((a, b) => (a.start < b.start ? -1 : a.start > b.start ? 1 : a.from - b.from));
  return { windows, problems };
}

/** The window "ASAP" becomes: every business day in the horizon, as a preference. */
export function asapWindow(phrase: string | null, confidence: number): WindowSaid {
  return {
    kind: "can",
    strength: "soft",
    days: { type: "any" },
    part: "all_day",
    fromTime: null,
    toTime: null,
    phrase,
    confidence,
  };
}

/** One slot of an offer, as a candidate may name it. */
export interface OfferedSlot {
  index: number;
  /** UTC, as ISO text. */
  start: string;
}
export type Accepted = { index: number } | { ambiguous: true } | { none: true };

/**
 * Which offered slot a candidate accepted, by its number, its day or its time (PRD C3-07).
 * "The second one" is slot 2. "Thursday" is the one Thursday slot; with two Thursday slots it
 * is ambiguous and a person decides.
 */
export function acceptedSlot(
  slots: readonly OfferedSlot[],
  said: { index?: number | null; weekday?: string | null; time?: string | null; noMeridiem?: boolean },
  zone: string,
  settings: Settings,
): Accepted {
  if (said.index !== null && said.index !== undefined)
    return slots.some((slot) => slot.index === said.index) ? { index: said.index } : { none: true };
  const day = said.weekday ? WEEKDAYS.indexOf(said.weekday as (typeof WEEKDAYS)[number]) : -1;
  let time = minutesOf(said.time ?? null);
  if (time !== null && said.noMeridiem)
    time = withoutMeridiem(time, minutesOf(settings.EARLIEST_START)!, minutesOf(settings.LATEST_START)!).minutes;
  if (day < 0 && time === null) return { none: true };
  const matching = slots.filter((slot) => {
    const local = localOf(Date.parse(slot.start), zone);
    return (day < 0 || weekdayOf(local.date) === day) && (time === null || local.minutes === time);
  });
  if (matching.length === 1) return { index: matching[0].index };
  return matching.length === 0 ? { none: true } : { ambiguous: true };
}
