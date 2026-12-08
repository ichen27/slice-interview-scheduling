// The demo: one made-up candidate's interview, from the outreach email to the booking, and a
// made-up pipeline around it. Nothing here is read from or written to the server; the demo
// screen draws it all from this file. Every person is invented and every address is at
// example.com. Tested in tests/demo.test.ts, which checks the emails against the app's own
// templates and the times against its own labels and rules.

export const DEMO_ZONE = "America/Chicago";
const ZONE_SHORT = "CT";

export const PLAN = {
  role: "Analyst",
  stage: "first-round",
  minutes: 45,
  format: "video",
  panel: ["Jordan Ellis", "Sam Okafor"],
  coordinatorName: "Maya Chen",
};

export const CANDIDATE = { name: "Alex Rivera", firstName: "Alex", email: "alex.rivera@example.com" };
export const REF = "SCH-4821";

const DAY = 86_400_000;
const DAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const DAYS_LONG = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const MONTHS_LONG = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];

/** The parts of a moment as a clock in Chicago shows it. */
function inZone(utc: number) {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat("en-US", {
      timeZone: DEMO_ZONE,
      year: "numeric",
      month: "numeric",
      day: "numeric",
      hour: "numeric",
      minute: "2-digit",
      hourCycle: "h23",
      weekday: "short",
    })
      .formatToParts(new Date(utc))
      .map((part) => [part.type, part.value]),
  );
  return {
    year: Number(parts.year),
    month: Number(parts.month),
    day: Number(parts.day),
    minutes: Number(parts.hour) * 60 + Number(parts.minute),
    weekday: DAYS.indexOf(parts.weekday),
  };
}

const clock = (minutes: number) => {
  const hour = Math.floor(minutes / 60);
  return `${((hour + 11) % 12) + 1}:${String(minutes % 60).padStart(2, "0")} ${hour < 12 ? "AM" : "PM"}`;
};

/** The UTC offset in Chicago at a moment, as "UTC-06:00". */
function offsetText(utc: number) {
  const local = inZone(utc);
  const asUtc = Date.UTC(local.year, local.month - 1, local.day, Math.floor(local.minutes / 60), local.minutes % 60);
  const minutes = Math.round((asUtc - Math.floor(utc / 60_000) * 60_000) / 60_000);
  const sign = minutes < 0 ? "-" : "+";
  const whole = Math.abs(minutes);
  return `UTC${sign}${String(Math.floor(whole / 60)).padStart(2, "0")}:${String(whole % 60).padStart(2, "0")}`;
}

/** "Wed Dec 16, 3:00 PM CT", as the app labels a slot. */
export function shortLabel(utc: number): string {
  const local = inZone(utc);
  return `${DAYS[local.weekday]} ${MONTHS[local.month - 1]} ${local.day}, ${clock(local.minutes)} ${ZONE_SHORT}`;
}

/** "Thursday, December 17, 2:00 PM CT (UTC-06:00)", as an email says it. */
export function longLabel(utc: number): string {
  const local = inZone(utc);
  return `${DAYS_LONG[local.weekday]}, ${MONTHS_LONG[local.month - 1]} ${local.day}, ${clock(local.minutes)} ${ZONE_SHORT} (${offsetText(utc)})`;
}

/** The moment a Chicago clock shows `minutes` past midnight on the day that holds `noonUtc`. */
function at(noonUtc: number, minutes: number): number {
  const local = inZone(noonUtc);
  const guess = Date.UTC(local.year, local.month - 1, local.day, Math.floor(minutes / 60), minutes % 60);
  // Chicago is behind UTC, so the clock's time is later in UTC by its offset.
  const offset = inZone(guess).minutes - minutes;
  return guess - (offset > 12 * 60 ? offset - 24 * 60 : offset < -12 * 60 ? offset + 24 * 60 : offset) * 60_000;
}

const listed = (names: readonly string[]) => (names.length <= 1 ? (names[0] ?? "") : `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}`);
const h = (hours: number) => hours * 60;

export interface DemoWindow {
  id: string;
  kind: "can" | "cannot";
  strength: "hard" | "soft";
  label: string;
  evidence: string;
  confidence: number;
  flags: string[];
  start: number;
  end: number;
}

/**
 * The whole story for the week after the one `now` falls in: Alex replies about next Wednesday
 * and Thursday, the panel's busy times that week, the three slots the app offers, and the email
 * at each step.
 */
export function demoStory(now: number) {
  // Noon in Chicago on next week's Wednesday and Thursday.
  const toNextMonday = (1 - inZone(now).weekday + 7) % 7 || 7;
  // A day's length changes when the clocks do, so each day is set back to noon on its own.
  const wednesday = at(at(now, h(12)) + (toNextMonday + 2) * DAY, h(12));
  const thursday = at(wednesday + DAY, h(12));
  const wed = inZone(wednesday);

  const windows: DemoWindow[] = [
    {
      id: "w1",
      kind: "can",
      strength: "hard",
      label: `Wed ${MONTHS[wed.month - 1]} ${wed.day}, 12:00 PM – 5:00 PM ${ZONE_SHORT}`,
      evidence: "Wednesday or Thursday afternoon next week both work for me",
      confidence: 0.95,
      flags: [],
      start: at(wednesday, h(12)),
      end: at(wednesday, h(17)),
    },
    {
      id: "w2",
      kind: "can",
      strength: "hard",
      label: `${shortLabel(thursday).split(",")[0]}, 1:00 PM – 5:00 PM ${ZONE_SHORT}`,
      evidence: "though not before 1 on Thursday",
      confidence: 0.9,
      flags: [],
      start: at(thursday, h(13)),
      end: at(thursday, h(17)),
    },
  ];

  const busy = [
    { who: "Jordan Ellis", start: at(wednesday, h(12)), end: at(wednesday, h(14.5)) },
    { who: "Sam Okafor", start: at(wednesday, h(16)), end: at(wednesday, h(17)) },
    { who: "Sam Okafor", start: at(thursday, h(13)), end: at(thursday, h(13.5)) },
    { who: "Jordan Ellis", start: at(thursday, h(16.5)), end: at(thursday, h(17)) },
  ].map((each) => ({ ...each, label: `${shortLabel(each.start).split(",")[0]}, ${clock(inZone(each.start).minutes)} – ${clock(inZone(each.end).minutes)}` }));

  // The three the app's own matching picks for these windows and busy times (tests/demo.test.ts
  // runs it): the earliest time each day, then the next earliest that does not overlap.
  const slots = [
    { start: at(wednesday, h(15)), reason: "Within Wed afternoon; both interviewers free" },
    { start: at(thursday, h(14)), reason: "Within Thu afternoon; both interviewers free" },
    { start: at(thursday, h(15)), reason: "Within Thu afternoon; both interviewers free" },
  ].map((slot) => ({ ...slot, end: slot.start + PLAN.minutes * 60_000, label: shortLabel(slot.start) }));
  const picked = slots[1];

  const fields = {
    candidateName: CANDIDATE.name,
    candidateFirstName: CANDIDATE.firstName,
    role: PLAN.role,
    stage: PLAN.stage,
    minutes: String(PLAN.minutes),
    format: PLAN.format,
    panel: listed(PLAN.panel),
    coordinatorName: PLAN.coordinatorName,
    slots: slots.map((slot, index) => `${index + 1}. ${longLabel(slot.start)}`).join("\n"),
    slot: longLabel(picked.start),
  };

  const email = (subject: string, body: string) => ({ subject, body: `${body.trim()}\n\nRef ${REF}` });
  const emails = {
    outreach: email(
      `Interview for ${fields.role}: finding a time`,
      `Hi ${fields.candidateFirstName},

We would like to invite you to a ${fields.stage} interview for the ${fields.role} role. It is a ${fields.minutes}-minute ${fields.format} interview with ${fields.panel}.

Could you reply with a few days and times that work for you over the next two weeks, and the time zone you are in?

Thank you,
${fields.coordinatorName}`,
    ),
    offer: email(
      `Re: Interview for ${fields.role}: times to choose from`,
      `Hi ${fields.candidateFirstName},

Thank you for your reply. Here are the times we can offer for your ${fields.minutes}-minute ${fields.format} interview:

${fields.slots}

Reply with the number of the one that suits you, and I will send the invitation. If none of them work, tell me which other times do.

Thank you,
${fields.coordinatorName}`,
    ),
    confirmation: email(
      `Re: Interview for ${fields.role}: confirmed`,
      `Hi ${fields.candidateFirstName},

Your ${fields.stage} interview for the ${fields.role} role is confirmed:

${fields.slot}

It is a ${fields.minutes}-minute ${fields.format} interview with ${fields.panel}. A calendar invitation is on its way.

Thank you,
${fields.coordinatorName}`,
    ),
  };

  const replies = {
    times: `Hi Maya,

Thanks for reaching out, I'd love to interview! Wednesday or Thursday afternoon next week both work for me, though not before 1 on Thursday because of a lab. I'm in Chicago.

Best,
Alex`,
    pick: `Hi Maya,

Option 2 works great. See you Thursday!

Alex`,
  };

  return { fields, windows, busy, slots, picked, emails, replies, wednesday, thursday };
}

/** The made-up pipeline around Alex: one candidate in each state worth seeing. */
export const OTHERS = [
  {
    name: "Jamie Park",
    role: "Analyst",
    stage: "first-round",
    state: "needs_review",
    stateLabel: "Needs review",
    waiting: "Today",
    next: "Jamie wrote \"any morning works\" with no time zone, so a person checks it before anything is sent.",
  },
  {
    name: "Taylor Brooks",
    role: "Associate",
    stage: "second-round",
    state: "offer_sent",
    stateLabel: "Offer sent",
    waiting: "1 day",
    next: "Three slots were sent. Waiting for Taylor to pick one.",
  },
  {
    name: "Morgan Lee",
    role: "Analyst",
    stage: "first-round",
    state: "stalled",
    stateLabel: "Stalled",
    waiting: "9 days",
    next: "No reply after two follow-ups, so the app stopped and a person takes it from here.",
  },
  {
    name: "Dana Kim",
    role: "Associate",
    stage: "first-round",
    state: "booked",
    stateLabel: "Booked",
    waiting: "",
    next: "On the calendar. Nothing to do.",
  },
];

/** Where Alex's row stands at each step of the story, as the pipeline would show it. */
export const ALEX_AT_STEP = [
  { state: "needs_outreach", stateLabel: "Needs outreach", next: "Approve the outreach email on the Review page." },
  { state: "offer_drafted", stateLabel: "Offer drafted", next: "Approve the slot offer on the Review page." },
  { state: "offer_drafted", stateLabel: "Offer drafted", next: "Approve the slot offer on the Review page." },
  { state: "awaiting_confirmation", stateLabel: "Pick to confirm", next: "Confirm the booking on the Review page." },
  { state: "booked", stateLabel: "Booked", next: "Nothing to do. Close the thread after the interview." },
];
