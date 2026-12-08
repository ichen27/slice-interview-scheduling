// The review queue (PRD C5, section 9, and C2-04 to C2-06). Everything outgoing is a draft
// until a coordinator approves it here; no tool approves, rejects or corrects. An item that
// changed since it was shown, or was already decided, is refused in plain words.
import { need } from "./access.ts";
import { type Ctx, Refused, type Statement, all, at, first, logged, parse, statement, text } from "./db.ts";
import { tidy } from "./helper.ts";
import { findSlots, stillFits } from "./matching.ts";
import type { Window } from "./normalize.ts";
import { windowRows } from "./reply.ts";
import { minutesOf } from "./settings.ts";
import {
  type Interviewer,
  type Thread,
  THREAD,
  currentWindows,
  draftEmail,
  loadPanel,
  loadThread,
  planOffer,
  reviewItem,
  withdrawOffers,
} from "./threads.ts";
import { isDate, isZone, iso, longLabel, shortLabel, utcOf } from "./time.ts";

const STALE = "This item was changed or already decided since you opened it. The list has been reloaded.";

interface DraftRow {
  id: string;
  thread_id: string;
  kind: string;
  recipient: string;
  subject: string;
  body: string;
  offer_id: string | null;
  booking_id: string | null;
  status: string;
  version: number;
  created_at: string;
}
interface BookingRow {
  id: string;
  plan_id: string;
  thread_id: string;
  offer_id: string | null;
  start: string;
  end: string;
  panel: string;
  event_id: string | null;
  status: string;
  version: number;
  created_at: string;
}
interface ReviewRow {
  id: string;
  thread_id: string;
  analysis_id: string | null;
  reasons: string;
  status: string;
  version: number;
  created_at: string;
}
const marks = (count: number) => Array.from({ length: count }, () => "?").join(", ");
const KIND_WORDS: Record<string, string> = {
  outreach: "Outreach email",
  follow_up: "Follow-up email",
  offer: "Slot offer email",
  confirmation: "Confirmation email",
};

/**
 * Two moments as one span. On the same day and in the same zone the day and the zone are said
 * once: "Wed Dec 9, 12:00 PM to 5:00 PM CT".
 */
export function span(from: string, to: string): string {
  const [fromDay, fromTime] = from.split(", ");
  const [toDay, toTime] = to.split(", ");
  const zoneOf = (time: string) => time?.split(" ").slice(2).join(" ");
  if (!fromTime || !toTime || fromDay !== toDay || zoneOf(fromTime) !== zoneOf(toTime)) return `${from} to ${to}`;
  return `${fromDay}, ${fromTime.split(" ").slice(0, 2).join(" ")} to ${toTime}`;
}

/** A window as a screen shows it: in the candidate's zone, beside the words it came from. */
export const shownWindow = (window: Window & { source?: string }, zone: string | null) => ({
  kind: window.kind,
  strength: window.strength,
  startUtc: window.start,
  endUtc: window.end,
  label: `${span(shortLabel(Date.parse(window.start), zone ?? "UTC"), shortLabel(Date.parse(window.end), zone ?? "UTC"))}${window.openEnd ? " (latest start)" : ""}`,
  evidence: window.evidence,
  confidence: window.confidence,
  flags: window.flags,
});

/** The list a coordinator works through, oldest first. Permission: review. */
export async function queue(ctx: Ctx) {
  need(ctx, "review");
  const { db } = ctx;
  await db.batch(tidy(ctx));
  const drafts = await all<DraftRow>(db, "SELECT * FROM outbox WHERE status = 'waiting' ORDER BY created_at, id LIMIT 100");
  const bookings = await all<BookingRow>(db, "SELECT * FROM bookings WHERE status = 'awaiting_confirmation' ORDER BY created_at, id LIMIT 100");
  const reviews = await all<ReviewRow>(db, "SELECT * FROM reviews WHERE status = 'open' ORDER BY created_at, id LIMIT 100");
  const threadIds = [...new Set([...drafts, ...bookings, ...reviews].map((row) => row.thread_id))];
  if (threadIds.length === 0) return { items: [] };
  const threads = await all<Thread>(db, `${THREAD} WHERE t.id IN (${marks(threadIds.length)})`, ...threadIds);
  const people = await all<Interviewer>(db, "SELECT * FROM interviewers");
  const offerIds = drafts.flatMap((draft) => (draft.offer_id ? [draft.offer_id] : []));
  const slots = offerIds.length
    ? await all<{ offer_id: string; idx: number; start: string; reason: string }>(
        db,
        `SELECT offer_id, idx, start, reason FROM offer_slots WHERE offer_id IN (${marks(offerIds.length)}) ORDER BY idx`,
        ...offerIds,
      )
    : [];
  const windows = await all<{ thread_id: string; kind: "can"; strength: "hard"; start: string; end: string; open_end: number; evidence: string | null; confidence: number; flags: string }>(
    db,
    `SELECT * FROM windows WHERE current = 1 AND thread_id IN (${marks(threadIds.length)}) ORDER BY start, id`,
    ...threadIds,
  );
  const analysisIds = reviews.flatMap((review) => (review.analysis_id ? [review.analysis_id] : []));
  const analyses = analysisIds.length
    ? await all<{ id: string; class: string; confidence: number; zone: string | null; zone_source: string | null }>(
        db,
        `SELECT id, class, confidence, zone, zone_source FROM analyses WHERE id IN (${marks(analysisIds.length)})`,
        ...analysisIds,
      )
    : [];

  const about = (threadId: string) => {
    const thread = threads.find((each) => each.id === threadId);
    const panel = thread ? parse<string[]>(thread.panel, []).flatMap((id) => people.filter((person) => person.id === id)) : [];
    return {
      thread,
      panel,
      common: {
        threadId,
        threadRef: thread?.ref ?? "",
        candidateName: thread?.candidate_name ?? "",
        role: thread?.role ?? "",
        stage: thread?.stage ?? "",
        zone: thread?.zone ?? null,
        zoneSource: thread?.zone_source ?? null,
        windows: windows
          .filter((window) => window.thread_id === threadId)
          .map((window) =>
            shownWindow({ ...window, openEnd: window.open_end === 1, flags: parse<string[]>(window.flags, []), from: 0 }, thread?.zone ?? null),
          ),
      },
    };
  };
  const items = [
    ...drafts.map((draft) => {
      const { thread, common } = about(draft.thread_id);
      return {
        id: `d_${draft.id}`,
        type: "draft" as const,
        kind: draft.kind,
        version: draft.version,
        createdAt: draft.created_at,
        ...common,
        summary: `${KIND_WORDS[draft.kind] ?? "Email"} to ${common.candidateName}`,
        email: { recipient: draft.recipient, subject: draft.subject, body: draft.body },
        slots: slots
          .filter((slot) => slot.offer_id === draft.offer_id)
          .map((slot) => ({ index: slot.idx, startUtc: slot.start, label: shortLabel(Date.parse(slot.start), thread?.zone ?? "UTC"), reason: slot.reason })),
      };
    }),
    ...bookings.map((booking) => {
      const { thread, panel, common } = about(booking.thread_id);
      const start = Date.parse(booking.start);
      return {
        id: `b_${booking.id}`,
        type: "booking" as const,
        version: booking.version,
        createdAt: booking.created_at,
        ...common,
        summary: `Book ${common.candidateName} for ${longLabel(start, thread?.zone ?? "UTC")}`,
        slot: { startUtc: booking.start, endUtc: booking.end, label: longLabel(start, thread?.zone ?? "UTC") },
        panel: panel.map((person) => person.name),
        invites: [common.candidateName, ...panel.map((person) => person.name)],
      };
    }),
    ...reviews.map((review) => {
      const { common } = about(review.thread_id);
      const analysis = analyses.find((each) => each.id === review.analysis_id);
      return {
        id: `r_${review.id}`,
        type: "reply" as const,
        version: review.version,
        createdAt: review.created_at,
        ...common,
        summary: `Reply from ${common.candidateName} needs a person`,
        reasons: parse<string[]>(review.reasons, []),
        class: analysis?.class ?? null,
        confidence: analysis?.confidence ?? null,
        canCorrect: Boolean(review.analysis_id),
      };
    }),
  ].sort((a, b) => (a.createdAt < b.createdAt ? -1 : a.createdAt > b.createdAt ? 1 : a.id < b.id ? -1 : 1));
  return { items };
}

const part = (id: string): { type: string; key: string } => {
  const read = /^([dbr])_([a-z0-9]{1,40})$/.exec(id);
  if (!read) throw new Refused(404, "There is no such item in the queue.");
  return { type: read[1], key: read[2] };
};
const versionOf = (body: unknown): number => {
  const version = (body as { version?: unknown } | null)?.version;
  if (!Number.isInteger(version)) throw new Refused(400, 'Send the item\'s "version", as the list gave it.');
  return version as number;
};

/** How many outreach emails one approval may cover. */
const MOST_TOGETHER = 50;

/**
 * A coordinator approves several first outreach emails at once, as they stand. Only outreach:
 * an offer, a follow-up or a booking is read and approved on its own. Each email is approved
 * and logged as if it had been approved alone, and one that changed or was already decided
 * since the list was shown is left alone and counted. Permission: review.
 */
export async function approveOutreach(ctx: Ctx, body: unknown) {
  need(ctx, "review");
  const listed = (body as { items?: unknown } | null)?.items;
  if (!Array.isArray(listed) || listed.length < 1 || listed.length > MOST_TOGETHER)
    throw new Refused(400, `Send 1 to ${MOST_TOGETHER} "items", each with its "id" and "version" as the list gave them.`);
  const together = "Only first outreach emails can be approved together. Everything else is approved one at a time.";
  const asked = listed.map((each) => {
    const id = (each as { id?: unknown } | null)?.id;
    if (typeof id !== "string" || !/^d_[a-z0-9]{1,40}$/.test(id)) throw new Refused(400, together);
    return { id, key: id.slice(2), version: versionOf(each) };
  });
  const drafts = await all<DraftRow>(ctx.db, `SELECT * FROM outbox WHERE id IN (${marks(asked.length)})`, ...asked.map((each) => each.key));
  if (drafts.some((draft) => draft.kind !== "outreach")) throw new Refused(400, together);
  let approved = 0;
  for (const each of asked) {
    try {
      await decide(ctx, each.id, { decision: "approved", version: each.version });
      approved += 1;
    } catch (error) {
      if (!(error instanceof Refused) || error.status !== 409) throw error;
    }
  }
  const changed = asked.length - approved;
  const count = approved === 1 ? "1 outreach email approved." : `${approved} outreach emails approved.`;
  return {
    result: "approved" as const,
    approved,
    changed,
    message: changed ? `${count} ${changed} had changed or ${changed === 1 ? "was" : "were"} already decided, and ${changed === 1 ? "was" : "were"} left alone.` : count,
  };
}

/** Where a thread stands once nothing is waiting on a person: worked out from what it has. */
const SETTLE = `UPDATE threads SET state = CASE
    WHEN EXISTS (SELECT 1 FROM bookings b WHERE b.thread_id = threads.id AND b.status IN ('approved', 'booked')) THEN 'booked'
    WHEN EXISTS (SELECT 1 FROM bookings b WHERE b.thread_id = threads.id AND b.status = 'awaiting_confirmation') THEN 'awaiting_confirmation'
    WHEN EXISTS (SELECT 1 FROM reviews r WHERE r.thread_id = threads.id AND r.status = 'open') THEN 'needs_review'
    WHEN EXISTS (SELECT 1 FROM outbox o WHERE o.thread_id = threads.id AND o.kind = 'offer' AND o.status IN ('waiting', 'approved')) THEN 'offer_drafted'
    WHEN EXISTS (SELECT 1 FROM offers f WHERE f.thread_id = threads.id AND f.status = 'sent') THEN 'offer_sent'
    WHEN EXISTS (SELECT 1 FROM outbox o WHERE o.thread_id = threads.id AND o.kind = 'follow_up' AND o.status IN ('waiting', 'approved')) AND state = 'reply_drafted' THEN 'reply_drafted'
    WHEN EXISTS (SELECT 1 FROM messages m WHERE m.thread_id = threads.id AND m.direction = 'sent') THEN 'waiting_reply'
    ELSE 'needs_outreach' END
  WHERE id = ?`;
export const settle = (ctx: Ctx, threadId: string): Statement => statement(ctx.db, SETTLE, threadId);

/** The calendar event an approved booking becomes, for the assistant to create exactly as given. */
function eventFor(thread: Thread, panel: readonly Interviewer[], booking: { start: string; end: string }) {
  return {
    action: "create",
    title: `${thread.stage} interview: ${thread.candidate_name} (${thread.role})`,
    start: booking.start,
    end: booking.end,
    timeZone: thread.zone ?? "UTC",
    attendees: [thread.email, ...panel.map((person) => person.email)],
    description: `${thread.minutes}-minute ${thread.format} interview for the ${thread.role} role. Ref ${thread.ref}`,
    video: thread.format === "video" ? thread.video || "Add a video meeting link to the event." : null,
  };
}

/** A coordinator approves or rejects a draft or a booking. Permission: review. */
export async function decide(ctx: Ctx, id: string, body: unknown) {
  need(ctx, "review");
  const { db, now } = ctx;
  const { type, key } = part(id);
  const sent = (body ?? {}) as { decision?: unknown; subject?: unknown; body?: unknown };
  if (sent.decision !== "approved" && sent.decision !== "rejected") throw new Refused(400, '"decision" is "approved" or "rejected".');
  const approved = sent.decision === "approved";
  const version = versionOf(body);
  const time = at(now);

  if (type === "d") {
    const draft = await first<DraftRow>(db, "SELECT * FROM outbox WHERE id = ?", key);
    if (!draft || draft.status !== "waiting" || draft.version !== version) throw new Refused(409, STALE);
    const thread = await loadThread(ctx, draft.thread_id);
    if (!thread) throw new Refused(409, STALE);
    if (approved) {
      // A coordinator may edit the words before approving. The reference code always stays.
      const subject = sent.subject === undefined ? draft.subject : text(sent.subject, "subject", 200);
      let words = sent.body === undefined ? draft.body : text(sent.body, "body", 8000);
      if (!words.includes(thread.ref)) words = `${words}\n\nRef ${thread.ref}`;
      await db.batch([
        statement(
          db,
          "UPDATE outbox SET status = 'approved', subject = ?, body = ?, decided_by = ?, decided_name = ?, decided_at = ?, version = version + 1 WHERE id = ? AND status = 'waiting' AND version = ?",
          subject,
          words,
          ctx.me.id,
          ctx.me.name,
          time,
          key,
          version,
        ),
        ...logged(ctx, "approved", thread.id, { outboxId: key, kind: draft.kind, edited: subject !== draft.subject || words !== draft.body }),
      ]);
      return { result: "approved" };
    }
    const after: Statement[] = [];
    if (draft.kind === "offer")
      after.push(...withdrawOffers(ctx, thread.id), reviewItem(ctx, thread.id, null, ["A coordinator rejected the slot offer. Correct the windows, find slots again, or close the thread."]));
    // "Not now" on a follow-up restarts its clock.
    if (draft.kind === "follow_up" && thread.state !== "reply_drafted" && thread.state !== "needs_review")
      after.push(statement(db, "UPDATE threads SET waiting_since = ? WHERE id = ?", time, thread.id));
    await db.batch([
      statement(db, "UPDATE outbox SET status = 'rejected', decided_by = ?, decided_name = ?, decided_at = ?, version = version + 1 WHERE id = ? AND status = 'waiting' AND version = ?", ctx.me.id, ctx.me.name, time, key, version),
      ...after,
      ...logged(ctx, "rejected", thread.id, { outboxId: key, kind: draft.kind }),
      settle(ctx, thread.id),
    ]);
    return { result: "rejected" };
  }

  if (type === "b") {
    const booking = await first<BookingRow>(db, "SELECT * FROM bookings WHERE id = ?", key);
    if (!booking || booking.status !== "awaiting_confirmation" || booking.version !== version) throw new Refused(409, STALE);
    const thread = await loadThread(ctx, booking.thread_id);
    if (!thread) throw new Refused(409, STALE);
    if (!approved) {
      await db.batch([
        statement(db, "UPDATE bookings SET status = 'cancelled', version = version + 1 WHERE id = ? AND version = ?", key, version),
        reviewItem(ctx, thread.id, null, ["A coordinator rejected the booking. Find slots again or close the thread."]),
        ...logged(ctx, "booking_rejected", thread.id, { bookingId: key }),
        settle(ctx, thread.id),
      ]);
      return { result: "rejected" };
    }
    // Availability is checked again at the moment of booking (C4-07).
    const windows = await currentWindows(ctx, thread.id);
    const panel = await loadPanel(ctx, thread);
    const fits = stillFits(Date.parse(booking.start), {
      windows,
      zone: thread.zone ?? "UTC",
      minutes: thread.minutes,
      panel: panel.panel,
      now,
      settings: ctx.settings,
    });
    if (!fits) {
      const cancel = statement(db, "UPDATE bookings SET status = 'cancelled', version = version + 1 WHERE id = ? AND version = ?", key, version);
      const planned = await planOffer(ctx, thread, windows, null, { useOnFile: true });
      if (planned.kind === "drafted") {
        await db.batch([cancel, ...logged(ctx, "booking_slot_gone", thread.id, { bookingId: key }), ...planned.statements]);
        return { result: "new_offer_drafted", message: "That slot is no longer free for the panel, so nothing was booked. A new offer has been drafted for you to approve." };
      }
      const reasons = planned.kind === "none" ? planned.reasons : ["The slot is no longer free and no other could be offered."];
      await db.batch([
        cancel,
        ...(planned.kind === "stalled" ? planned.statements : [reviewItem(ctx, thread.id, null, reasons), statement(db, "UPDATE threads SET state = 'needs_review' WHERE id = ?", thread.id)]),
        ...logged(ctx, "booking_slot_gone", thread.id, { bookingId: key }),
      ]);
      return { result: "no_overlap", message: `That slot is no longer free for the panel, so nothing was booked. ${reasons.join(" ")}` };
    }
    const confirmation = await draftEmail(
      ctx,
      thread,
      "confirmation",
      panel.people,
      { slot: longLabel(Date.parse(booking.start), thread.zone ?? "UTC") },
      { bookingId: key, status: "approved" },
    );
    const eventId = ctx.newId();
    await db.batch([
      statement(db, "UPDATE bookings SET status = 'approved', approved_by = ?, approved_name = ?, approved_at = ?, version = version + 1 WHERE id = ? AND status = 'awaiting_confirmation' AND version = ?", ctx.me.id, ctx.me.name, time, key, version),
      statement(
        db,
        "INSERT INTO outbox (id, thread_id, kind, event, booking_id, status, decided_by, decided_name, decided_at, created_at) VALUES (?, ?, 'calendar_event', ?, ?, 'approved', ?, ?, ?, ?)",
        eventId,
        thread.id,
        JSON.stringify(eventFor(thread, panel.people, booking)),
        key,
        ctx.me.id,
        ctx.me.name,
        time,
        time,
      ),
      ...confirmation.statements,
      statement(db, "UPDATE threads SET state = 'booked' WHERE id = ?", thread.id),
      ...logged(ctx, "booking_approved", thread.id, { bookingId: key, start: booking.start }),
    ]);
    return { result: "approved" };
  }
  throw new Refused(400, "A flagged reply is corrected or marked handled, not approved.");
}

/** A coordinator marks a flagged reply as dealt with. Permission: review. */
export async function markHandled(ctx: Ctx, id: string, body: unknown) {
  need(ctx, "review");
  const { type, key } = part(id);
  const version = versionOf(body);
  const review = type === "r" ? await first<ReviewRow>(ctx.db, "SELECT * FROM reviews WHERE id = ?", key) : null;
  if (!review || review.status !== "open" || review.version !== version) throw new Refused(409, STALE);
  await ctx.db.batch([
    statement(ctx.db, "UPDATE reviews SET status = 'handled', handled_by = ?, handled_name = ?, handled_at = ?, version = version + 1 WHERE id = ? AND version = ?", ctx.me.id, ctx.me.name, at(ctx.now), key, version),
    ...logged(ctx, "review_handled", review.thread_id, { reviewId: key }),
    settle(ctx, review.thread_id),
  ]);
  return { result: "handled" };
}

interface CorrectedWindow {
  kind: "can" | "cannot";
  strength: "hard" | "soft";
  date: string;
  from: string;
  to: string;
}

/**
 * A coordinator corrects what the app understood (C3-14): the windows they give, in the
 * candidate's own zone, replace the thread's windows; the correction is logged and kept as a
 * labeled example; and matching runs again on the corrected windows. Permission: review.
 */
export async function correct(ctx: Ctx, id: string, body: unknown) {
  need(ctx, "review");
  const { db, now } = ctx;
  const { type, key } = part(id);
  const version = versionOf(body);
  const review = type === "r" ? await first<ReviewRow>(db, "SELECT * FROM reviews WHERE id = ?", key) : null;
  if (!review || review.status !== "open" || review.version !== version) throw new Refused(409, STALE);
  const thread = await loadThread(ctx, review.thread_id);
  if (!thread) throw new Refused(409, STALE);
  const sent = (body ?? {}) as { timeZone?: unknown; windows?: unknown };
  const zone = sent.timeZone === undefined || sent.timeZone === null || sent.timeZone === "" ? thread.zone : sent.timeZone;
  if (!isZone(zone)) throw new Refused(400, "Choose the candidate's time zone, such as America/Chicago.");
  if (!Array.isArray(sent.windows) || sent.windows.length < 1 || sent.windows.length > 20)
    throw new Refused(400, "Give 1 to 20 windows.");
  const windows: Window[] = (sent.windows as CorrectedWindow[]).map((each, index) => {
    const from = minutesOf(each?.from);
    const to = minutesOf(each?.to);
    if (!each || !["can", "cannot"].includes(each.kind) || !["hard", "soft"].includes(each.strength) || !isDate(each.date) || from === null || to === null || to <= from)
      throw new Refused(400, `Window ${index + 1}: give whether it works, how firm it is, a date, and a start time before its end time.`);
    return {
      kind: each.kind,
      strength: each.strength,
      start: iso(utcOf(each.date, from, zone)),
      end: iso(utcOf(each.date, to, zone)),
      openEnd: false,
      evidence: null,
      confidence: 1,
      flags: [],
      from: index,
    };
  });
  const before = await currentWindows(ctx, thread.id);
  const analysisId = review.analysis_id ?? "";
  const fixed: Thread = { ...thread, zone, zone_source: "coordinator" };
  const time = at(now);
  const base: Statement[] = [
    statement(db, "UPDATE candidates SET zone = ?, zone_source = 'coordinator' WHERE id = ?", zone, thread.candidate_id),
    // The correction replaces every window the thread had.
    statement(db, "UPDATE windows SET current = 0 WHERE thread_id = ? AND current = 1", thread.id),
    ...windowRows(ctx, thread.id, analysisId, windows, "coordinator"),
    statement(db, "UPDATE analyses SET corrected_by = ?, corrected_at = ? WHERE id = ?", ctx.me.id, time, analysisId),
    statement(
      db,
      "INSERT INTO labels (id, analysis_id, before, after, by_id, at) VALUES (?, ?, ?, ?, ?, ?)",
      ctx.newId(),
      analysisId,
      // The example keeps the windows, not the candidate's words.
      JSON.stringify(before.map(({ kind, strength, start, end }) => ({ kind, strength, start, end }))),
      JSON.stringify(windows.map(({ kind, strength, start, end }) => ({ kind, strength, start, end }))),
      ctx.me.id,
      time,
    ),
    statement(db, "UPDATE reviews SET status = 'handled', handled_by = ?, handled_name = ?, handled_at = ?, version = version + 1 WHERE id = ? AND version = ?", ctx.me.id, ctx.me.name, time, key, version),
    // A draft that asked the candidate for what the coordinator has now supplied is withdrawn.
    statement(db, "UPDATE outbox SET status = 'withdrawn', version = version + 1 WHERE thread_id = ? AND kind = 'follow_up' AND status = 'waiting'", thread.id),
    ...logged(ctx, "windows_corrected", thread.id, { reviewId: key, windows: windows.length }),
  ];
  const panel = await loadPanel(ctx, fixed);
  const never = panel.people.filter((person) => !person.busy_at);
  if (never.length > 0)
    throw new Refused(
      409,
      `Busy times for ${never.map((person) => person.name).join(", ")} have never been filed, so no slot can be trusted. Ask your assistant to run the scheduling helper, then correct the windows again.`,
    );
  const planned = await planOffer(ctx, fixed, windows, analysisId || null, { useOnFile: true });
  if (planned.kind === "drafted") {
    await db.batch([...base, ...planned.statements]);
    return { result: "offer_drafted", draftId: planned.draftId };
  }
  if (planned.kind === "stalled") {
    await db.batch([...base, ...planned.statements]);
    return { result: "stalled", reasons: ["The most offers allowed were already sent without a pick."] };
  }
  const reasons = planned.kind === "none" ? planned.reasons : ["The panel's busy times are not on file."];
  await db.batch([...base, reviewItem(ctx, thread.id, analysisId || null, reasons), statement(db, "UPDATE threads SET state = 'needs_review' WHERE id = ?", thread.id)]);
  return { result: "no_overlap", reasons };
}

/**
 * A coordinator changes which slots an offer draft holds (C2-05): each must be one the matching
 * still finds, and the draft's words are written again from the template. Permission: review.
 */
export async function changeOffer(ctx: Ctx, id: string, body: unknown) {
  need(ctx, "review");
  const { key } = part(id);
  const version = versionOf(body);
  const draft = await first<DraftRow>(ctx.db, "SELECT * FROM outbox WHERE id = ?", key);
  if (!draft || draft.kind !== "offer" || draft.status !== "waiting" || draft.version !== version) throw new Refused(409, STALE);
  const thread = await loadThread(ctx, draft.thread_id);
  if (!thread) throw new Refused(409, STALE);
  const chosen = (body as { slots?: unknown }).slots;
  if (!Array.isArray(chosen) || chosen.length < 1 || chosen.length > ctx.settings.SLOT_OPTIONS_PER_OFFER || !chosen.every((slot) => typeof slot === "string"))
    throw new Refused(400, `Choose 1 to ${ctx.settings.SLOT_OPTIONS_PER_OFFER} slots.`);
  const ordered = [...new Set(chosen as string[])].sort();
  const planned = await planOffer(ctx, thread, await currentWindows(ctx, thread.id), null, { useOnFile: true, only: ordered });
  if (planned.kind !== "drafted" || planned.slots.length !== ordered.length)
    throw new Refused(409, "One of those slots no longer fits the candidate and the panel. Choose again from the list.");
  await ctx.db.batch([...planned.statements, ...logged(ctx, "offer_changed", thread.id, { slots: ordered })]);
  return { result: "offer_drafted", draftId: planned.draftId };
}

/** Every slot that fits a thread just now, for a coordinator or an assistant. Permission: read. */
export async function slotSearch(ctx: Ctx, threadId: string) {
  need(ctx, "read", "review", "admin");
  const thread = await loadThread(ctx, threadId);
  if (!thread) throw new Refused(404, "There is no such thread.");
  if (!thread.zone) return { slots: [], reasons: ["Missing time zone: set the candidate's time zone first."], availability: [] };
  const panel = await loadPanel(ctx, thread);
  const matched = findSlots({
    windows: await currentWindows(ctx, thread.id),
    zone: thread.zone,
    minutes: thread.minutes,
    panel: panel.panel,
    now: ctx.now,
    earliest: thread.earliest,
    latest: thread.latest,
    settings: ctx.settings,
  });
  return {
    slots: matched.fitting.map((slot) => ({ id: slot.id, startUtc: slot.id, label: shortLabel(slot.start, thread.zone!), reason: slot.reason, preferred: slot.preferred })),
    reasons: matched.reasons,
    // How fresh the busy times behind these slots are, by interviewer.
    availability: panel.people.map((person) => ({ interviewer: person.name, filedAt: person.busy_at, old: panel.stale.includes(person) })),
  };
}

