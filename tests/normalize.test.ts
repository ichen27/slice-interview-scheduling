// Every row of the PRD's normalizing table (C3), as unit tests with no setup: no database, no
// network. The message date is Monday, December 7, 2026, as in the PRD's sample replies, and
// every person and address here is invented.
import assert from "node:assert/strict";
import { test } from "node:test";
import { DEFAULTS } from "../server/settings.ts";
import { type WindowSaid, acceptedSlot, asapWindow, dayOf, normalizeWindows } from "../server/normalize.ts";
import { zoneFromWritten } from "../server/time.ts";

const CHICAGO = "America/Chicago";
const NEW_YORK = "America/New_York";
// Monday, December 7, 2026, 9:10 in Chicago.
const MONDAY = Date.parse("2026-12-07T15:10:00Z");
const FRIDAY = Date.parse("2026-12-11T15:10:00Z");

const said = (over: Partial<WindowSaid>): WindowSaid => ({
  kind: "can",
  strength: "hard",
  days: { type: "any" },
  part: "all_day",
  fromTime: null,
  toTime: null,
  phrase: "as the candidate wrote it",
  confidence: 0.9,
  ...over,
});
const run = (windows: WindowSaid[], sentAt = MONDAY, zone = CHICAGO) =>
  normalizeWindows(windows, { sentAt, zone, settings: DEFAULTS });
const spans = (windows: { start: string; end: string }[]) => windows.map((window) => `${window.start} ${window.end}`);

test('"Tuesday afternoon" is the next Tuesday on or after the message date, 12:00 to 17:00', () => {
  const { windows, problems } = run([said({ days: { type: "weekdays", weekdays: ["tue"] }, part: "afternoon" })]);
  assert.deepEqual(problems, []);
  // Chicago is UTC-06:00 in December.
  assert.deepEqual(spans(windows), ["2026-12-08T18:00:00Z 2026-12-08T23:00:00Z"]);
  assert.equal(windows[0].kind, "can");
  assert.equal(windows[0].evidence, "as the candidate wrote it");
});

test('"Tuesday afternoon, not before 2pm Central" narrows the afternoon, as in the PRD\'s example', () => {
  const { windows } = run([said({ days: { type: "weekdays", weekdays: ["tue"] }, part: "afternoon", fromTime: "14:00" })]);
  assert.deepEqual(spans(windows), ["2026-12-08T20:00:00Z 2026-12-08T23:00:00Z"]);
});

test('"mornings are best" is every business day in the horizon, 09:00 to 12:00, soft', () => {
  const { windows } = run([said({ strength: "soft", part: "morning" })]);
  // December 7 to 21: eleven business days.
  assert.equal(windows.length, 11);
  assert.ok(windows.every((window) => window.strength === "soft"));
  assert.equal(spans(windows)[0], "2026-12-07T15:00:00Z 2026-12-07T18:00:00Z");
  assert.equal(spans(windows)[10], "2026-12-21T15:00:00Z 2026-12-21T18:00:00Z");
  // No Saturday or Sunday.
  assert.ok(windows.every((window) => ![0, 6].includes(new Date(window.start).getUTCDay())));
});

test('"after 3pm" runs from 15:00 to LATEST_START, on the dates given or every business day', () => {
  const every = run([said({ part: "custom", fromTime: "15:00" })]).windows;
  assert.equal(every.length, 11);
  assert.equal(spans(every)[1], "2026-12-08T21:00:00Z 2026-12-09T00:00:00Z");
  // The end is the latest start, not the time the interview must be over by.
  assert.ok(every.every((window) => window.openEnd));
  const one = run([said({ days: { type: "dates", dates: ["2026-12-09"] }, part: "custom", fromTime: "15:00" })]).windows;
  assert.deepEqual(spans(one), ["2026-12-09T21:00:00Z 2026-12-10T00:00:00Z"]);
});

test('"before noon" runs from EARLIEST_START to 12:00', () => {
  const { windows } = run([said({ days: { type: "dates", dates: ["tomorrow"] }, part: "custom", toTime: "12:00" })]);
  assert.deepEqual(spans(windows), ["2026-12-08T14:00:00Z 2026-12-08T18:00:00Z"]);
  assert.equal(windows[0].openEnd, false);
});

test('"not Fridays" is a "cannot" for every Friday in the horizon, the whole day', () => {
  const { windows } = run([said({ kind: "cannot", days: { type: "weekdays", weekdays: ["fri"], scope: "every" } })]);
  assert.deepEqual(spans(windows), [
    "2026-12-11T06:00:00Z 2026-12-12T06:00:00Z",
    "2026-12-18T06:00:00Z 2026-12-19T06:00:00Z",
  ]);
  assert.ok(windows.every((window) => window.kind === "cannot"));
});

test('"can\'t do the 9th" is a "cannot" for that whole day', () => {
  const { windows } = run([said({ kind: "cannot", days: { type: "dates", dates: ["9"] } })]);
  assert.deepEqual(spans(windows), ["2026-12-09T06:00:00Z 2026-12-10T06:00:00Z"]);
});

test('"any time next week" is Monday to Friday of the following week, EARLIEST_START to LATEST_START', () => {
  const { windows } = run([said({ days: { type: "any", scope: "next_week" } })]);
  assert.equal(windows.length, 5);
  assert.equal(spans(windows)[0], "2026-12-14T14:00:00Z 2026-12-15T00:00:00Z");
  assert.equal(spans(windows)[4], "2026-12-18T14:00:00Z 2026-12-19T00:00:00Z");
});

test('"Anything after 3 ET next week" is December 14 to 18, 15:00 to 18:00 Eastern', () => {
  const { windows } = run(
    [said({ days: { type: "any", scope: "next_week" }, part: "custom", fromTime: "03:00", noMeridiem: true })],
    MONDAY,
    NEW_YORK,
  );
  assert.equal(windows.length, 5);
  assert.equal(spans(windows)[0], "2026-12-14T20:00:00Z 2026-12-14T23:00:00Z");
  assert.deepEqual(windows[0].flags, ["no_meridiem"]);
});

test('"ASAP" is the whole horizon on business days, soft', () => {
  const { windows } = run([asapWindow("as soon as you can", 0.9)]);
  assert.equal(windows.length, 11);
  assert.ok(windows.every((window) => window.strength === "soft" && window.openEnd));
  assert.equal(spans(windows)[0], "2026-12-07T14:00:00Z 2026-12-08T00:00:00Z");
});

test('"away until the 14th" is one "cannot" from the message date to the end of the 13th', () => {
  const { windows } = run([said({ kind: "cannot", days: { type: "until", to: "14" } })]);
  assert.deepEqual(spans(windows), ["2026-12-07T06:00:00Z 2026-12-14T06:00:00Z"]);
});

test('"then free" from the 14th is every day from then to the end of the horizon', () => {
  const { windows } = run([said({ days: { type: "from", from: "12-14" } })]);
  assert.equal(windows.length, 8);
  assert.equal(windows[0].start, "2026-12-14T14:00:00Z");
});

test('"Thursday works" in reply to an offer with one Thursday slot accepts that slot', () => {
  const offered = [
    { index: 1, start: "2026-12-09T20:30:00Z" },
    { index: 2, start: "2026-12-10T16:00:00Z" },
    { index: 3, start: "2026-12-11T16:00:00Z" },
  ];
  assert.deepEqual(acceptedSlot(offered, { weekday: "thu" }, CHICAGO, DEFAULTS), { index: 2 });
  assert.deepEqual(acceptedSlot(offered, { index: 2 }, CHICAGO, DEFAULTS), { index: 2 });
  // By its time, with no am or pm: "the 2:30 one".
  assert.deepEqual(acceptedSlot(offered, { time: "02:30", noMeridiem: true }, CHICAGO, DEFAULTS), { index: 1 });
  assert.deepEqual(acceptedSlot(offered, { weekday: "mon" }, CHICAGO, DEFAULTS), { none: true });
  assert.deepEqual(acceptedSlot(offered, { index: 4 }, CHICAGO, DEFAULTS), { none: true });
});

test('"Thursday" with two Thursday slots is ambiguous, for a person to decide', () => {
  const offered = [
    { index: 1, start: "2026-12-10T16:00:00Z" },
    { index: 2, start: "2026-12-10T20:00:00Z" },
  ];
  assert.deepEqual(acceptedSlot(offered, { weekday: "thu" }, CHICAGO, DEFAULTS), { ambiguous: true });
  assert.deepEqual(acceptedSlot(offered, { weekday: "thu", time: "14:00" }, CHICAGO, DEFAULTS), { index: 2 });
});

test('"3" with no am or pm is 15:00, and the window is flagged so its confidence is lowered', () => {
  const { windows } = run([
    said({ days: { type: "dates", dates: ["tomorrow"] }, part: "custom", fromTime: "03:00", toTime: "04:00", noMeridiem: true }),
  ]);
  assert.deepEqual(spans(windows), ["2026-12-08T21:00:00Z 2026-12-08T22:00:00Z"]);
  assert.deepEqual(windows[0].flags, ["no_meridiem"]);
});

test("a time with no am or pm that fits neither reading is flagged as unclear", () => {
  const { windows } = run([
    said({ days: { type: "dates", dates: ["tomorrow"] }, part: "custom", fromTime: "07:00", noMeridiem: true }),
  ]);
  assert.ok(windows[0].flags.includes("unclear_time"));
  // 9 can only be the morning: 21:00 is later than the app proposes.
  const nine = run([said({ days: { type: "dates", dates: ["tomorrow"] }, part: "custom", fromTime: "09:00", noMeridiem: true })]);
  assert.equal(nine.windows[0].start, "2026-12-08T15:00:00Z");
});

test('"EST", "EDT" and "ET" are America/New_York', () => {
  for (const written of ["EST", "EDT", "ET", "Eastern", "eastern time"])
    assert.deepEqual(zoneFromWritten(written), { zone: NEW_YORK });
  assert.deepEqual(zoneFromWritten("Central"), { zone: CHICAGO });
  assert.deepEqual(zoneFromWritten("Europe/Paris"), { zone: "Europe/Paris" });
});

test('"CST" and "IST" are not resolved, unless a stated city settles it', () => {
  assert.deepEqual(zoneFromWritten("CST"), { zone: null, ambiguous: true });
  assert.deepEqual(zoneFromWritten("IST"), { zone: null, ambiguous: true });
  assert.deepEqual(zoneFromWritten("CST", CHICAGO), { zone: CHICAGO });
  assert.deepEqual(zoneFromWritten("IST", "Asia/Kolkata"), { zone: "Asia/Kolkata" });
  // A city the abbreviation cannot mean settles nothing.
  assert.deepEqual(zoneFromWritten("CST", NEW_YORK), { zone: null, ambiguous: true });
  assert.deepEqual(zoneFromWritten("Narnia"), { zone: null, ambiguous: false });
});

test("C3-03: the same reply sent on a Monday and on a Friday resolves \"next Tuesday\" to different dates", () => {
  const next = [said({ days: { type: "weekdays", weekdays: ["tue"], scope: "next_week" }, part: "afternoon" })];
  const monday = run(next, MONDAY).windows;
  const friday = run(next, FRIDAY).windows;
  assert.equal(monday[0].start, "2026-12-08T18:00:00Z");
  assert.equal(friday[0].start, "2026-12-15T18:00:00Z");
  // Said on a Monday it could also mean the Tuesday of the week after, so it is flagged.
  assert.deepEqual(monday[0].flags, ["two_readings"]);
  assert.deepEqual(friday[0].flags, []);
});

test("relative days are resolved in the candidate's zone, not in UTC", () => {
  // 02:30 UTC on Tuesday is still Monday evening in Chicago.
  const late = Date.parse("2026-12-08T02:30:00Z");
  const today = [said({ days: { type: "dates", dates: ["today"] }, part: "evening" })];
  assert.equal(run(today, late, CHICAGO).windows[0].start, "2026-12-07T23:00:00Z");
  assert.equal(run(today, late, "UTC").windows[0].start, "2026-12-08T17:00:00Z");
});

test("a clock change is followed: the same local time is a different UTC time after it", () => {
  // The United States moves its clocks forward on Sunday, March 14, 2027.
  const sent = Date.parse("2027-03-10T15:00:00Z");
  const { windows } = run([said({ days: { type: "weekdays", weekdays: ["fri", "mon"] }, part: "morning" })], sent);
  assert.deepEqual(spans(windows), [
    "2027-03-12T15:00:00Z 2027-03-12T18:00:00Z",
    "2027-03-15T14:00:00Z 2027-03-15T17:00:00Z",
  ]);
});

test("day references resolve on or after the message date", () => {
  assert.equal(dayOf("14", "2026-12-07"), "2026-12-14");
  assert.equal(dayOf("3", "2026-12-07"), "2027-01-03");
  assert.equal(dayOf("31", "2026-06-30"), "2026-07-31");
  assert.equal(dayOf("12-14", "2026-12-07"), "2026-12-14");
  assert.equal(dayOf("01-05", "2026-12-07"), "2027-01-05");
  assert.equal(dayOf("2026-12-25", "2026-12-07"), "2026-12-25");
  assert.equal(dayOf("someday", "2026-12-07"), null);
  assert.equal(dayOf("32", "2026-12-07"), null);
});

test("days outside the horizon or already past are left out and said", () => {
  const far = run([said({ days: { type: "dates", dates: ["2027-02-01"] }, part: "morning" })]);
  assert.equal(far.windows.length, 0);
  assert.deepEqual(far.problems, ["A day the candidate named is further ahead than the app looks."]);
  const past = run([said({ days: { type: "dates", dates: ["2026-12-01"] }, part: "morning" })]);
  assert.deepEqual(past.problems, ["A day the candidate named is already past."]);
  const unread = run([said({ days: { type: "dates", dates: ["whenever"] } })]);
  assert.deepEqual(unread.problems, ["A day could not be read."]);
});

test("an evidence phrase is cut to MAX_EVIDENCE_CHARS and can be left out", () => {
  const long = run([said({ days: { type: "dates", dates: ["tomorrow"] }, phrase: "x".repeat(500) })]);
  assert.equal(long.windows[0].evidence?.length, 200);
  const none = run([said({ days: { type: "dates", dates: ["tomorrow"] }, phrase: null })]);
  assert.equal(none.windows[0].evidence, null);
});

test("C3-13: the same input gives the same result", () => {
  const input = [
    said({ part: "morning", strength: "soft" }),
    said({ kind: "cannot", days: { type: "weekdays", weekdays: ["fri"], scope: "every" } }),
  ];
  assert.deepEqual(run(input), run(input));
});
