// Finds the slots that fit a candidate's windows and the whole panel, and ranks them (PRD C4,
// "How slots are chosen"). No database, no network, no randomness: the same windows, the same
// calendars and the same clock always give the same slots in the same order.
import { type Settings, DAY, HOUR, MINUTE, minutesOf } from "./settings.ts";
import type { Window } from "./normalize.ts";
import { addDays, dayName, iso, localOf, mondayOf, partOfDay, utcOf, weekdayOf } from "./time.ts";

/** A stretch of time as two instants. */
export interface Span {
  start: number;
  end: number;
}
/** One interviewer, as the matching needs them. No meeting titles or attendees are ever here. */
export interface Panelist {
  id: number;
  zone: string;
  /** Working hours in their own zone, as minutes after midnight. */
  workStart: number;
  workEnd: number;
  /** The days they work: 0 for Monday to 6 for Sunday. */
  workDays: readonly number[];
  /** When they are busy: their own meetings, and slots held for other candidates. */
  busy: readonly Span[];
  /** The interviews they already have, held or booked, for the daily limit and the weekly load. */
  interviews: readonly Span[];
}
export interface Slot {
  /** The slot's ID: its start in UTC as ISO text. Ties break on it, so order never varies. */
  id: string;
  start: number;
  end: number;
  /** True when it falls inside a time the candidate said they prefer. */
  preferred: boolean;
  /** Why it is offered, in plain words: "Within Tue afternoon; both interviewers free". */
  reason: string;
}
export interface Matched {
  /** Up to SLOT_OPTIONS_PER_OFFER slots, best first. */
  slots: Slot[];
  /** Every slot that fits, best first, for a coordinator choosing another one. At most 60. */
  fitting: Slot[];
  /** When nothing fits: why, and what to do next. */
  reasons: string[];
}
export interface Asked {
  windows: readonly Window[];
  /** The candidate's zone. */
  zone: string;
  /** The interview's length in minutes. */
  minutes: number;
  panel: readonly Panelist[];
  now: number;
  /** The plan's earliest and latest acceptable dates, in the candidate's zone, when it has them. */
  earliest?: string | null;
  latest?: string | null;
  settings: Settings;
}

const overlaps = (a: Span, b: Span) => a.start < b.end && b.start < a.end;

type Why = "notice" | "windows" | "cannot" | "hours" | "busy" | "limit";

/** Whether every panelist can take a slot, and if not, the first reason. */
function panelFree(slot: Span, panel: readonly Panelist[], settings: Settings): Why | null {
  const padded = {
    start: slot.start - settings.BUFFER_MINUTES * MINUTE,
    end: slot.end + settings.BUFFER_MINUTES * MINUTE,
  };
  let found: Why | null = null;
  for (const person of panel) {
    const from = localOf(slot.start, person.zone);
    const to = localOf(slot.end, person.zone);
    const sameDay = to.date === from.date || (to.minutes === 0 && to.date === addDays(from.date, 1));
    const until = to.minutes === 0 && to.date !== from.date ? 1440 : to.minutes;
    if (!person.workDays.includes(weekdayOf(from.date)) || !sameDay || from.minutes < person.workStart || until > person.workEnd)
      return "hours";
    if (person.busy.some((span) => overlaps(padded, span)) || person.interviews.some((span) => overlaps(padded, span)))
      found ??= "busy";
    const sameDate = person.interviews.filter((span) => localOf(span.start, person.zone).date === from.date);
    if (sameDate.length >= settings.DAILY_INTERVIEW_LIMIT) found ??= "limit";
  }
  return found;
}

/** How many interviews the panel already has in the week a slot is in. Fewer ranks first. */
function weekLoad(slot: Span, panel: readonly Panelist[]): number {
  let load = 0;
  for (const person of panel) {
    const week = mondayOf(localOf(slot.start, person.zone).date);
    load += person.interviews.filter((span) => mondayOf(localOf(span.start, person.zone).date) === week).length;
  }
  return load;
}

const panelWords = (size: number) =>
  size === 1 ? "the interviewer is free" : size === 2 ? "both interviewers free" : `all ${size} interviewers free`;

/**
 * Every slot that fits the hard rules, ranked, and the best few with the days spread out.
 *
 * Hard rules: on the grid, between EARLIEST_START and LATEST_START in the candidate's zone, at
 * least MIN_NOTICE_HOURS away and inside the horizon and the plan's dates; outside every
 * "cannot" window; inside a "can" window when the candidate gave a firm one; and every panelist
 * in their working hours, free for the interview plus the buffers, and under the daily limit.
 *
 * Ranking: a slot inside a stated preference first, then the earliest start, then the panel
 * with the fewest interviews that week, then the slot's ID. The offered few are then chosen so
 * they are not all on one day when another day has a slot.
 */
export function findSlots(asked: Asked): Matched {
  const { settings, zone, panel, now } = asked;
  const length = asked.minutes * MINUTE;
  const earliest = minutesOf(settings.EARLIEST_START)!;
  const latest = minutesOf(settings.LATEST_START)!;
  const grid = settings.SLOT_GRID_MINUTES;
  const from = now + settings.MIN_NOTICE_HOURS * HOUR;
  const until = now + settings.SEARCH_HORIZON_DAYS * DAY;

  const read = (window: Window) => ({ ...window, start: Date.parse(window.start), end: Date.parse(window.end) });
  const usable = asked.windows.filter((window) => !window.flags.includes("empty")).map(read);
  const cannot = usable.filter((window) => window.kind === "cannot");
  const can = usable.filter((window) => window.kind === "can" && !window.flags.includes("shorter_than_interview"));
  // A firm "these times work" limits the slots to the times given. With only preferences
  // ("mornings are best"), any time may be offered and the preferred ones rank first.
  // A firm window that is too short still limits: the candidate did not say other times work.
  const limited = usable.some((window) => window.kind === "can" && window.strength === "hard");
  const inside = (slot: Span, window: { start: number; end: number; openEnd: boolean }) =>
    slot.start >= window.start && (window.openEnd ? slot.start <= window.end : slot.end <= window.end);

  const counts: Record<Why, number> = { notice: 0, windows: 0, cannot: 0, hours: 0, busy: 0, limit: 0 };
  const fitting: (Slot & { load: number; date: string; within: boolean })[] = [];
  const firstDate = localOf(from, zone).date;
  const lastDate = localOf(until, zone).date;
  for (let date = firstDate; date <= lastDate; date = addDays(date, 1)) {
    if ((asked.earliest && date < asked.earliest) || (asked.latest && date > asked.latest)) continue;
    for (let minutes = earliest; minutes <= latest; minutes += grid) {
      const start = utcOf(date, minutes, zone);
      // A time a clock change skips is not a time anyone can meet.
      if (localOf(start, zone).minutes !== minutes) continue;
      const slot = { start, end: start + length };
      if (start < from || start > until) {
        counts.notice++;
        continue;
      }
      if (cannot.some((window) => overlaps(slot, window))) {
        counts.cannot++;
        continue;
      }
      const within = can.filter((window) => inside(slot, window));
      if (limited && within.length === 0) {
        counts.windows++;
        continue;
      }
      const blocked = panelFree(slot, panel, settings);
      if (blocked) {
        counts[blocked]++;
        continue;
      }
      const preferred = within.some((window) => window.strength === "soft");
      const when = `${dayName(date)} ${partOfDay(minutes)}`;
      fitting.push({
        id: iso(start),
        ...slot,
        preferred,
        reason: `${within.length ? "Within " : ""}${when}${preferred ? " (their preference)" : ""}; ${panelWords(panel.length)}`,
        load: weekLoad(slot, panel),
        date,
        within: within.length > 0,
      });
    }
  }
  fitting.sort(
    (a, b) =>
      Number(b.preferred) - Number(a.preferred) ||
      a.start - b.start ||
      a.load - b.load ||
      (a.id < b.id ? -1 : a.id > b.id ? 1 : 0),
  );

  // The offered few: the best slot of each day first, so the options are not all on one day
  // when others exist, then the next best that do not overlap one already chosen.
  const chosen: typeof fitting = [];
  const most = settings.SLOT_OPTIONS_PER_OFFER;
  for (const slot of fitting) {
    if (chosen.length >= most) break;
    if (!chosen.some((picked) => picked.date === slot.date)) chosen.push(slot);
  }
  for (const slot of fitting) {
    if (chosen.length >= most) break;
    if (!chosen.some((picked) => overlaps(picked, slot))) chosen.push(slot);
  }
  chosen.sort((a, b) => fitting.indexOf(a) - fitting.indexOf(b));
  const plain = ({ id, start, end, preferred, reason }: Slot): Slot => ({ id, start, end, preferred, reason });

  const reasons: string[] = [];
  if (fitting.length === 0) {
    const short = asked.windows.some((window) => window.flags.includes("shorter_than_interview"));
    if (panel.length === 0) reasons.push("The plan has no interviewers.");
    else if (short && can.length === 0) reasons.push("Window shorter than interview: the candidate's only time is too short.");
    else if (counts.hours + counts.busy + counts.limit === 0)
      reasons.push("No overlap: none of the candidate's times fall in the days and hours the app can offer.");
    else if (counts.busy + counts.limit === 0)
      reasons.push("No overlap: the candidate's times are outside the panel's working hours.");
    else reasons.push("Panel too booked: the panel is busy at every time the candidate gave.");
    reasons.push("Ask the candidate for more times, or change the panel.");
  }
  return { slots: chosen.map(plain), fitting: fitting.slice(0, 60).map(plain), reasons };
}

/** Whether one slot still fits: the same rules as findSlots, asked again before booking (C4-07). */
export function stillFits(start: number, asked: Asked): boolean {
  const slot = { start, end: start + asked.minutes * MINUTE };
  const cannot = asked.windows.filter((window) => window.kind === "cannot");
  if (cannot.some((window) => overlaps(slot, { start: Date.parse(window.start), end: Date.parse(window.end) })))
    return false;
  if (start < asked.now) return false;
  return panelFree(slot, asked.panel, asked.settings) === null;
}
