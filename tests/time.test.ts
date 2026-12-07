// Time zones and labels. No database and no network.
import assert from "node:assert/strict";
import { test } from "node:test";
import { isZone, localOf, longLabel, offsetText, shortLabel, utcOf } from "../server/time.ts";

const CHICAGO = "America/Chicago";

test("C4-06: a slot is said in the candidate's zone and with its UTC offset", () => {
  const start = Date.parse("2026-12-08T20:00:00Z");
  assert.equal(longLabel(start, CHICAGO), "Tuesday, December 8, 2:00 PM CT (UTC-06:00)");
  assert.equal(shortLabel(Date.parse("2026-12-08T20:30:00Z"), CHICAGO), "Tue Dec 8, 2:30 PM CT");
  assert.equal(offsetText(start, "Asia/Kolkata"), "UTC+05:30");
  // A zone with no everyday short name in English is said by its offset.
  assert.equal(shortLabel(start, "Asia/Kolkata"), "Wed Dec 9, 1:30 AM UTC+05:30");
  assert.equal(shortLabel(start, "UTC"), "Tue Dec 8, 8:00 PM UTC");
});

test("a local time becomes the right instant on both sides of a clock change", () => {
  assert.equal(new Date(utcOf("2026-12-08", 14 * 60, CHICAGO)).toISOString(), "2026-12-08T20:00:00.000Z");
  assert.equal(new Date(utcOf("2027-07-08", 14 * 60, CHICAGO)).toISOString(), "2027-07-08T19:00:00.000Z");
  // The end of a day is the start of the next.
  assert.equal(utcOf("2026-12-08", 1440, CHICAGO), utcOf("2026-12-09", 0, CHICAGO));
  assert.deepEqual(localOf(Date.parse("2026-12-09T02:30:00Z"), CHICAGO), { date: "2026-12-08", minutes: 20 * 60 + 30 });
  // 02:30 on March 14, 2027 does not exist in Chicago; it lands after the change, never before.
  assert.equal(new Date(utcOf("2027-03-14", 150, CHICAGO)).toISOString(), "2027-03-14T08:30:00.000Z");
});

test("only IANA names are zones", () => {
  assert.equal(isZone("America/Chicago"), true);
  assert.equal(isZone("UTC"), true);
  assert.equal(isZone("CST"), false);
  assert.equal(isZone("Mars/Olympus"), false);
  assert.equal(isZone(null), false);
});
