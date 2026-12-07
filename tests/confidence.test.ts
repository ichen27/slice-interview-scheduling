// The confidence rules (PRD C3): each penalty, the lowest-window rule, the contradiction rule
// and the two lines that decide the route. No database and no network.
import assert from "node:assert/strict";
import { test } from "node:test";
import { applyConfidence, contradicts, routeFor } from "../server/confidence.ts";
import type { Window } from "../server/normalize.ts";
import { DEFAULTS, settingProblem, withSaved } from "../server/settings.ts";

const window = (over: Partial<Window> = {}): Window => ({
  kind: "can",
  strength: "hard",
  start: "2026-12-08T18:00:00Z",
  end: "2026-12-08T23:00:00Z",
  openEnd: false,
  evidence: "Tuesday afternoon",
  confidence: 0.9,
  flags: [],
  from: 0,
  ...over,
});
const score = (windows: Window[], zoneSource: "stated" | "inferred" | "coordinator" = "stated", minutes = 45) =>
  applyConfidence(windows, { zoneSource, minutes, settings: DEFAULTS });

test("a stated zone and a clear time leave the assistant's confidence as it was", () => {
  const scored = score([window()]);
  assert.equal(scored.confidence, 0.9);
  assert.deepEqual(scored.reasons, []);
  assert.deepEqual(scored.notes, []);
  assert.equal(routeFor(scored.confidence, scored.reasons, DEFAULTS), "draft");
});

test("a zone that was inferred lowers confidence by 0.15", () => {
  const scored = score([window()], "inferred");
  assert.equal(scored.confidence, 0.75);
  assert.deepEqual(scored.notes, ["The time zone was inferred, not stated."]);
  // A zone a coordinator set is as good as one the candidate stated.
  assert.equal(score([window()], "coordinator").confidence, 0.9);
});

test("no am or pm lowers confidence by 0.20", () => {
  const scored = score([window({ flags: ["no_meridiem"] })]);
  assert.equal(scored.confidence, 0.7);
  assert.equal(routeFor(scored.confidence, scored.reasons, DEFAULTS), "review");
});

test("a relative phrase with two plausible readings lowers confidence by 0.20", () => {
  assert.equal(score([window({ flags: ["two_readings"] })]).confidence, 0.7);
});

test("C3-10: an inferred zone and no am or pm together fall below the low-confidence line", () => {
  const scored = score([window({ flags: ["no_meridiem"] })], "inferred");
  assert.equal(scored.confidence, 0.55);
  assert.equal(routeFor(scored.confidence, scored.reasons, DEFAULTS), "low_confidence");
});

test("a window shorter than the interview is set to 0 and flagged", () => {
  const scored = score([window({ end: "2026-12-08T18:20:00Z" })]);
  assert.equal(scored.confidence, 0);
  assert.ok(scored.windows[0].flags.includes("shorter_than_interview"));
  assert.deepEqual(scored.reasons, ["A window is shorter than the interview."]);
  // An open-ended window ("after 3pm") is measured by when an interview may start, so it is not short.
  const open = score([window({ start: "2026-12-08T23:30:00Z", end: "2026-12-09T00:00:00Z", openEnd: true })]);
  assert.equal(open.confidence, 0.9);
  // A "cannot" is never too short.
  assert.equal(score([window({ kind: "cannot", end: "2026-12-08T18:20:00Z" })]).confidence, 0.9);
});

test("the reply's confidence is the lowest of its windows", () => {
  const scored = score([window({ confidence: 0.95 }), window({ confidence: 0.62 }), window({ confidence: 0.99 })]);
  assert.equal(scored.confidence, 0.62);
  assert.equal(score([]).confidence, 0);
});

test("confidence never goes below 0 or picks up rounding noise", () => {
  const scored = score([window({ confidence: 0.3, flags: ["no_meridiem", "two_readings"] })], "inferred");
  assert.equal(scored.confidence, 0);
  assert.equal(score([window({ confidence: 0.9, flags: ["no_meridiem"] })]).windows[0].confidence, 0.7);
});

test("anything flagged sends the reply to review even when confidence is high", () => {
  assert.equal(routeFor(0.95, ["A window is shorter than the interview."], DEFAULTS), "review");
  assert.equal(routeFor(0.85, [], DEFAULTS), "draft");
  assert.equal(routeFor(0.84, [], DEFAULTS), "review");
  assert.equal(routeFor(0.6, [], DEFAULTS), "review");
  assert.equal(routeFor(0.59, [], DEFAULTS), "low_confidence");
});

test("the contradiction rule: a time that now works was ruled out before, or the other way round", () => {
  const away = window({ kind: "cannot", start: "2026-12-07T06:00:00Z", end: "2026-12-14T06:00:00Z" });
  const tuesday = window();
  assert.equal(contradicts([tuesday], [away]), true);
  assert.equal(contradicts([away], [tuesday]), true);
  // A preference that is later ruled out is a change of mind, not a contradiction.
  assert.equal(contradicts([away], [window({ strength: "soft" })]), false);
  // Times that only partly overlap can both be true.
  const morning = window({ kind: "cannot", start: "2026-12-08T14:00:00Z", end: "2026-12-08T19:00:00Z" });
  assert.equal(contradicts([tuesday], [morning]), false);
  assert.equal(contradicts([tuesday], []), false);
});

test("an admin's saved settings are laid over the defaults, and a value out of range is ignored", () => {
  assert.equal(withSaved({ FOLLOWUP_AFTER_HOURS: 72 }).FOLLOWUP_AFTER_HOURS, 72);
  assert.equal(withSaved({ FOLLOWUP_AFTER_HOURS: 0 }).FOLLOWUP_AFTER_HOURS, 48);
  assert.equal(withSaved({ MAX_PANEL: 9 }).MAX_PANEL, 5);
  assert.equal(withSaved({ CONFIDENCE_REVIEW: 0.95 }).CONFIDENCE_REVIEW, 0.6);
  assert.match(settingProblem("MAX_FOLLOWUPS", 2.5) ?? "", /whole number/);
  assert.equal(settingProblem("CONFIDENCE_OK", 0.9), null);
  assert.match(settingProblem("MAX_PANEL", 3) ?? "", /cannot be changed|not a setting/);
});
