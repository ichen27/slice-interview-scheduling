// The rest of the helper's tools (PRD C5, sections 6 and 8): scheduling_due says which threads
// need attention, outbox_due hands over what a coordinator has approved, outbox_file records
// what was actually sent, and busy_due / busy_file keep the panel's busy times on file. No tool
// here sends, books, approves or rejects anything: a person does that on the review page.
import { need } from "./access.ts";
import { type Ctx, Refused, type Statement, all, at, first, logged, parse, statement } from "./db.ts";
import { DAY, HOUR, MINUTE } from "./settings.ts";
import { THREAD, type Interviewer, type Thread, draftEmail, reviewItem } from "./threads.ts";
import { shortLabel } from "./time.ts";

const WAITING = "('waiting_reply', 'offer_sent')";

/**
 * Housekeeping that time alone causes, as statements: unapproved drafts expire, offers pass
 * their hold, pauses end, and threads that have had every follow-up or every offer are marked
 * stalled for a person. Run before anything lists threads, so a list is never out of date.
 */
export function tidy(ctx: Ctx): Statement[] {
  const { db, settings, now } = ctx;
  const time = at(now);
  const quiet = at(now - settings.FOLLOWUP_AFTER_HOURS * HOUR);
  return [
    statement(db, "UPDATE outbox SET status = 'expired', version = version + 1 WHERE status = 'waiting' AND created_at < ?", at(now - settings.DRAFT_EXPIRE_HOURS * HOUR)),
    statement(db, "UPDATE offers SET status = 'expired' WHERE (status = 'sent' AND hold_until < ?) OR (status = 'drafted' AND id IN (SELECT offer_id FROM outbox WHERE status = 'expired' AND kind = 'offer'))", time),
    statement(db, "UPDATE offer_slots SET outcome = 'expired' WHERE outcome = 'offered' AND offer_id IN (SELECT id FROM offers WHERE status = 'expired')"),
    statement(db, "UPDATE threads SET paused_until = NULL WHERE paused_until IS NOT NULL AND paused_until <= ?", time),
    // A draft nobody approved in time leaves its thread with nothing moving: a person takes it.
    statement(
      db,
      `UPDATE threads SET state = 'stalled' WHERE status = 'open' AND state IN ('needs_outreach', 'offer_drafted', 'reply_drafted')
       AND EXISTS (SELECT 1 FROM outbox o WHERE o.thread_id = threads.id AND o.status = 'expired')
       AND NOT EXISTS (SELECT 1 FROM outbox o WHERE o.thread_id = threads.id AND o.status IN ('waiting', 'approved'))`,
    ),
    statement(
      db,
      `UPDATE threads SET state = 'stalled' WHERE status = 'open' AND state IN ${WAITING} AND paused_until IS NULL
       AND followups >= ? AND waiting_since < ?`,
      settings.MAX_FOLLOWUPS,
      quiet,
    ),
    statement(
      db,
      `UPDATE threads SET state = 'stalled' WHERE status = 'open' AND state = 'offer_sent' AND rounds >= ?
       AND NOT EXISTS (SELECT 1 FROM offers o WHERE o.thread_id = threads.id AND o.status = 'sent')`,
      settings.MAX_OFFER_ROUNDS,
    ),
  ];
}

function limitOf(input: Record<string, unknown>, ctx: Ctx): number {
  const asked = input.limit ?? ctx.settings.RUN_LIMIT_DEFAULT;
  if (!Number.isInteger(asked) || (asked as number) < 1 || (asked as number) > ctx.settings.RUN_LIMIT_MAX)
    throw new Refused(400, `"limit" is a whole number from 1 to ${ctx.settings.RUN_LIMIT_MAX}.`);
  for (const key of Object.keys(input)) if (key !== "limit") throw new Refused(400, `"${key.slice(0, 40)}" is not an input of this tool.`);
  return asked as number;
}

export interface DueThread {
  threadId: string;
  threadRef: string;
  candidateName: string;
  candidateEmail: string;
  waitingFor: "reply" | "send" | "calendar";
  waitingSince: string;
  offeredSlots?: { index: number; startUtc: string; label: string }[];
}

/**
 * Lists the threads that need attention, oldest waiting first. Its one write: a follow-up
 * draft, waiting for approval, for each thread with no reply for FOLLOWUP_AFTER_HOURS and fewer
 * than MAX_FOLLOWUPS so far. Doing it twice creates no second draft.
 */
export async function schedulingDue(ctx: Ctx, input: Record<string, unknown>): Promise<{ threads: DueThread[]; remaining: number }> {
  need(ctx, "run");
  const limit = limitOf(input, ctx);
  const { db, settings, now } = ctx;
  await db.batch(tidy(ctx));
  const recheck = at(now - settings.RECHECK_AFTER_MINUTES * MINUTE);
  const rows = await all<{
    id: string;
    ref: string;
    state: string;
    waiting_since: string | null;
    name: string;
    email: string;
    zone: string | null;
    send_since: string | null;
    calendar_since: string | null;
  }>(
    db,
    `SELECT t.id, t.ref, t.state, t.waiting_since, c.name, c.email, c.zone,
       (SELECT MIN(o.decided_at) FROM outbox o WHERE o.thread_id = t.id AND o.status = 'approved' AND o.kind != 'calendar_event') AS send_since,
       (SELECT MIN(o.decided_at) FROM outbox o WHERE o.thread_id = t.id AND o.status = 'approved' AND o.kind = 'calendar_event') AS calendar_since
     FROM threads t JOIN candidates c ON c.id = t.candidate_id
     WHERE t.status = 'open' AND t.paused_until IS NULL AND (t.last_action_at IS NULL OR t.last_action_at < ?)`,
    recheck,
  );
  const due = rows
    .flatMap((row) => {
      const waiting = row.state === "waiting_reply" || row.state === "offer_sent";
      const waitingFor = waiting ? "reply" : row.send_since ? "send" : row.calendar_since ? "calendar" : null;
      const since = waiting ? row.waiting_since : (row.send_since ?? row.calendar_since);
      return waitingFor && since ? [{ ...row, waitingFor: waitingFor as DueThread["waitingFor"], since }] : [];
    })
    .sort((a, b) => (a.since < b.since ? -1 : a.since > b.since ? 1 : a.id < b.id ? -1 : 1));
  const listed = due.slice(0, limit);

  // The slots of the latest offer, so the assistant can say which one a candidate accepted.
  const offered = listed.filter((row) => row.state === "offer_sent").map((row) => row.id);
  const slots = offered.length
    ? await all<{ thread_id: string; round: number; idx: number; start: string }>(
        db,
        `SELECT o.thread_id, o.round, s.idx, s.start FROM offers o JOIN offer_slots s ON s.offer_id = o.id
         WHERE o.thread_id IN (${offered.map(() => "?").join(", ")}) AND o.status IN ('sent', 'expired') ORDER BY o.round DESC, s.idx`,
        ...offered,
      )
    : [];

  // Follow-up drafts for the threads that have waited long enough. Each waits for approval.
  const quiet = at(now - settings.FOLLOWUP_AFTER_HOURS * HOUR);
  const silent = await all<Thread>(
    db,
    `${THREAD} WHERE t.status = 'open' AND t.paused_until IS NULL AND t.state IN ${WAITING} AND t.waiting_since < ? AND t.followups < ?
     AND NOT EXISTS (SELECT 1 FROM outbox o WHERE o.thread_id = t.id AND o.kind = 'follow_up' AND o.status IN ('waiting', 'approved'))
     ORDER BY t.waiting_since, t.id LIMIT ?`,
    quiet,
    settings.MAX_FOLLOWUPS,
    settings.RUN_LIMIT_MAX,
  );
  if (silent.length > 0) {
    const people = await all<Interviewer>(db, "SELECT * FROM interviewers");
    const statements: Statement[] = [];
    for (const thread of silent) {
      const panel = parse<string[]>(thread.panel, []).flatMap((id) => people.filter((person) => person.id === id));
      const draft = await draftEmail(ctx, thread, "follow_up", panel);
      statements.push(...draft.statements, ...logged(ctx, "followup_drafted", thread.id, { draftId: draft.id }));
    }
    await db.batch(statements);
  }

  return {
    threads: listed.map((row) => {
      const latest = slots.filter((slot) => slot.thread_id === row.id);
      const round = latest[0]?.round;
      return {
        threadId: row.id,
        threadRef: row.ref,
        candidateName: row.name,
        candidateEmail: row.email,
        waitingFor: row.waitingFor,
        waitingSince: row.since,
        ...(row.state === "offer_sent" && latest.length
          ? {
              offeredSlots: latest
                .filter((slot) => slot.round === round)
                .map((slot) => ({ index: slot.idx, startUtc: slot.start, label: shortLabel(Date.parse(slot.start), row.zone ?? "UTC") })),
            }
          : {}),
      };
    }),
    remaining: due.length - listed.length,
  };
}

interface OutboxRow {
  id: string;
  thread_id: string;
  ref: string;
  kind: string;
  recipient: string;
  subject: string;
  body: string;
  event: string | null;
  offer_id: string | null;
  booking_id: string | null;
  status: string;
  tries: number;
  decided_at: string | null;
  state: string;
}

/** Hands over what a coordinator has approved and is waiting to be sent, oldest first. Read-only. */
export async function outboxDue(ctx: Ctx, input: Record<string, unknown>) {
  need(ctx, "run");
  const limit = limitOf(input, ctx);
  const recheck = at(ctx.now - ctx.settings.RECHECK_AFTER_MINUTES * MINUTE);
  const rows = await all<OutboxRow>(
    ctx.db,
    `SELECT o.*, t.ref, t.state FROM outbox o JOIN threads t ON t.id = o.thread_id
     WHERE o.status = 'approved' AND (o.tried_at IS NULL OR o.tried_at < ?) ORDER BY o.decided_at, o.id LIMIT ?`,
    recheck,
    limit + 1,
  );
  return {
    items: rows.slice(0, limit).map((row) =>
      row.kind === "calendar_event"
        ? { outboxId: row.id, kind: row.kind, threadId: row.thread_id, threadRef: row.ref, ...parse<Record<string, unknown>>(row.event, {}) }
        : { outboxId: row.id, kind: row.kind, threadId: row.thread_id, threadRef: row.ref, recipient: row.recipient, subject: row.subject, body: row.body },
    ),
    more: rows.length > limit,
  };
}

/**
 * Records one send. Refused unless the item is approved and not already filed. A sent email
 * sets its thread to waiting for a reply and starts the follow-up timer; a created calendar
 * event completes its booking. A failed send stays approved and is handed out again after
 * RECHECK_AFTER_MINUTES, up to SEND_MAX_TRIES, then is marked failed for a coordinator.
 */
export async function outboxFile(ctx: Ctx, input: Record<string, unknown>) {
  need(ctx, "run");
  const { db, settings, now } = ctx;
  const known = ["outboxId", "outcome", "sentMessageId", "calendarEventId", "sentAt", "detail"];
  for (const key of Object.keys(input)) if (!known.includes(key)) throw new Refused(400, `"${key.slice(0, 40)}" is not an input of this tool.`);
  const id = typeof input.outboxId === "string" ? input.outboxId : "";
  const row = id
    ? await first<OutboxRow>(db, "SELECT o.*, t.ref, t.state FROM outbox o JOIN threads t ON t.id = o.thread_id WHERE o.id = ?", id)
    : null;
  if (!row) throw new Refused(404, "There is no such item in the outbox.");
  if (row.status !== "approved")
    throw new Refused(409, row.status === "sent" ? "That item was already filed as sent." : "That item is not approved, so nothing can be filed for it.");
  const outcome = input.outcome ?? "sent";
  if (outcome !== "sent" && outcome !== "failed") throw new Refused(400, '"outcome" is "sent" or "failed".');
  const time = at(now);

  if (outcome === "failed") {
    const detail = typeof input.detail === "string" ? input.detail.trim() : "";
    if (detail.length < 1 || detail.length > 200) throw new Refused(400, '"detail" says why in 1 to 200 characters, with no email text.');
    const tries = row.tries + 1;
    const gaveUp = tries >= settings.SEND_MAX_TRIES;
    await db.batch([
      statement(db, "UPDATE outbox SET tries = ?, tried_at = ?, fail_detail = ?, status = ?, version = version + 1 WHERE id = ?", tries, time, detail, gaveUp ? "failed" : "approved", id),
      ...(gaveUp
        ? [
            reviewItem(ctx, row.thread_id, null, [`Sending failed ${tries} times: ${detail}`]),
            statement(db, "UPDATE threads SET state = 'needs_review' WHERE id = ? AND state != 'booked'", row.thread_id),
          ]
        : []),
      ...logged(ctx, "send_failed", row.thread_id, { outboxId: id, kind: row.kind, tries }),
    ]);
    return { result: gaveUp ? "failed" : "will_retry", tries };
  }

  const isEvent = row.kind === "calendar_event";
  const sentRef = isEvent ? input.calendarEventId : input.sentMessageId;
  if (typeof sentRef !== "string" || sentRef.trim().length < 1 || sentRef.length > 300)
    throw new Refused(400, isEvent ? 'Give "calendarEventId": the ID of the event you created.' : 'Give "sentMessageId": the ID of the email you sent.');
  const sentAt = typeof input.sentAt === "string" ? Date.parse(input.sentAt) : NaN;
  if (Number.isNaN(sentAt) || sentAt > now + settings.CLOCK_SLACK_MINUTES * MINUTE || sentAt < now - settings.REPLY_MAX_AGE_DAYS * DAY)
    throw new Refused(400, '"sentAt" is when it was sent, as an ISO date and time, and cannot be in the future.');
  const sent = at(sentAt);
  const statements: Statement[] = [
    statement(db, "UPDATE outbox SET status = 'sent', sent_ref = ?, sent_at = ?, version = version + 1 WHERE id = ? AND status = 'approved'", sentRef.trim(), sent, id),
  ];
  if (isEvent) {
    const event = parse<{ action?: string }>(row.event, {});
    if (event.action !== "cancel")
      statements.push(statement(db, "UPDATE bookings SET event_id = ?, status = 'booked', version = version + 1 WHERE id = ? AND status = 'approved'", sentRef.trim(), row.booking_id));
  } else {
    statements.push(
      statement(db, "INSERT OR IGNORE INTO messages (id, thread_id, message_id, direction, kind, at) VALUES (?, ?, ?, 'sent', ?, ?)", ctx.newId(), row.thread_id, sentRef.trim(), row.kind, sent),
    );
    if (row.kind === "outreach")
      statements.push(statement(db, "UPDATE threads SET state = 'waiting_reply', waiting_since = ? WHERE id = ?", sent, row.thread_id));
    if (row.kind === "follow_up")
      statements.push(
        statement(
          db,
          "UPDATE threads SET state = CASE WHEN state = 'offer_sent' THEN 'offer_sent' ELSE 'waiting_reply' END, waiting_since = ?, followups = followups + 1 WHERE id = ?",
          sent,
          row.thread_id,
        ),
      );
    if (row.kind === "offer")
      statements.push(
        statement(db, "UPDATE offers SET status = 'sent', hold_until = ? WHERE id = ? AND status = 'drafted'", at(sentAt + settings.SLOT_HOLD_HOURS * HOUR), row.offer_id),
        statement(db, "UPDATE threads SET state = 'offer_sent', waiting_since = ?, rounds = rounds + 1 WHERE id = ?", sent, row.thread_id),
      );
  }
  await db.batch([...statements, ...logged(ctx, "sent", row.thread_id, { outboxId: id, kind: row.kind })]);
  return { result: "filed", kind: row.kind };
}

/**
 * Which interviewers' busy times are missing or too old to match against, and the stretch of
 * time to check. The app cannot read a calendar, so the assistant reads free/busy with the
 * coordinator's calendar connection and files it with busy_file. Read-only.
 */
export async function busyDue(ctx: Ctx, input: Record<string, unknown>) {
  need(ctx, "run");
  for (const key of Object.keys(input)) throw new Refused(400, `"${key.slice(0, 40)}" is not an input of this tool.`);
  const { db, settings, now } = ctx;
  const plans = await all<{ panel: string }>(
    db,
    "SELECT p.panel FROM plans p JOIN threads t ON t.plan_id = p.id WHERE t.status = 'open' AND t.state NOT IN ('booked', 'stalled')",
  );
  const wanted = new Set(plans.flatMap((plan) => parse<string[]>(plan.panel, [])));
  const oldest = now - settings.BUSY_MAX_AGE_MINUTES * MINUTE;
  const people = await all<Interviewer>(db, "SELECT * FROM interviewers WHERE active = 1 ORDER BY id");
  return {
    from: at(now),
    to: at(now + (settings.SEARCH_HORIZON_DAYS + 1) * DAY),
    interviewers: people
      .filter((person) => wanted.has(person.id) && (!person.busy_at || Date.parse(person.busy_at) < oldest))
      .map((person) => ({ interviewerId: person.id, email: person.email, calendar: person.calendar || person.email, lastFiledAt: person.busy_at })),
  };
}

const MOST_BLOCKS = 300;

/**
 * Files when one interviewer is busy, replacing what was on file. Only start and end times are
 * accepted and kept: no title, attendee or description can be sent to this tool at all.
 */
export async function busyFile(ctx: Ctx, input: Record<string, unknown>) {
  need(ctx, "run");
  const { db, now, settings } = ctx;
  for (const key of Object.keys(input))
    if (!["interviewerId", "from", "to", "blocks"].includes(key)) throw new Refused(400, `"${key.slice(0, 40)}" is not an input of this tool.`);
  const person = typeof input.interviewerId === "string" ? await first<Interviewer>(db, "SELECT * FROM interviewers WHERE id = ?", input.interviewerId) : null;
  if (!person) throw new Refused(404, "There is no such interviewer.");
  const from = typeof input.from === "string" ? Date.parse(input.from) : NaN;
  const to = typeof input.to === "string" ? Date.parse(input.to) : NaN;
  if (Number.isNaN(from) || Number.isNaN(to) || to <= from) throw new Refused(400, '"from" and "to" are the stretch of time you checked, as ISO dates and times.');
  if (from > now + settings.CLOCK_SLACK_MINUTES * MINUTE) throw new Refused(400, '"from" must not be later than now: check from now onward.');
  if (to < now + settings.SEARCH_HORIZON_DAYS * DAY - HOUR)
    throw new Refused(400, `Check at least the next ${settings.SEARCH_HORIZON_DAYS} days: "to" is too soon.`);
  const blocks = input.blocks;
  if (!Array.isArray(blocks) || blocks.length > MOST_BLOCKS) throw new Refused(400, `"blocks" is a list of up to ${MOST_BLOCKS} busy times.`);
  const read = blocks.map((block, index) => {
    const each = (block ?? {}) as Record<string, unknown>;
    for (const key of Object.keys(each)) if (key !== "start" && key !== "end") throw new Refused(400, `blocks[${index}]: only "start" and "end" are accepted.`);
    const start = typeof each.start === "string" ? Date.parse(each.start) : NaN;
    const end = typeof each.end === "string" ? Date.parse(each.end) : NaN;
    if (Number.isNaN(start) || Number.isNaN(end) || end <= start) throw new Refused(400, `blocks[${index}]: "start" and "end" are ISO dates and times, and the end is after the start.`);
    return { start, end };
  });
  const kept = read.filter((block) => block.end > now).sort((a, b) => a.start - b.start);
  const statements: Statement[] = [statement(db, "DELETE FROM busy WHERE interviewer_id = ?", person.id)];
  // A statement takes up to 100 values, so the blocks go in a few rows at a time.
  for (let at0 = 0; at0 < kept.length; at0 += 30) {
    const chunk = kept.slice(at0, at0 + 30);
    statements.push(
      statement(
        db,
        `INSERT INTO busy (interviewer_id, start, end) VALUES ${chunk.map(() => "(?, ?, ?)").join(", ")}`,
        ...chunk.flatMap((block) => [person.id, at(block.start), at(block.end)]),
      ),
    );
  }
  statements.push(
    statement(db, "UPDATE interviewers SET busy_at = ?, busy_from = ?, busy_to = ? WHERE id = ?", at(now), at(from), at(to), person.id),
    ...logged(ctx, "busy_filed", null, { interviewerId: person.id, blocks: kept.length }),
  );
  await db.batch(statements);
  return { result: "filed", blocks: kept.length };
}
