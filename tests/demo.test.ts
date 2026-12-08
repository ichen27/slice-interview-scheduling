// The demo shows what the app would really do: its emails are the app's own templates filled in,
// its times are labelled as the app labels them, its slots obey the rules the app matches by,
// and Alex's place in the pipeline uses the app's own words for each state.
import assert from "node:assert/strict";
import { test } from "node:test";
import { ALEX_AT_STEP, CANDIDATE, DEMO_ZONE, OTHERS, PLAN, REF, demoStory, longLabel, shortLabel } from "../app/parts/demo.ts";
import { findSlots } from "../server/matching.ts";
import { STATES } from "../server/records.ts";
import { DEFAULTS } from "../server/settings.ts";
import { DEFAULT_TEMPLATES, render } from "../server/templates.ts";
import { longLabel as appLong, shortLabel as appShort, localOf } from "../server/time.ts";

// A winter day, a summer day, a Sunday and a day just before the clocks change.
const DAYS = ["2026-12-08T15:00:00Z", "2027-07-14T15:00:00Z", "2026-12-13T23:00:00Z", "2027-03-05T18:00:00Z"].map(Date.parse);

test("the demo's emails are the app's own templates, filled in", () => {
  for (const now of DAYS) {
    const story = demoStory(now);
    for (const kind of ["outreach", "offer", "confirmation"] as const)
      assert.deepEqual(story.emails[kind], render(DEFAULT_TEMPLATES[kind], story.fields, REF), kind);
  }
});

test("the demo labels times exactly as the app does", () => {
  for (const now of DAYS) {
    const story = demoStory(now);
    for (const slot of story.slots) {
      assert.equal(shortLabel(slot.start), appShort(slot.start, DEMO_ZONE));
      assert.equal(longLabel(slot.start), appLong(slot.start, DEMO_ZONE));
    }
  }
});

test("the story is set in the week after today, on Wednesday and Thursday afternoons in Chicago", () => {
  for (const now of DAYS) {
    const story = demoStory(now);
    const wed = localOf(story.wednesday, DEMO_ZONE);
    const thu = localOf(story.thursday, DEMO_ZONE);
    assert.equal(new Date(`${wed.date}T00:00:00Z`).getUTCDay(), 3);
    assert.equal(new Date(`${thu.date}T00:00:00Z`).getUTCDay(), 4);
    assert.equal(wed.minutes, 12 * 60);
    const daysAhead = (story.wednesday - now) / 86_400_000;
    assert.ok(daysAhead > 2 && daysAhead < 10, `${daysAhead} days ahead`);
  }
});

test("the demo offers the three slots the app's own matching would pick, with its reasons", () => {
  for (const now of DAYS) {
    const story = demoStory(now);
    // Jordan and Sam work 9 AM to 5 PM, Monday to Friday, in Chicago.
    const panel = PLAN.panel.map((who, id) => ({
      id,
      zone: DEMO_ZONE,
      workStart: 9 * 60,
      workEnd: 17 * 60,
      workDays: [0, 1, 2, 3, 4],
      busy: story.busy.filter((each) => each.who === who),
      interviews: [],
    }));
    const windows = story.windows.map((window, from) => ({
      from,
      kind: window.kind,
      strength: window.strength,
      start: new Date(window.start).toISOString(),
      end: new Date(window.end).toISOString(),
      openEnd: false,
      evidence: window.evidence,
      confidence: window.confidence,
      flags: window.flags,
    }));
    const found = findSlots({ windows, zone: DEMO_ZONE, minutes: PLAN.minutes, panel, now, settings: DEFAULTS });
    assert.deepEqual(
      story.slots.map((slot) => [slot.start, slot.reason]),
      found.slots.map((slot) => [slot.start, slot.reason]),
    );
  }
});

test("every slot the demo offers fits Alex's windows and misses every busy time on the panel", () => {
  for (const now of DAYS) {
    const story = demoStory(now);
    assert.equal(story.slots.length, 3);
    for (const slot of story.slots) {
      assert.equal(slot.end - slot.start, PLAN.minutes * 60_000);
      assert.ok(story.windows.some((window) => window.kind === "can" && window.start <= slot.start && slot.end <= window.end), slot.label);
      for (const busy of story.busy) assert.ok(slot.end <= busy.start || busy.end <= slot.start, `${slot.label} against ${busy.who} ${busy.label}`);
    }
    assert.equal(story.picked, story.slots[1]);
    assert.match(story.replies.pick, /Option 2/);
  }
});

test("Alex's place in the pipeline uses the app's own words for each state", () => {
  for (const step of ALEX_AT_STEP) {
    assert.equal(step.stateLabel, STATES[step.state].label);
    assert.equal(step.next, STATES[step.state].next);
  }
  for (const other of OTHERS) assert.equal(other.stateLabel, STATES[other.state].label);
});

test("nobody in the demo is a real address", () => {
  assert.match(CANDIDATE.email, /@example\.com$/);
  const story = JSON.stringify(demoStory(DAYS[0]));
  for (const address of story.match(/[\w.+-]+@[\w.-]+\.\w+/g) ?? []) assert.match(address, /@example\.com$/);
});
