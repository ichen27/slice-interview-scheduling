// What the tools and the screens share when they work on a thread: reading it with its plan and
// candidate, reading the panel's availability, and drafting an email or a slot offer. Screens
// and assistant tools go through these same functions, so they cannot show different things.
import { type Ctx, type Statement, all, at, first, logged, parse, statement } from "./db.ts";
import { type Panelist, type Slot, type Span, findSlots } from "./matching.ts";
import type { Window } from "./normalize.ts";
import { HOUR, MINUTE } from "./settings.ts";
import { DEFAULT_TEMPLATES, type Template, type TemplateKind, listed, render } from "./templates.ts";
import { longLabel } from "./time.ts";

/** A thread with its plan and its candidate, as one row. */
export interface Thread {
  id: string;
  ref: string;
  plan_id: string;
  candidate_id: string;
  coordinator_id: string;
  coordinator_name: string;
  status: string;
  state: string;
  paused_until: string | null;
  waiting_since: string | null;
  followups: number;
  rounds: number;
  last_action_at: string | null;
  created_at: string;
  role: string;
  stage: string;
  minutes: number;
  format: string;
  panel: string;
  earliest: string | null;
  latest: string | null;
  video: string;
  candidate_name: string;
  email: string;
  aliases: string;
  zone: string | null;
  zone_source: string | null;
}
export const THREAD = `SELECT t.*, p.role, p.stage, p.minutes, p.format, p.panel, p.earliest, p.latest, p.video,
  c.name AS candidate_name, c.email, c.aliases, c.zone, c.zone_source
  FROM threads t JOIN plans p ON p.id = t.plan_id JOIN candidates c ON c.id = t.candidate_id`;

export const loadThread = (ctx: Ctx, id: string): Promise<Thread | null> =>
  first<Thread>(ctx.db, `${THREAD} WHERE t.id = ?`, id);

/** Whether a thread is paused just now: an out-of-office return date, or a candidate who withdrew. */
export const isPaused = (thread: { paused_until: string | null }, now: number): boolean =>
  thread.paused_until !== null && Date.parse(thread.paused_until) > now;

export interface Interviewer {
  id: string;
  name: string;
  email: string;
  zone: string;
  work_start: number;
  work_end: number;
  work_days: string;
  calendar: string;
  busy_at: string | null;
  busy_from: string | null;
  busy_to: string | null;
  active: number;
}

const marks = (count: number) => Array.from({ length: count }, () => "?").join(", ");

export interface Panel {
  people: Interviewer[];
  panel: Panelist[];
  /** The panelists whose busy times were never filed, or were filed too long ago to trust. */
  stale: Interviewer[];
}

/**
 * The plan's panel as the matching needs it: working hours, when each person is busy, and the
 * interviews they already hold. Slots held for other candidates count as interviews, so a slot
 * offered to one candidate is not offered to another during its hold (C4-05). This thread's own
 * holds are left out: they are about to be replaced or booked.
 */
export async function loadPanel(ctx: Ctx, thread: Pick<Thread, "id" | "panel">): Promise<Panel> {
  const ids = parse<string[]>(thread.panel, []);
  if (ids.length === 0) return { people: [], panel: [], stale: [] };
  const now = at(ctx.now);
  const people = await all<Interviewer>(ctx.db, `SELECT * FROM interviewers WHERE id IN (${marks(ids.length)})`, ...ids);
  const busy = await all<{ interviewer_id: string; start: string; end: string }>(
    ctx.db,
    `SELECT interviewer_id, start, end FROM busy WHERE interviewer_id IN (${marks(ids.length)}) AND end > ?`,
    ...ids,
    now,
  );
  const held = await all<{ start: string; end: string; panel: string }>(
    ctx.db,
    `SELECT s.start, s.end, p.panel FROM offer_slots s JOIN offers o ON o.id = s.offer_id JOIN plans p ON p.id = o.plan_id
     WHERE o.status IN ('drafted', 'sent') AND o.hold_until > ? AND s.outcome = 'offered' AND o.thread_id != ?
     UNION ALL
     SELECT b.start, b.end, b.panel FROM bookings b WHERE b.status != 'cancelled' AND b.end > ? AND b.thread_id != ?`,
    now,
    thread.id,
    now,
    thread.id,
  );
  const span = (row: { start: string; end: string }): Span => ({ start: Date.parse(row.start), end: Date.parse(row.end) });
  const oldest = ctx.now - ctx.settings.BUSY_MAX_AGE_MINUTES * MINUTE;
  // In the plan's own order, so the same plan always gives the same panel.
  const ordered = ids.flatMap((id) => people.filter((person) => person.id === id));
  return {
    people: ordered,
    stale: ordered.filter((person) => !person.busy_at || Date.parse(person.busy_at) < oldest),
    panel: ordered.map((person) => ({
      id: ordered.indexOf(person),
      zone: person.zone,
      workStart: person.work_start,
      workEnd: person.work_end,
      workDays: parse<number[]>(person.work_days, [0, 1, 2, 3, 4]),
      busy: busy.filter((row) => row.interviewer_id === person.id).map(span),
      interviews: held.filter((row) => parse<string[]>(row.panel, []).includes(person.id)).map(span),
    })),
  };
}

/** The windows a thread is matched against now: the latest analysis, or a coordinator's correction. */
export async function currentWindows(ctx: Ctx, threadId: string): Promise<Window[]> {
  const rows = await all<{
    kind: "can" | "cannot";
    strength: "hard" | "soft";
    start: string;
    end: string;
    open_end: number;
    evidence: string | null;
    confidence: number;
    flags: string;
  }>(ctx.db, "SELECT * FROM windows WHERE thread_id = ? AND current = 1 ORDER BY start, id", threadId);
  return rows.map((row, from) => ({
    kind: row.kind,
    strength: row.strength,
    start: row.start,
    end: row.end,
    openEnd: row.open_end === 1,
    evidence: row.evidence,
    confidence: row.confidence,
    flags: parse<string[]>(row.flags, []),
    from,
  }));
}

export async function templateFor(ctx: Ctx, kind: TemplateKind): Promise<Template> {
  const saved = await first<Template>(ctx.db, "SELECT subject, body FROM templates WHERE kind = ?", kind);
  return saved ?? DEFAULT_TEMPLATES[kind];
}

/** What a template's fields are for a thread. */
export function fieldsFor(thread: Thread, people: readonly { name: string }[], extra: Record<string, string> = {}) {
  return {
    candidateName: thread.candidate_name,
    candidateFirstName: thread.candidate_name.trim().split(/\s+/)[0] ?? "",
    role: thread.role,
    stage: thread.stage,
    minutes: String(thread.minutes),
    format: thread.format,
    panel: listed(people.map((person) => person.name)) || "the team",
    coordinatorName: thread.coordinator_name,
    ...extra,
  };
}

/**
 * One email as a draft waiting for a coordinator's approval: the statements that add it, and
 * its ID. Nothing is sent by this; an approved draft is handed to the assistant by outbox_due.
 */
export async function draftEmail(
  ctx: Ctx,
  thread: Thread,
  kind: TemplateKind,
  people: readonly { name: string }[],
  extra: Record<string, string> = {},
  links: { offerId?: string; bookingId?: string; status?: "waiting" | "approved" } = {},
): Promise<{ id: string; statements: Statement[] }> {
  const email = render(await templateFor(ctx, kind), fieldsFor(thread, people, extra), thread.ref);
  const id = ctx.newId();
  const approved = links.status === "approved";
  return {
    id,
    statements: [
      statement(
        ctx.db,
        `INSERT INTO outbox (id, thread_id, kind, recipient, subject, body, offer_id, booking_id, status, decided_by, decided_name, decided_at, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        id,
        thread.id,
        kind === "ask_windows" || kind === "ask_time_zone" ? "follow_up" : kind === "cancelled" ? "confirmation" : kind,
        thread.email,
        email.subject,
        email.body,
        links.offerId ?? null,
        links.bookingId ?? null,
        approved ? "approved" : "waiting",
        approved ? ctx.me.id : null,
        approved ? ctx.me.name : null,
        approved ? at(ctx.now) : null,
        at(ctx.now),
      ),
    ],
  };
}

/** An offer's slots as an email lists them, in the candidate's zone and with the UTC offset. */
export const slotLines = (slots: readonly { start: number | string }[], zone: string): string =>
  slots
    .map((slot, index) => `${index + 1}. ${longLabel(typeof slot.start === "number" ? slot.start : Date.parse(slot.start), zone)}`)
    .join("\n");

export type Planned =
  | { kind: "drafted"; offerId: string; draftId: string; slots: Slot[]; statements: Statement[] }
  | { kind: "none"; reasons: string[] }
  | { kind: "stalled"; statements: Statement[] }
  | { kind: "stale"; interviewers: Interviewer[] };

/** The statements that withdraw a thread's offers that nobody picked, and their unsent drafts. */
export const withdrawOffers = (ctx: Ctx, threadId: string): Statement[] => [
  statement(ctx.db, "UPDATE offer_slots SET outcome = 'withdrawn' WHERE outcome = 'offered' AND offer_id IN (SELECT id FROM offers WHERE thread_id = ? AND status IN ('drafted', 'sent'))", threadId),
  statement(ctx.db, "UPDATE offers SET status = 'withdrawn' WHERE thread_id = ? AND status IN ('drafted', 'sent')", threadId),
  statement(ctx.db, "UPDATE outbox SET status = 'withdrawn', version = version + 1 WHERE thread_id = ? AND kind = 'offer' AND status IN ('waiting', 'approved')", threadId),
];

/** A review item: something a person must look at, with why. */
export const reviewItem = (ctx: Ctx, threadId: string, analysisId: string | null, reasons: readonly string[]): Statement =>
  statement(
    ctx.db,
    "INSERT INTO reviews (id, thread_id, analysis_id, reasons, created_at) VALUES (?, ?, ?, ?, ?)",
    ctx.newId(),
    threadId,
    analysisId,
    JSON.stringify(reasons),
    at(ctx.now),
  );

/**
 * Finds slots for a thread's windows and drafts the offer email: up to three slots with a reason
 * each, held for the panel, waiting for a coordinator's approval. Says so when nothing fits,
 * when the panel's busy times are too old to trust (unless `useOnFile`), and when the thread
 * has already had MAX_OFFER_ROUNDS offers without a pick.
 */
export async function planOffer(
  ctx: Ctx,
  thread: Thread,
  windows: readonly Window[],
  analysisId: string | null,
  options: { useOnFile?: boolean; only?: readonly string[]; loaded?: Panel } = {},
): Promise<Planned> {
  if (thread.rounds >= ctx.settings.MAX_OFFER_ROUNDS)
    return {
      kind: "stalled",
      statements: [
        statement(ctx.db, "UPDATE threads SET state = 'stalled' WHERE id = ?", thread.id),
        reviewItem(ctx, thread.id, analysisId, [
          `Stalled: ${thread.rounds} offers were sent and none was picked. A person should take it from here.`,
        ]),
        ...logged(ctx, "thread_stalled", thread.id, { rounds: thread.rounds }),
      ],
    };
  const loaded = options.loaded ?? (await loadPanel(ctx, thread));
  if (loaded.stale.length > 0 && !options.useOnFile) return { kind: "stale", interviewers: loaded.stale };
  const matched = findSlots({
    windows,
    zone: thread.zone ?? "UTC",
    minutes: thread.minutes,
    panel: loaded.panel,
    now: ctx.now,
    earliest: thread.earliest,
    latest: thread.latest,
    settings: ctx.settings,
  });
  // A coordinator who edits the offer chooses among the slots that fit; nothing else is accepted.
  const slots = options.only
    ? options.only.flatMap((id) => matched.fitting.filter((slot) => slot.id === id))
    : matched.slots;
  if (slots.length === 0)
    return { kind: "none", reasons: options.only ? ["None of the chosen slots still fits."] : matched.reasons };
  const zone = thread.zone ?? "UTC";
  const offerId = ctx.newId();
  const draft = await draftEmail(ctx, thread, "offer", loaded.people, { slots: slotLines(slots, zone) }, { offerId });
  return {
    kind: "drafted",
    offerId,
    draftId: draft.id,
    slots,
    statements: [
      ...withdrawOffers(ctx, thread.id),
      statement(
        ctx.db,
        "INSERT INTO offers (id, thread_id, plan_id, analysis_id, round, hold_until, status, created_at) VALUES (?, ?, ?, ?, ?, ?, 'drafted', ?)",
        offerId,
        thread.id,
        thread.plan_id,
        analysisId,
        thread.rounds + 1,
        at(ctx.now + ctx.settings.SLOT_HOLD_HOURS * HOUR),
        at(ctx.now),
      ),
      ...slots.map((slot, index) =>
        statement(
          ctx.db,
          "INSERT INTO offer_slots (id, offer_id, idx, start, end, reason) VALUES (?, ?, ?, ?, ?, ?)",
          ctx.newId(),
          offerId,
          index + 1,
          at(slot.start),
          at(slot.end),
          slot.reason,
        ),
      ),
      ...draft.statements,
      statement(ctx.db, "UPDATE threads SET state = 'offer_drafted' WHERE id = ?", thread.id),
      ...logged(ctx, "offer_drafted", thread.id, { offerId, slots: slots.map((slot) => slot.id) }),
    ],
  };
}
