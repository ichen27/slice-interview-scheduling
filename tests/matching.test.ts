// Slot matching (PRD C4): the hard rules, the ranking, the spread across days, the reasons, and
// that the same data always gives the same slots. No database and no network. Interviewers are
// numbers here; nobody real is named.
import assert from "node:assert/strict";
import { test } from "node:test";
import { type Asked, type Panelist, findSlots, stillFits } from "../server/matching.ts";
import type { Window } from "../server/normalize.ts";
import { DEFAULTS } from "../server/settings.ts";
import { shortLabel } from "../server/time.ts";

const CHICAGO = "America/Chicago";
// Monday, December 7, 2026, 9:00 in Chicago.
const NOW = Date.parse("2026-12-07T15:00:00Z");
const at = (text: string) => Date.parse(text);

const person = (id: number, over: Partial<Panelist> = {}): Panelist => ({
  id,
  zone: CHICAGO,
  workStart: 9 * 60,
  workEnd: 17 * 60,
  workDays: [0, 1, 2, 3, 4],
  busy: [],
  interviews: [],
  ...over,
});
const can = (start: string, end: string, over: Partial<Window> = {}): Window => ({
  kind: "can",
  strength: "hard",
  start,
  end,
  openEnd: false,
  evidence: null,
  confidence: 0.9,
  flags: [],
  from: 0,
  ...over,
});
const ask = (over: Partial<Asked>): Asked => ({
  windows: [],
  zone: CHICAGO,
  minutes: 45,
  panel: [person(1), person(2)],
  now: NOW,
  settings: DEFAULTS,
  ...over,
});
// Wednesday and Thursday afternoon, 12:00 to 17:00 in Chicago.
const WEDNESDAY = can("2026-12-09T18:00:00Z", "2026-12-09T23:00:00Z");
const THURSDAY = can("2026-12-10T18:00:00Z", "2026-12-10T23:00:00Z");
const labels = (slots: { start: number }[]) => slots.map((slot) => shortLabel(slot.start, CHICAGO));

test("offers up to three slots inside the candidate's window, earliest first, with a reason each", () => {
  const { slots, reasons } = findSlots(ask({ windows: [WEDNESDAY] }));
  assert.deepEqual(labels(slots), ["Wed Dec 9, 12:00 PM CT", "Wed Dec 9, 1:00 PM CT", "Wed Dec 9, 2:00 PM CT"]);
  assert.equal(slots[0].reason, "Within Wed afternoon; both interviewers free");
  assert.equal(slots[0].id, "2026-12-09T18:00:00Z");
  assert.deepEqual(reasons, []);
});

test("C4-02: never offers a slot outside a panelist's working hours", () => {
  // The candidate is free from 8:00; the panel starts at 9:00.
  const morning = can("2026-12-09T14:00:00Z", "2026-12-09T18:00:00Z");
  const { fitting } = findSlots(ask({ windows: [morning] }));
  assert.equal(labels(fitting)[0], "Wed Dec 9, 9:00 AM CT");
  assert.ok(fitting.every((slot) => slot.start >= at("2026-12-09T15:00:00Z")));
  // A panelist in New York finishes at 17:00 Eastern, which is 16:00 in Chicago.
  const east = findSlots(ask({ windows: [WEDNESDAY], panel: [person(1), person(2, { zone: "America/New_York" })] }));
  assert.equal(labels(east.fitting).at(-1), "Wed Dec 9, 3:00 PM CT");
});

test("C4-02: never offers a slot sooner than MIN_NOTICE_HOURS or inside a \"cannot\" window", () => {
  const today = can("2026-12-07T18:00:00Z", "2026-12-07T23:00:00Z");
  assert.equal(findSlots(ask({ windows: [today] })).slots.length, 0);
  const notAfterTwo: Window = { ...can("2026-12-09T20:00:00Z", "2026-12-10T06:00:00Z"), kind: "cannot" };
  const { fitting } = findSlots(ask({ windows: [WEDNESDAY, notAfterTwo] }));
  assert.equal(labels(fitting).at(-1), "Wed Dec 9, 1:00 PM CT");
});

test("C3-06: a \"cannot\" window wins over a preference", () => {
  const prefers = can("2026-12-09T18:00:00Z", "2026-12-09T23:00:00Z", { strength: "soft" });
  const cannot: Window = { ...can("2026-12-09T06:00:00Z", "2026-12-10T06:00:00Z"), kind: "cannot" };
  const { fitting } = findSlots(ask({ windows: [prefers, cannot] }));
  assert.ok(fitting.length > 0);
  assert.ok(fitting.every((slot) => slot.start < at("2026-12-09T06:00:00Z") || slot.start >= at("2026-12-10T06:00:00Z")));
});

test("C4-03: a busy panelist blocks a slot, with the buffer before and after", () => {
  // One panelist has a meeting from 13:00 to 14:00 on Wednesday.
  const busy = [{ start: at("2026-12-09T19:00:00Z"), end: at("2026-12-09T20:00:00Z") }];
  const { fitting } = findSlots(ask({ windows: [WEDNESDAY], panel: [person(1), person(2, { busy })] }));
  // 12:00 to 12:45 ends at the buffer's edge (12:45); 12:30 would run into it; 14:30 is the first after.
  assert.deepEqual(labels(fitting).slice(0, 2), ["Wed Dec 9, 12:00 PM CT", "Wed Dec 9, 2:30 PM CT"]);
});

test("C4-03: a panelist with three interviews that day is skipped", () => {
  const interviews = ["15:00", "16:00", "17:00"].map((time) => ({
    start: at(`2026-12-09T${time}:00Z`),
    end: at(`2026-12-09T${time}:00Z`) + 45 * 60_000,
  }));
  const { slots } = findSlots(ask({ windows: [WEDNESDAY, THURSDAY], panel: [person(1, { interviews }), person(2)] }));
  assert.ok(slots.length > 0);
  assert.ok(labels(slots).every((label) => label.startsWith("Thu")));
});

test("C4-04: of two fitting slots, the one inside a stated preference ranks first", () => {
  const prefersThursday = { ...THURSDAY, strength: "soft" as const };
  const { slots } = findSlots(ask({ windows: [WEDNESDAY, prefersThursday] }));
  assert.equal(labels(slots)[0], "Thu Dec 10, 12:00 PM CT");
  assert.equal(slots[0].reason, "Within Thu afternoon (their preference); both interviewers free");
  assert.equal(slots[0].preferred, true);
  // The firm window is still offered, after the preference.
  assert.ok(labels(slots).some((label) => label.startsWith("Wed")));
});

test("with only a preference, any time may be offered and the preferred times come first", () => {
  const mornings = can("2026-12-09T15:00:00Z", "2026-12-09T18:00:00Z", { strength: "soft" });
  const { slots, fitting } = findSlots(ask({ windows: [mornings] }));
  assert.equal(labels(slots)[0], "Wed Dec 9, 9:00 AM CT");
  assert.ok(fitting.some((slot) => !slot.preferred));
});

test("the three options are not all on one day when other days have slots", () => {
  const { slots } = findSlots(ask({ windows: [WEDNESDAY, THURSDAY] }));
  assert.deepEqual(labels(slots), ["Wed Dec 9, 12:00 PM CT", "Wed Dec 9, 1:00 PM CT", "Thu Dec 10, 12:00 PM CT"]);
});

test("an open-ended window is measured by when the interview may start", () => {
  // "After 3pm": 15:00 to the latest start, 18:00. The panel works until 19:00.
  const afterThree = can("2026-12-09T21:00:00Z", "2026-12-10T00:00:00Z", { openEnd: true });
  const late = [person(1, { workEnd: 19 * 60 }), person(2, { workEnd: 19 * 60 })];
  const { fitting } = findSlots(ask({ windows: [afterThree], panel: late }));
  assert.equal(labels(fitting)[0], "Wed Dec 9, 3:00 PM CT");
  assert.equal(labels(fitting).at(-1), "Wed Dec 9, 6:00 PM CT");
});

test("the plan's earliest and latest dates limit the days", () => {
  const { fitting } = findSlots(ask({ windows: [WEDNESDAY, THURSDAY], earliest: "2026-12-10", latest: "2026-12-10" }));
  assert.ok(fitting.length > 0);
  assert.ok(labels(fitting).every((label) => label.startsWith("Thu")));
});

test("C4-10: says why when nothing fits", () => {
  const short = can("2026-12-09T18:00:00Z", "2026-12-09T18:20:00Z", { flags: ["shorter_than_interview"] });
  assert.match(findSlots(ask({ windows: [short] })).reasons[0], /^Window shorter than interview/);
  const saturday = can("2026-12-12T18:00:00Z", "2026-12-12T23:00:00Z");
  assert.match(findSlots(ask({ windows: [saturday] })).reasons[0], /^No overlap: the candidate's times are outside the panel's working hours/);
  const allDay = [{ start: at("2026-12-09T06:00:00Z"), end: at("2026-12-10T06:00:00Z") }];
  const booked = findSlots(ask({ windows: [WEDNESDAY], panel: [person(1, { busy: allDay }), person(2)] }));
  assert.match(booked.reasons[0], /^Panel too booked/);
  assert.equal(booked.reasons[1], "Ask the candidate for more times, or change the panel.");
  const far = can("2027-03-01T18:00:00Z", "2027-03-01T23:00:00Z");
  assert.match(findSlots(ask({ windows: [far] })).reasons[0], /^No overlap: none of the candidate's times/);
});

test("C4-12: the same data gives the same slots in the same order", () => {
  const asked = ask({ windows: [WEDNESDAY, { ...THURSDAY, strength: "soft" }] });
  assert.deepEqual(findSlots(asked), findSlots(asked));
});

test("C4-07: a slot is checked again before booking", () => {
  const asked = ask({ windows: [WEDNESDAY] });
  const start = at("2026-12-09T18:00:00Z");
  assert.equal(stillFits(start, asked), true);
  // A panelist accepted another meeting in the meantime.
  const taken = [{ start, end: start + 30 * 60_000 }];
  assert.equal(stillFits(start, ask({ windows: [WEDNESDAY], panel: [person(1, { busy: taken }), person(2)] })), false);
  // The time has passed.
  assert.equal(stillFits(start, ask({ windows: [WEDNESDAY], now: start + 1 })), false);
});
