// What the screens read and change outside the review queue (PRD C1 and C2): candidates and
// possible duplicates, interviewers, interview plans, the pipeline, one thread with its
// analysis, one candidate's history, follow-ups, and closing, pausing, cancelling and
// rescheduling. The read operations are the same ones the assistant's read tools use (C1-10).
import { need, needRead } from "./access.ts";
import { type Ctx, Refused, type Statement, all, at, first, logged, parse, referenceFrom, statement, text } from "./db.ts";
import { tidy } from "./helper.ts";
import { settle, shownWindow } from "./review.ts";
import { DAY, HOUR, minutesOf } from "./settings.ts";
import {
  type Interviewer,
  type Thread,
  THREAD,
  currentWindows,
  draftEmail,
  isPaused,
  loadPanel,
  loadThread,
  planOffer,
  reviewItem,
  withdrawOffers,
} from "./threads.ts";
import { WEEKDAYS, isDate, isZone, longLabel, shortLabel, utcOf } from "./time.ts";

const marks = (count: number) => Array.from({ length: count }, () => "?").join(", ");
const object = (body: unknown): Record<string, unknown> =>
  body && typeof body === "object" && !Array.isArray(body) ? (body as Record<string, unknown>) : {};
/** An email address, lower-cased. Checked for shape only: the app never sends mail itself. */
function address(value: unknown, field = "email"): string {
  const read = text(value, field, 320).toLowerCase();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(read)) throw new Refused(400, `"${field}" is an email address, such as alex@example.com.`);
  return read;
}
const only = (body: Record<string, unknown>, ...fields: string[]) => {
  for (const key of Object.keys(body)) if (!fields.includes(key)) throw new Refused(400, `"${key.slice(0, 40)}" is not a field here.`);
};

// ---- Candidates and possible duplicates (C1-01, C1-03) ----

interface Candidate {
  id: string;
  name: string;
  email: string;
  aliases: string;
  role: string;
  zone: string | null;
  zone_source: string | null;
  created_at: string;
}

/** The candidate who writes from this address, as their main one or another they use. */
const byAddress = (ctx: Ctx, email: string) =>
  first<Candidate>(
    ctx.db,
    "SELECT * FROM candidates WHERE email = ? OR EXISTS (SELECT 1 FROM json_each(candidates.aliases) WHERE json_each.value = ?) LIMIT 1",
    email,
    email,
  );
const zoneOf = (value: unknown): string | null => {
  const zone = value === undefined || value === null || value === "" ? null : value;
  if (zone !== null && !isZone(zone)) throw new Refused(400, 'Choose a time zone such as "America/Chicago", or leave it empty.');
  return zone;
};

/** The candidates on record, for choosing one. Permission: read. */
export async function candidates(ctx: Ctx) {
  needRead(ctx);
  const rows = await all<Candidate>(ctx.db, "SELECT * FROM candidates ORDER BY name COLLATE NOCASE, id LIMIT 1000");
  return {
    candidates: rows.map((row) => ({ id: row.id, name: row.name, email: row.email, role: row.role, zone: row.zone, zoneSource: row.zone_source })),
  };
}

/**
 * Adds a candidate. A second record with the same address, or with the same name and role, is
 * not added: it is held as a possible duplicate for an admin, and the record already there is
 * named so the coordinator can use it. Permission: review.
 */
export async function addCandidate(ctx: Ctx, body: unknown) {
  need(ctx, "review");
  const sent = object(body);
  only(sent, "name", "email", "role", "zone");
  const name = text(sent.name, "name", 120);
  const email = address(sent.email);
  const role = text(sent.role, "role", 120);
  const zone = zoneOf(sent.zone);
  const { db } = ctx;
  const time = at(ctx.now);
  const sameAddress = await byAddress(ctx, email);
  const sameName = sameAddress
    ? null
    : await first<Candidate>(db, "SELECT * FROM candidates WHERE name = ? COLLATE NOCASE AND role = ? COLLATE NOCASE LIMIT 1", name, role);
  const existing = sameAddress ?? sameName;
  if (existing) {
    const reason = sameAddress ? "same_email" : "same_name_and_role";
    await db.batch([
      statement(
        db,
        "INSERT INTO duplicates (id, candidate_id, name, email, role, reason, created_at, created_by) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
        ctx.newId(),
        existing.id,
        name,
        email,
        role,
        reason,
        time,
        ctx.me.id,
      ),
      ...logged(ctx, "possible_duplicate", null, { candidateId: existing.id, reason }),
    ]);
    return {
      result: "possible_duplicate" as const,
      reason,
      candidateId: existing.id,
      message: sameAddress
        ? `${existing.name} is already on record with that address, so nobody was added. An admin will see it as a possible duplicate.`
        : `A candidate named ${existing.name} is already on record for ${existing.role}, so nobody was added. An admin will decide whether they are the same person.`,
    };
  }
  const id = ctx.newId();
  await db.batch([
    statement(
      db,
      "INSERT INTO candidates (id, name, email, role, zone, zone_source, created_at, created_by) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
      id,
      name,
      email,
      role,
      zone,
      zone ? "coordinator" : null,
      time,
      ctx.me.id,
    ),
    ...logged(ctx, "candidate_added", null, { candidateId: id }),
  ]);
  return { result: "added" as const, candidateId: id };
}

/** A coordinator sets a candidate's time zone, or records another address they write from. Permission: review. */
export async function changeCandidate(ctx: Ctx, id: string, body: unknown) {
  need(ctx, "review");
  const sent = object(body);
  only(sent, "zone", "alias");
  const candidate = await first<Candidate>(ctx.db, "SELECT * FROM candidates WHERE id = ?", id);
  if (!candidate) throw new Refused(404, "There is no such candidate.");
  const statements: Statement[] = [];
  if (sent.zone !== undefined) {
    if (!isZone(sent.zone)) throw new Refused(400, 'Choose a time zone such as "America/Chicago".');
    statements.push(statement(ctx.db, "UPDATE candidates SET zone = ?, zone_source = 'coordinator' WHERE id = ?", sent.zone, id));
  }
  if (sent.alias !== undefined) {
    const alias = address(sent.alias, "alias");
    const aliases = parse<string[]>(candidate.aliases, []);
    const taken = await first<{ id: string }>(ctx.db, "SELECT id FROM candidates WHERE email = ? AND id != ?", alias, id);
    if (taken) throw new Refused(409, "That address belongs to another candidate on record.");
    if (aliases.length >= 5) throw new Refused(409, "A candidate can have up to 5 other addresses.");
    if (alias !== candidate.email && !aliases.includes(alias))
      statements.push(statement(ctx.db, "UPDATE candidates SET aliases = ? WHERE id = ?", JSON.stringify([...aliases, alias]), id));
  }
  if (statements.length === 0) throw new Refused(400, 'Send "zone" or "alias".');
  await ctx.db.batch([...statements, ...logged(ctx, "candidate_changed", null, { candidateId: id, fields: Object.keys(sent) })]);
  return { result: "saved" };
}

/** One candidate's history: their plans, where each stands, and their bookings. Permission: read. */
export async function candidateHistory(ctx: Ctx, input: Record<string, unknown>) {
  needRead(ctx);
  only(input, "candidateId", "email");
  const byId = typeof input.candidateId === "string" && input.candidateId;
  const byEmail = typeof input.email === "string" && input.email.trim().toLowerCase();
  if (!byId === !byEmail) throw new Refused(400, 'Give "candidateId" or "email", one of them.');
  const candidate = await first<Candidate>(ctx.db, byId ? "SELECT * FROM candidates WHERE id = ?" : "SELECT * FROM candidates WHERE email = ?", byId || byEmail);
  if (!candidate) throw new Refused(404, "There is no such candidate.");
  const threads = await all<Thread>(ctx.db, `${THREAD} WHERE t.candidate_id = ? ORDER BY t.created_at DESC, t.id LIMIT 50`, candidate.id);
  const bookings = await all<{ thread_id: string; start: string; end: string; status: string; approved_name: string | null }>(
    ctx.db,
    "SELECT b.thread_id, b.start, b.end, b.status, b.approved_name FROM bookings b JOIN threads t ON t.id = b.thread_id WHERE t.candidate_id = ? ORDER BY b.start DESC LIMIT 50",
    candidate.id,
  );
  const replies = await all<{ thread_id: string; count: number }>(
    ctx.db,
    "SELECT m.thread_id, COUNT(*) AS count FROM messages m JOIN threads t ON t.id = m.thread_id WHERE t.candidate_id = ? AND m.direction = 'received' GROUP BY m.thread_id",
    candidate.id,
  );
  return {
    candidate: {
      id: candidate.id,
      name: candidate.name,
      email: candidate.email,
      role: candidate.role,
      zone: candidate.zone,
      zoneSource: candidate.zone_source,
      otherAddresses: parse<string[]>(candidate.aliases, []),
      addedAt: candidate.created_at,
    },
    threads: threads.map((thread) => ({
      threadId: thread.id,
      threadRef: thread.ref,
      role: thread.role,
      stage: thread.stage,
      state: stateOf(thread, ctx.now),
      startedAt: thread.created_at,
      replies: replies.find((each) => each.thread_id === thread.id)?.count ?? 0,
      bookings: bookings
        .filter((booking) => booking.thread_id === thread.id)
        .map((booking) => ({
          startUtc: booking.start,
          endUtc: booking.end,
          label: longLabel(Date.parse(booking.start), candidate.zone ?? "UTC"),
          status: booking.status,
          approvedBy: booking.approved_name,
        })),
    })),
  };
}

// ---- Interviewers (C1-06) ----

/** Minutes after midnight as a form's time field takes it: "08:30". */
const fieldTime = (minutes: number): string => `${String(Math.floor(minutes / 60)).padStart(2, "0")}:${String(minutes % 60).padStart(2, "0")}`;
const shownInterviewer = (person: Interviewer, ctx: Ctx) => ({
  id: person.id,
  name: person.name,
  email: person.email,
  zone: person.zone,
  workStart: fieldTime(person.work_start),
  workEnd: fieldTime(person.work_end),
  workDays: parse<number[]>(person.work_days, []).map((day) => WEEKDAYS[day]),
  calendar: person.calendar,
  active: person.active === 1,
  busyFiledAt: person.busy_at,
  busyOld: !person.busy_at || Date.parse(person.busy_at) < ctx.now - ctx.settings.BUSY_MAX_AGE_MINUTES * 60_000,
});

/** The interviewers, with how fresh each one's busy times are. Permission: read. */
export async function interviewers(ctx: Ctx) {
  needRead(ctx);
  const rows = await all<Interviewer>(ctx.db, "SELECT * FROM interviewers ORDER BY active DESC, name COLLATE NOCASE, id");
  return { interviewers: rows.map((person) => shownInterviewer(person, ctx)), busyMaxAgeMinutes: ctx.settings.BUSY_MAX_AGE_MINUTES };
}

/** Adds an interviewer, or changes one: working hours, zone, and which calendar is theirs. Permission: review. */
export async function saveInterviewer(ctx: Ctx, id: string | null, body: unknown) {
  need(ctx, "review");
  const sent = object(body);
  only(sent, "name", "email", "zone", "workStart", "workEnd", "workDays", "calendar", "active");
  const name = text(sent.name, "name", 120);
  const email = address(sent.email);
  if (!isZone(sent.zone)) throw new Refused(400, 'Choose a time zone such as "America/New_York".');
  const start = minutesOf(sent.workStart);
  const end = minutesOf(sent.workEnd);
  if (start === null || end === null || end <= start) throw new Refused(400, "Working hours need a start time before an end time, such as 09:00 to 17:00.");
  const days = Array.isArray(sent.workDays) ? [...new Set(sent.workDays.map((day) => WEEKDAYS.indexOf(day as "mon")))].sort() : [];
  if (days.length === 0 || days.includes(-1)) throw new Refused(400, "Choose at least one working day.");
  const calendar = sent.calendar === undefined || sent.calendar === null ? "" : text(sent.calendar, "calendar", 200, 0);
  const active = sent.active === false ? 0 : 1;
  const other = await first<{ id: string }>(ctx.db, "SELECT id FROM interviewers WHERE email = ? AND id != ?", email, id ?? "");
  if (other) throw new Refused(409, "An interviewer with that address is already here.");
  if (id) {
    const person = await first<{ id: string }>(ctx.db, "SELECT id FROM interviewers WHERE id = ?", id);
    if (!person) throw new Refused(404, "There is no such interviewer.");
    await ctx.db.batch([
      statement(
        ctx.db,
        "UPDATE interviewers SET name = ?, email = ?, zone = ?, work_start = ?, work_end = ?, work_days = ?, calendar = ?, active = ? WHERE id = ?",
        name,
        email,
        sent.zone,
        start,
        end,
        JSON.stringify(days),
        calendar,
        active,
        id,
      ),
      ...logged(ctx, "interviewer_changed", null, { interviewerId: id }),
    ]);
    return { result: "saved", interviewerId: id };
  }
  const made = ctx.newId();
  await ctx.db.batch([
    statement(
      ctx.db,
      "INSERT INTO interviewers (id, name, email, zone, work_start, work_end, work_days, calendar, active, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
      made,
      name,
      email,
      sent.zone,
      start,
      end,
      JSON.stringify(days),
      calendar,
      active,
      at(ctx.now),
    ),
    ...logged(ctx, "interviewer_added", null, { interviewerId: made }),
  ]);
  return { result: "added", interviewerId: made };
}

// ---- Interview plans and their threads (C1-02, C2-02) ----

/**
 * Sets up an interview: the plan, its thread, and the outreach email as a draft. Nothing is
 * sent: the draft waits on the review page, where a coordinator edits and approves it.
 * Permission: review.
 */
export async function addPlan(ctx: Ctx, body: unknown) {
  need(ctx, "review");
  const sent = object(body);
  only(sent, "candidateId", "role", "stage", "minutes", "format", "panel", "earliest", "latest", "video");
  const candidate = typeof sent.candidateId === "string" ? await first<Candidate>(ctx.db, "SELECT * FROM candidates WHERE id = ?", sent.candidateId) : null;
  if (!candidate) throw new Refused(404, "Choose a candidate who is on record.");
  const role = text(sent.role ?? candidate.role, "role", 120);
  return makePlan(ctx, candidate, role, await planFields(ctx, sent));
}

/** What an interview needs besides the candidate and role, checked: the fields one plan or a whole list share. */
async function planFields(ctx: Ctx, sent: Record<string, unknown>) {
  const { db, settings } = ctx;
  const stage = text(sent.stage, "stage", 80);
  const minutes = sent.minutes;
  if (!Number.isInteger(minutes) || (minutes as number) < 15 || (minutes as number) > 240 || (minutes as number) % 5 !== 0)
    throw new Refused(400, "The length is 15 to 240 minutes, in steps of 5.");
  if (sent.format !== "video" && sent.format !== "phone") throw new Refused(400, 'The format is "video" or "phone".');
  const panel = Array.isArray(sent.panel) ? [...new Set(sent.panel.filter((each): each is string => typeof each === "string"))] : [];
  if (panel.length < 1 || panel.length > settings.MAX_PANEL) throw new Refused(400, `Choose 1 to ${settings.MAX_PANEL} interviewers.`);
  const people = await all<Interviewer>(db, `SELECT * FROM interviewers WHERE active = 1 AND id IN (${marks(panel.length)})`, ...panel);
  if (people.length !== panel.length) throw new Refused(400, "One of the interviewers chosen is not on record, or is no longer active.");
  const day = (value: unknown, field: string) => {
    if (value === undefined || value === null || value === "") return null;
    if (!isDate(value)) throw new Refused(400, `"${field}" is a date, written as 2026-12-31.`);
    return value;
  };
  const earliest = day(sent.earliest, "earliest");
  const latest = day(sent.latest, "latest");
  if (earliest && latest && latest < earliest) throw new Refused(400, "The latest date is before the earliest date.");
  const video = sent.video === undefined || sent.video === null ? "" : text(sent.video, "video", 300, 0);
  return { stage, minutes: minutes as number, format: sent.format as "video" | "phone", panel, people, earliest, latest, video };
}

/** Makes one plan with its thread and its outreach draft. The caller has checked permission and the fields. */
async function makePlan(ctx: Ctx, candidate: Candidate, role: string, fields: Awaited<ReturnType<typeof planFields>>) {
  const { db } = ctx;
  const { stage, minutes, format, panel, people, earliest, latest, video } = fields;
  const open = await first<{ id: string }>(db, "SELECT id FROM plans WHERE candidate_id = ? AND stage = ? COLLATE NOCASE AND status = 'open'", candidate.id, stage);
  if (open) throw new Refused(409, `${candidate.name} already has an open ${stage} interview. Close that one first, or name another stage.`);

  const planId = ctx.newId();
  // The reference code comes from the thread's ID. On the rare clash, another ID is tried.
  let threadId = ctx.newId();
  for (let tries = 0; tries < 4; tries++) {
    if (!(await first<{ id: string }>(db, "SELECT id FROM threads WHERE ref = ?", referenceFrom(threadId)))) break;
    threadId = ctx.newId();
  }
  const time = at(ctx.now);
  const ordered = panel.flatMap((id) => people.filter((person) => person.id === id));
  const thread: Thread = {
    id: threadId,
    ref: referenceFrom(threadId),
    plan_id: planId,
    candidate_id: candidate.id,
    coordinator_id: ctx.me.id,
    coordinator_name: ctx.me.name,
    status: "open",
    state: "needs_outreach",
    paused_until: null,
    waiting_since: null,
    followups: 0,
    rounds: 0,
    last_action_at: null,
    created_at: time,
    role,
    stage,
    minutes,
    format,
    panel: JSON.stringify(panel),
    earliest,
    latest,
    video,
    candidate_name: candidate.name,
    email: candidate.email,
    aliases: candidate.aliases,
    zone: candidate.zone,
    zone_source: candidate.zone_source,
  };
  const draft = await draftEmail(ctx, thread, "outreach", ordered);
  await db.batch([
    statement(
      db,
      "INSERT INTO plans (id, candidate_id, role, stage, minutes, format, panel, earliest, latest, video, created_at, created_by) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
      planId,
      candidate.id,
      role,
      stage,
      minutes,
      format,
      thread.panel,
      earliest,
      latest,
      video,
      time,
      ctx.me.id,
    ),
    statement(
      db,
      "INSERT INTO threads (id, ref, plan_id, candidate_id, coordinator_id, coordinator_name, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)",
      threadId,
      thread.ref,
      planId,
      candidate.id,
      ctx.me.id,
      ctx.me.name,
      time,
    ),
    ...draft.statements,
    ...logged(ctx, "plan_created", threadId, { planId, draftId: draft.id }),
  ]);
  return { result: "created", threadId, threadRef: thread.ref, draftId: draft.id };
}

/** How many people one call may set up interviews for. */
const MOST_PEOPLE = 25;

interface SetUp {
  name: string;
  email: string;
  result: "created" | "already_open" | "possible_duplicate";
  candidateId?: string;
  threadId?: string;
  threadRef?: string;
  message?: string;
}

/**
 * Sets up the same interview for a list of people, for a member's AI: each person is found by
 * their address or added as a candidate, and gets a plan, a thread and an outreach draft. The
 * whole list is checked before anything is written. After that each person has their own
 * answer, so one who already has an open interview at this stage does not hold up the rest.
 * Nothing is sent: every draft waits on the review page. Permission: review.
 */
export async function setUpInterviews(ctx: Ctx, input: unknown) {
  need(ctx, "review");
  const sent = object(input);
  only(sent, "people", "role", "stage", "minutes", "format", "panel", "earliest", "latest", "video");
  const role = text(sent.role, "role", 120);
  const fields = await planFields(ctx, sent);
  const listed = Array.isArray(sent.people) ? sent.people : [];
  if (listed.length < 1 || listed.length > MOST_PEOPLE) throw new Refused(400, `"people" lists 1 to ${MOST_PEOPLE} people.`);
  const seen = new Set<string>();
  const people = listed.map((each, index) => {
    try {
      const person = object(each);
      only(person, "name", "email", "zone");
      const read = { name: text(person.name, "name", 120), email: address(person.email), zone: zoneOf(person.zone) };
      if (seen.has(read.email)) throw new Refused(400, `${read.email} is listed twice.`);
      seen.add(read.email);
      return read;
    } catch (error) {
      if (error instanceof Refused) throw new Refused(error.status, `Person ${index + 1}: ${error.message}`);
      throw error;
    }
  });

  const results: SetUp[] = [];
  for (const person of people) {
    const { name, email } = person;
    let candidate = await byAddress(ctx, email);
    if (!candidate) {
      const added = await addCandidate(ctx, { ...person, role });
      if (added.result === "possible_duplicate") {
        results.push({ name, email, result: "possible_duplicate", candidateId: added.candidateId, message: added.message });
        continue;
      }
      candidate = await first<Candidate>(ctx.db, "SELECT * FROM candidates WHERE id = ?", added.candidateId);
    }
    if (!candidate) throw new Error("A candidate just added could not be read back.");
    try {
      const made = await makePlan(ctx, candidate, role, fields);
      results.push({ name, email, result: "created", candidateId: candidate.id, threadId: made.threadId, threadRef: made.threadRef });
    } catch (error) {
      if (!(error instanceof Refused) || error.status !== 409) throw error;
      results.push({ name, email, result: "already_open", candidateId: candidate.id, message: error.message });
    }
  }
  const created = results.filter((each) => each.result === "created").length;
  return {
    results,
    created,
    skipped: results.length - created,
    next: created
      ? "Nothing has been sent. Each outreach email is a draft: a coordinator reads and approves it on the Review page, and it is then handed out by outbox_due."
      : "No interview was set up.",
  };
}

// ---- The pipeline (C2-01) ----

export const STATES: Record<string, { label: string; next: string }> = {
  needs_outreach: { label: "Needs outreach", next: "Approve the outreach email on the Review page." },
  waiting_reply: { label: "Waiting for reply", next: "Run the scheduling helper to check for a reply." },
  needs_review: { label: "Needs review", next: "Look at the reply on the Review page." },
  reply_drafted: { label: "Reply drafted", next: "Approve the reply on the Review page." },
  offer_drafted: { label: "Offer drafted", next: "Approve the slot offer on the Review page." },
  offer_sent: { label: "Offer sent", next: "Run the scheduling helper to check for the candidate's pick." },
  awaiting_confirmation: { label: "Pick to confirm", next: "Confirm the booking on the Review page." },
  booked: { label: "Booked", next: "Nothing to do. Close the thread after the interview." },
  stalled: { label: "Stalled", next: "A person takes it from here: follow up yourself, pause or close." },
  paused: { label: "Paused", next: "Resumes by itself on the date shown, or resume it now." },
  closed: { label: "Closed", next: "Nothing to do." },
};
/** Where a thread stands, as the screens name it: closed and paused come before its state. */
export const stateOf = (thread: Pick<Thread, "status" | "state" | "paused_until">, now: number): string =>
  thread.status !== "open" ? "closed" : isPaused(thread, now) ? "paused" : thread.state;

/** The pipeline: every thread with where it stands and how long it has waited. Permission: read. */
export async function pipeline(ctx: Ctx, query: URLSearchParams) {
  needRead(ctx);
  const { db, now } = ctx;
  await db.batch(tidy(ctx));
  const showClosed = query.get("status") === "closed";
  const rows = await all<Thread & { state_since: string | null }>(
    db,
    `SELECT x.*, (SELECT MAX(l.at) FROM log l WHERE l.thread_id = x.id) AS state_since FROM (${THREAD}) x
     WHERE x.status ${showClosed ? "!=" : "="} 'open' ORDER BY x.created_at DESC, x.id LIMIT 500`,
  );
  const everyone = rows.map((row) => {
    const state = stateOf(row, now);
    // Waiting is counted from when the candidate was last written to, else from the last change.
    const since = (state === "waiting_reply" || state === "offer_sent" ? row.waiting_since : null) ?? row.state_since ?? row.created_at;
    return {
      threadId: row.id,
      threadRef: row.ref,
      candidateId: row.candidate_id,
      candidateName: row.candidate_name,
      role: row.role,
      stage: row.stage,
      state,
      stateLabel: STATES[state]?.label ?? state,
      next: STATES[state]?.next ?? "",
      coordinatorId: row.coordinator_id,
      coordinatorName: row.coordinator_name,
      since,
      daysWaiting: Math.max(0, Math.floor((now - Date.parse(since)) / DAY)),
      pausedUntil: state === "paused" ? row.paused_until : null,
      followups: row.followups,
    };
  });
  const role = query.get("role");
  const status = query.get("status");
  const coordinator = query.get("coordinator");
  const threads = everyone.filter(
    (row) => (!role || row.role === role) && (!status || row.state === status) && (!coordinator || row.coordinatorId === coordinator),
  );
  const counts: Record<string, number> = {};
  for (const row of everyone) counts[row.state] = (counts[row.state] ?? 0) + 1;
  const coordinators = new Map(everyone.map((row) => [row.coordinatorId, row.coordinatorName]));
  return {
    threads,
    total: everyone.length,
    counts,
    roles: [...new Set(everyone.map((row) => row.role))].sort(),
    coordinators: [...coordinators].map(([id, name]) => ({ id, name })).sort((a, b) => (a.name < b.name ? -1 : 1)),
    states: Object.entries(STATES).map(([id, each]) => ({ id, label: each.label })),
  };
}

/** The pipeline as a member's AI reads it: the same threads, a page at a time. Permission: read. */
export async function pipelineRead(ctx: Ctx, input: unknown) {
  needRead(ctx);
  const sent = object(input);
  only(sent, "status", "role", "limit");
  const limit = sent.limit ?? ctx.settings.RUN_LIMIT_DEFAULT;
  if (!Number.isInteger(limit) || (limit as number) < 1 || (limit as number) > ctx.settings.RUN_LIMIT_MAX)
    throw new Refused(400, `"limit" is a whole number from 1 to ${ctx.settings.RUN_LIMIT_MAX}.`);
  const query = new URLSearchParams();
  if (sent.status !== undefined && sent.status !== null) {
    if (typeof sent.status !== "string" || (sent.status !== "closed" && !(sent.status in STATES)))
      throw new Refused(400, `"status" is one of: ${Object.keys(STATES).join(", ")}, closed.`);
    query.set("status", sent.status);
  }
  if (sent.role !== undefined && sent.role !== null) query.set("role", text(sent.role, "role", 120));
  const found = await pipeline(ctx, query);
  return {
    threads: found.threads.slice(0, limit as number).map(({ coordinatorId: _, ...thread }) => thread),
    remaining: Math.max(0, found.threads.length - (limit as number)),
    total: found.total,
    counts: found.counts,
  };
}

// ---- One thread with its analysis (C2-03) ----

/**
 * One thread: its plan, what was sent and received (IDs and times; never a received email's
 * text), each analysis with its windows beside the candidate's own words, the offers, the
 * booking, and its log. `brief` leaves out the log and the drafts' text, for the assistant's
 * read tool. Permission: read.
 */
export async function threadView(ctx: Ctx, id: string, brief = false) {
  needRead(ctx);
  const { db, now } = ctx;
  const thread = await loadThread(ctx, id);
  if (!thread) throw new Refused(404, "There is no such thread.");
  const zone = thread.zone ?? "UTC";
  const panelIds = parse<string[]>(thread.panel, []);
  const people = panelIds.length ? await all<Interviewer>(db, `SELECT * FROM interviewers WHERE id IN (${marks(panelIds.length)})`, ...panelIds) : [];
  const messages = await all<{ message_id: string; direction: string; kind: string; at: string }>(
    db,
    "SELECT message_id, direction, kind, at FROM messages WHERE thread_id = ? ORDER BY at, id LIMIT 200",
    id,
  );
  const analyses = await all<{
    id: string;
    message_id: string;
    class: string;
    zone: string | null;
    zone_source: string | null;
    confidence: number;
    needs_human: number;
    reasons: string;
    accepts_index: number | null;
    return_date: string | null;
    result: string;
    corrected_at: string | null;
    at: string;
  }>(db, "SELECT * FROM analyses WHERE thread_id = ? ORDER BY at DESC, id LIMIT 50", id);
  const windows = await all<{
    id: string;
    analysis_id: string;
    kind: "can" | "cannot";
    strength: "hard" | "soft";
    start: string;
    end: string;
    open_end: number;
    evidence: string | null;
    confidence: number;
    flags: string;
    current: number;
    source: string;
  }>(db, "SELECT * FROM windows WHERE thread_id = ? ORDER BY start, id LIMIT 300", id);
  const slots = await all<{ offer_id: string; round: number; status: string; hold_until: string; created_at: string; idx: number; start: string; reason: string; outcome: string }>(
    db,
    `SELECT o.id AS offer_id, o.round, o.status, o.hold_until, o.created_at, s.idx, s.start, s.reason, s.outcome
     FROM offers o JOIN offer_slots s ON s.offer_id = o.id WHERE o.thread_id = ? ORDER BY o.created_at DESC, o.id, s.idx LIMIT 120`,
    id,
  );
  const bookings = await all<{ id: string; start: string; end: string; status: string; event_id: string | null; approved_name: string | null; approved_at: string | null; version: number }>(
    db,
    "SELECT * FROM bookings WHERE thread_id = ? ORDER BY created_at DESC, id LIMIT 20",
    id,
  );
  const outbox = await all<{
    id: string;
    kind: string;
    recipient: string;
    subject: string;
    body: string;
    status: string;
    version: number;
    decided_name: string | null;
    created_at: string;
    sent_at: string | null;
    tries: number;
    fail_detail: string | null;
  }>(db, "SELECT * FROM outbox WHERE thread_id = ? ORDER BY created_at DESC, id LIMIT 60", id);
  const reviews = await all<{ id: string; reasons: string; status: string; version: number; created_at: string }>(
    db,
    "SELECT * FROM reviews WHERE thread_id = ? AND status = 'open' ORDER BY created_at, id",
    id,
  );
  const log = brief
    ? []
    : await all<{ at: string; actor_name: string; action: string; detail: string }>(
        db,
        "SELECT at, actor_name, action, detail FROM log WHERE thread_id = ? ORDER BY at DESC, id DESC LIMIT 80",
        id,
      );
  const shown = (window: (typeof windows)[number]) => ({
    id: window.id,
    ...shownWindow({ ...window, openEnd: window.open_end === 1, flags: parse<string[]>(window.flags, []), from: 0 }, thread.zone),
    current: window.current === 1,
    source: window.source,
  });
  const offerIds = [...new Set(slots.map((slot) => slot.offer_id))];
  const state = stateOf(thread, now);
  return {
    thread: {
      id: thread.id,
      ref: thread.ref,
      state,
      stateLabel: STATES[state]?.label ?? state,
      next: STATES[state]?.next ?? "",
      pausedUntil: state === "paused" ? thread.paused_until : null,
      waitingSince: thread.waiting_since,
      followups: thread.followups,
      maxFollowups: ctx.settings.MAX_FOLLOWUPS,
      offerRounds: thread.rounds,
      maxOfferRounds: ctx.settings.MAX_OFFER_ROUNDS,
      coordinatorName: thread.coordinator_name,
      startedAt: thread.created_at,
    },
    candidate: {
      id: thread.candidate_id,
      name: thread.candidate_name,
      email: thread.email,
      otherAddresses: parse<string[]>(thread.aliases, []),
      zone: thread.zone,
      zoneSource: thread.zone_source,
    },
    plan: {
      role: thread.role,
      stage: thread.stage,
      minutes: thread.minutes,
      format: thread.format,
      earliest: thread.earliest,
      latest: thread.latest,
      panel: panelIds.flatMap((each) => people.filter((person) => person.id === each)).map((person) => ({ id: person.id, name: person.name })),
    },
    messages: messages.map((message) => ({ messageId: message.message_id, direction: message.direction, kind: message.kind, at: message.at })),
    analyses: analyses.map((analysis) => ({
      id: analysis.id,
      messageId: analysis.message_id,
      class: analysis.class,
      zone: analysis.zone,
      zoneSource: analysis.zone_source,
      confidence: analysis.confidence,
      needsHuman: analysis.needs_human === 1,
      reasons: parse<string[]>(analysis.reasons, []),
      acceptsOfferIndex: analysis.accepts_index,
      returnDate: analysis.return_date,
      result: analysis.result,
      corrected: Boolean(analysis.corrected_at),
      at: analysis.at,
      windows: windows.filter((window) => window.analysis_id === analysis.id).map(shown),
    })),
    windows: windows.filter((window) => window.current === 1).map(shown),
    offers: offerIds.map((offerId) => {
      const mine = slots.filter((slot) => slot.offer_id === offerId);
      return {
        id: offerId,
        round: mine[0].round,
        status: mine[0].status,
        holdUntil: mine[0].hold_until,
        createdAt: mine[0].created_at,
        slots: mine.map((slot) => ({ index: slot.idx, startUtc: slot.start, label: shortLabel(Date.parse(slot.start), zone), reason: slot.reason, outcome: slot.outcome })),
      };
    }),
    bookings: bookings.map((booking) => ({
      id: booking.id,
      startUtc: booking.start,
      endUtc: booking.end,
      label: longLabel(Date.parse(booking.start), zone),
      status: booking.status,
      onCalendar: Boolean(booking.event_id),
      approvedBy: booking.approved_name,
      approvedAt: booking.approved_at,
    })),
    outbox: outbox.map((item) => ({
      id: item.id,
      kind: item.kind,
      status: item.status,
      version: item.version,
      createdAt: item.created_at,
      decidedBy: item.decided_name,
      sentAt: item.sent_at,
      tries: item.tries,
      failDetail: item.fail_detail,
      ...(brief || item.kind === "calendar_event" ? {} : { recipient: item.recipient, subject: item.subject, body: item.body }),
    })),
    reviews: reviews.map((review) => ({ id: `r_${review.id}`, reasons: parse<string[]>(review.reasons, []), version: review.version, createdAt: review.created_at })),
    log: log.map((line) => ({ at: line.at, by: line.actor_name, action: line.action, detail: parse<Record<string, unknown>>(line.detail, {}) })),
  };
}

// ---- Follow-ups and stalled threads (C2-08) ----

/** Who is due a follow-up, who has had the most allowed, and who is paused. Permission: read. */
export async function followUps(ctx: Ctx) {
  needRead(ctx);
  const { db, now, settings } = ctx;
  await db.batch(tidy(ctx));
  const rows = await all<Thread & { draft: string | null }>(
    db,
    `SELECT x.*, (SELECT o.status FROM outbox o WHERE o.thread_id = x.id AND o.kind = 'follow_up' AND o.status IN ('waiting', 'approved') LIMIT 1) AS draft
     FROM (${THREAD}) x WHERE x.status = 'open' AND (x.state IN ('waiting_reply', 'offer_sent', 'stalled') OR x.paused_until IS NOT NULL)
     ORDER BY x.waiting_since, x.id LIMIT 300`,
  );
  const quiet = now - settings.FOLLOWUP_AFTER_HOURS * HOUR;
  const row = (thread: (typeof rows)[number]) => ({
    threadId: thread.id,
    threadRef: thread.ref,
    candidateName: thread.candidate_name,
    role: thread.role,
    stage: thread.stage,
    state: stateOf(thread, now),
    waitingSince: thread.waiting_since,
    daysWaiting: thread.waiting_since ? Math.max(0, Math.floor((now - Date.parse(thread.waiting_since)) / DAY)) : 0,
    followups: thread.followups,
    pausedUntil: thread.paused_until,
    draft: thread.draft,
  });
  const active = rows.filter((thread) => !isPaused(thread, now));
  return {
    maxFollowups: settings.MAX_FOLLOWUPS,
    followupAfterHours: settings.FOLLOWUP_AFTER_HOURS,
    due: active.filter((thread) => thread.state !== "stalled" && thread.waiting_since !== null && Date.parse(thread.waiting_since) < quiet).map(row),
    waiting: active.filter((thread) => thread.state !== "stalled" && !(thread.waiting_since !== null && Date.parse(thread.waiting_since) < quiet)).map(row),
    stalled: active.filter((thread) => thread.state === "stalled").map(row),
    paused: rows.filter((thread) => isPaused(thread, now)).map(row),
  };
}

// ---- Closing, pausing, finding slots again, cancelling and rescheduling ----

async function openThread(ctx: Ctx, id: string): Promise<Thread> {
  const thread = await loadThread(ctx, id);
  if (!thread) throw new Refused(404, "There is no such thread.");
  if (thread.status !== "open") throw new Refused(409, "This thread is closed.");
  return thread;
}

/** Closes a thread: nothing more is drafted or sent for it. A booking already made stays. Permission: review. */
export async function closeThread(ctx: Ctx, id: string) {
  need(ctx, "review");
  const thread = await openThread(ctx, id);
  const { db } = ctx;
  await db.batch([
    ...withdrawOffers(ctx, id),
    statement(db, "UPDATE outbox SET status = 'withdrawn', version = version + 1 WHERE thread_id = ? AND status = 'waiting'", id),
    statement(db, "UPDATE reviews SET status = 'handled', handled_by = ?, handled_name = ?, handled_at = ?, version = version + 1 WHERE thread_id = ? AND status = 'open'", ctx.me.id, ctx.me.name, at(ctx.now), id),
    statement(db, "UPDATE bookings SET status = 'cancelled', version = version + 1 WHERE thread_id = ? AND status = 'awaiting_confirmation'", id),
    statement(db, "UPDATE threads SET status = 'closed', paused_until = NULL WHERE id = ?", id),
    statement(db, "UPDATE plans SET status = 'closed' WHERE id = ?", thread.plan_id),
    ...logged(ctx, "thread_closed", id, {}),
  ]);
  return { result: "closed" };
}

/** Pauses a thread until a date: it is not handed to the helper and no follow-up is drafted. Permission: review. */
export async function pauseThread(ctx: Ctx, id: string, body: unknown) {
  need(ctx, "review");
  const thread = await openThread(ctx, id);
  const until = object(body).until;
  if (!isDate(until)) throw new Refused(400, 'Choose the date to pause until, written as 2026-12-31.');
  const time = utcOf(until, 0, thread.zone ?? "UTC");
  if (time <= ctx.now || time > ctx.now + 180 * DAY) throw new Refused(400, "Choose a date after today and within about six months.");
  await ctx.db.batch([
    statement(ctx.db, "UPDATE threads SET paused_until = ?, waiting_since = CASE WHEN waiting_since IS NULL THEN NULL ELSE ? END WHERE id = ?", at(time), at(time), id),
    ...logged(ctx, "thread_paused", id, { until }),
  ]);
  return { result: "paused", pausedUntil: at(time) };
}

/**
 * Resumes a paused or stalled thread. The follow-up clock starts again from now. A stalled
 * thread also starts its counts of follow-ups and offers again; if its outreach was never sent,
 * the outreach is drafted again for approval. Permission: review.
 */
export async function resumeThread(ctx: Ctx, id: string) {
  need(ctx, "review");
  const thread = await openThread(ctx, id);
  const { db } = ctx;
  const time = at(ctx.now);
  const statements: Statement[] = [];
  if (thread.state === "stalled") {
    const written = await first<{ id: string }>(db, "SELECT id FROM messages WHERE thread_id = ? AND direction = 'sent' LIMIT 1", id);
    statements.push(
      statement(
        db,
        "UPDATE threads SET paused_until = NULL, followups = 0, rounds = 0, state = ?, waiting_since = ? WHERE id = ?",
        written ? "waiting_reply" : "needs_outreach",
        written ? time : null,
        id,
      ),
      handleReviews(ctx, id),
    );
    if (!written) statements.push(...(await draftEmail(ctx, thread, "outreach", (await loadPanel(ctx, thread)).people)).statements);
  } else
    statements.push(
      statement(db, "UPDATE threads SET paused_until = NULL, waiting_since = CASE WHEN waiting_since IS NULL THEN NULL ELSE ? END WHERE id = ?", time, id),
    );
  await db.batch([...statements, settle(ctx, id), ...logged(ctx, "thread_resumed", id, {})]);
  return { result: "resumed" };
}

const neverFiled = (people: readonly Interviewer[]) => {
  const never = people.filter((person) => !person.busy_at);
  if (never.length > 0)
    throw new Refused(
      409,
      `Busy times for ${never.map((person) => person.name).join(", ")} have never been filed, so no slot can be trusted. Ask your assistant to run the scheduling helper, then try again.`,
    );
};
const handleReviews = (ctx: Ctx, threadId: string): Statement =>
  statement(
    ctx.db,
    "UPDATE reviews SET status = 'handled', handled_by = ?, handled_name = ?, handled_at = ?, version = version + 1 WHERE thread_id = ? AND status = 'open'",
    ctx.me.id,
    ctx.me.name,
    at(ctx.now),
    threadId,
  );

/**
 * Finds slots again for the windows on file and drafts a new offer, for when the panel's
 * calendars have changed or an offer was rejected. Permission: review.
 */
export async function findAgain(ctx: Ctx, id: string) {
  need(ctx, "review");
  const thread = await openThread(ctx, id);
  if (!thread.zone) throw new Refused(409, "Set the candidate's time zone first.");
  const booked = await first<{ id: string }>(ctx.db, "SELECT id FROM bookings WHERE plan_id = ? AND status != 'cancelled'", thread.plan_id);
  if (booked) throw new Refused(409, "This interview already has a booking. Cancel or reschedule it instead.");
  const windows = await currentWindows(ctx, id);
  if (!windows.some((window) => window.kind === "can")) throw new Refused(409, "There are no times on file that the candidate can do. Correct the windows, or ask the candidate.");
  const loaded = await loadPanel(ctx, thread);
  neverFiled(loaded.people);
  const planned = await planOffer(ctx, thread, windows, null, { useOnFile: true, loaded });
  if (planned.kind === "drafted") {
    await ctx.db.batch([handleReviews(ctx, id), ...planned.statements]);
    return { result: "offer_drafted", draftId: planned.draftId };
  }
  if (planned.kind === "stalled") {
    await ctx.db.batch(planned.statements);
    return { result: "stalled", reasons: [`${thread.rounds} offers were sent and none was picked. Resume the thread to start again.`] };
  }
  return { result: "no_overlap", reasons: planned.kind === "none" ? planned.reasons : [] };
}

/**
 * Cancels a booking, or moves it (C4-09). The booking stays on record, marked cancelled. If the
 * calendar event exists, removing it is handed to the assistant. Cancelling closes the thread
 * and drafts a cancellation email for approval; rescheduling drafts a new offer from the times
 * on file. Permission: review.
 */
export async function cancelBooking(ctx: Ctx, id: string, body: unknown) {
  need(ctx, "review");
  const reschedule = object(body).reschedule === true;
  // A booking can still be cancelled after its thread was closed; moving it needs an open thread.
  const thread = reschedule ? await openThread(ctx, id) : await loadThread(ctx, id);
  if (!thread) throw new Refused(404, "There is no such thread.");
  const { db, now } = ctx;
  const booking = await first<{ id: string; start: string; end: string; event_id: string | null; status: string }>(
    db,
    "SELECT * FROM bookings WHERE plan_id = ? AND status IN ('approved', 'booked')",
    thread.plan_id,
  );
  if (!booking) throw new Refused(409, "This thread has no confirmed booking to cancel.");
  const time = at(now);
  const loaded = await loadPanel(ctx, thread);
  const statements: Statement[] = [
    statement(db, "UPDATE bookings SET status = 'cancelled', version = version + 1 WHERE id = ?", booking.id),
    // An invitation or confirmation not sent yet is never sent.
    statement(db, "UPDATE outbox SET status = 'withdrawn', version = version + 1 WHERE booking_id = ? AND status IN ('waiting', 'approved')", booking.id),
  ];
  if (booking.event_id)
    statements.push(
      statement(
        db,
        "INSERT INTO outbox (id, thread_id, kind, event, booking_id, status, decided_by, decided_name, decided_at, created_at) VALUES (?, ?, 'calendar_event', ?, ?, 'approved', ?, ?, ?, ?)",
        ctx.newId(),
        id,
        JSON.stringify({
          action: "cancel",
          eventId: booking.event_id,
          title: `${thread.stage} interview: ${thread.candidate_name} (${thread.role})`,
          start: booking.start,
          end: booking.end,
          attendees: [thread.email, ...loaded.people.map((person) => person.email)],
        }),
        booking.id,
        ctx.me.id,
        ctx.me.name,
        time,
        time,
      ),
    );
  const slot = longLabel(Date.parse(booking.start), thread.zone ?? "UTC");
  if (!reschedule) {
    const email = await draftEmail(ctx, thread, "cancelled", loaded.people, { slot }, { bookingId: booking.id });
    await db.batch([
      ...statements,
      ...email.statements,
      statement(db, "UPDATE threads SET status = 'closed', paused_until = NULL WHERE id = ?", id),
      statement(db, "UPDATE plans SET status = 'closed' WHERE id = ?", thread.plan_id),
      ...logged(ctx, "booking_cancelled", id, { bookingId: booking.id }),
    ]);
    return { result: "cancelled", draftId: email.id };
  }
  // A move starts the count of offers again.
  statements.push(statement(db, "UPDATE threads SET rounds = 0, followups = 0 WHERE id = ?", id), ...logged(ctx, "booking_rescheduled", id, { bookingId: booking.id }));
  const windows = await currentWindows(ctx, id);
  const usable = loaded.people.every((person) => person.busy_at) && windows.some((window) => window.kind === "can") && thread.zone;
  // The cancelled slot is no longer held for this thread, so it may be offered again.
  const planned = usable ? await planOffer(ctx, { ...thread, rounds: 0 }, windows, null, { useOnFile: true, loaded }) : null;
  if (planned?.kind === "drafted") {
    await db.batch([...statements, ...planned.statements]);
    return { result: "new_offer_drafted", draftId: planned.draftId };
  }
  const reasons = planned?.kind === "none" ? planned.reasons : ["The booking was cancelled to move it, and no new slot could be offered from what is on file. Correct the windows or ask the candidate for new times."];
  await db.batch([...statements, reviewItem(ctx, id, null, reasons), statement(db, "UPDATE threads SET state = 'needs_review' WHERE id = ?", id)]);
  return { result: "no_overlap", reasons };
}
