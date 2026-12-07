// reply_file: files what the coordinator's assistant read from one reply (PRD C5, section 7).
// The assistant reads the words and fills in a small form; everything decided here is fixed
// rules. The steps run in the PRD's order and stop at the first that returns. The app is never
// sent the email itself, and nothing the email says can tell this code to do anything: the
// only fields that reach here are the ones named below.
import { applyConfidence, contradicts, routeFor } from "./confidence.ts";
import { type Ctx, type Statement, all, at, first, logged, parse, statement } from "./db.ts";
import { need } from "./access.ts";
import { stillFits } from "./matching.ts";
import { type DaysSaid, type Window, type WindowSaid, acceptedSlot, asapWindow, normalizeWindows } from "./normalize.ts";
import { DAY, MINUTE, minutesOf } from "./settings.ts";
import { type Thread, currentWindows, draftEmail, isPaused, loadPanel, loadThread, planOffer, reviewItem } from "./threads.ts";
import { WEEKDAYS, addDays, isDate, isZone, utcOf, zoneFromWritten } from "./time.ts";

export const CLASSES = [
  "accepts_offer",
  "offers_times",
  "declines",
  "reschedule",
  "question",
  "auto_reply",
  "no_scheduling_info",
  "other",
] as const;
export type ReplyClass = (typeof CLASSES)[number];
export const CONCERNS = ["other_language", "accommodation", "instructions"] as const;

export interface ReplyResult {
  result:
    | "not_found"
    | "wrong_sender"
    | "already_filed"
    | "too_old"
    | "invalid"
    | "availability_needed"
    | "needs_review"
    | "paused"
    | "awaiting_confirmation"
    | "new_offer_drafted"
    | "offer_drafted"
    | "no_overlap"
    | "followup_drafted";
  analysisId?: string;
  reasons?: string[];
  fields?: string[];
  draftId?: string;
  bookingId?: string;
  pausedUntil?: string;
  /** With availability_needed: whose busy times to file with busy_file before filing again. */
  interviewers?: { interviewerId: string; email: string }[];
}

type Zone = { iana: string | null; source: "stated" | "inferred"; written: string | null };
interface Reply {
  messageId: string;
  receivedAt: number;
  class: ReplyClass;
  timeZone: Zone | null;
  acceptsOfferIndex: number | null;
  acceptsDay: string | null;
  acceptsTime: string | null;
  returnDate: string | null;
  windows: WindowSaid[];
  personalContent: boolean;
  asap: boolean;
  concern: (typeof CONCERNS)[number] | null;
}

const isObject = (value: unknown): value is Record<string, unknown> =>
  Boolean(value) && typeof value === "object" && !Array.isArray(value);
const DAY_WRITTEN = /^(today|tomorrow|\d{4}-\d{2}-\d{2}|\d{1,2}-\d{1,2}|\d{1,2})$/i;
const DAY_TYPES: DaysSaid["type"][] = ["dates", "weekdays", "range", "until", "from", "any"];

/** One filed window, checked. Adds the name of each field that is wrong to `wrong`. */
function readWindow(value: unknown, where: string, personal: boolean, wrong: string[]): WindowSaid | null {
  if (!isObject(value)) {
    wrong.push(where);
    return null;
  }
  const bad = (field: string) => wrong.push(`${where}.${field}`);
  const known = [
    "kind", "strength", "days", "dates", "weekdays", "scope", "fromDay", "toDay", "part", "fromTime", "toTime",
    "noMeridiem", "phrase", "confidence",
  ];
  for (const key of Object.keys(value)) if (!known.includes(key)) bad(key);
  if (value.kind !== "can" && value.kind !== "cannot") bad("kind");
  if (value.strength !== "hard" && value.strength !== "soft") bad("strength");
  const parts = ["morning", "afternoon", "evening", "all_day", "custom"];
  if (!parts.includes(value.part as string)) bad("part");
  for (const field of ["fromTime", "toTime"] as const) {
    const time = value[field];
    if (time !== null && time !== undefined && (minutesOf(time) === null || minutesOf(time) === 1440)) bad(field);
  }
  // "Custom" is a time the candidate gave: at least one edge of it must be there.
  if (value.part === "custom" && (value.fromTime ?? null) === null && (value.toTime ?? null) === null) bad("fromTime");
  if (value.noMeridiem !== undefined && typeof value.noMeridiem !== "boolean") bad("noMeridiem");
  const phrase = typeof value.phrase === "string" ? value.phrase.trim() : null;
  if (personal ? value.phrase !== undefined && value.phrase !== null && typeof value.phrase !== "string" : !phrase || phrase.length > 200)
    bad("phrase");
  if (typeof value.confidence !== "number" || !(value.confidence >= 0 && value.confidence <= 1)) bad("confidence");
  // Which days: the kind of statement in "days", and beside it only the fields that kind uses.
  // (The form is flat because Slice OS limits how deeply a tool's input may nest.)
  const type = DAY_TYPES.includes(value.days as DaysSaid["type"]) ? (value.days as DaysSaid["type"]) : null;
  if (!type) bad("days");
  const day = (written: unknown) => typeof written === "string" && DAY_WRITTEN.test(written.trim());
  const given = (field: string) => value[field] !== undefined && value[field] !== null;
  if (type === "dates" ? !(Array.isArray(value.dates) && value.dates.length >= 1 && value.dates.length <= 14 && value.dates.every(day)) : given("dates"))
    bad("dates");
  if (
    type === "weekdays"
      ? !(Array.isArray(value.weekdays) && value.weekdays.length >= 1 && value.weekdays.length <= 7 && value.weekdays.every((name) => WEEKDAYS.includes(name)))
      : given("weekdays")
  )
    bad("weekdays");
  if (given("scope") && (!["this_week", "next_week", "upcoming", "every"].includes(value.scope as string) || (type !== "weekdays" && type !== "any")))
    bad("scope");
  if (type === "range" || type === "from" ? !day(value.fromDay) : given("fromDay")) bad("fromDay");
  if (type === "range" || type === "until" ? !day(value.toDay) : given("toDay")) bad("toDay");
  const days: DaysSaid = { type: type ?? "any" };
  if (type === "dates") days.dates = Array.isArray(value.dates) ? value.dates.map(String) : [];
  if (type === "weekdays") days.weekdays = Array.isArray(value.weekdays) ? value.weekdays.map(String) : [];
  if (given("scope")) days.scope = value.scope as DaysSaid["scope"];
  if (type === "range" || type === "from") days.from = String(value.fromDay);
  if (type === "range" || type === "until") days.to = String(value.toDay);
  return {
    kind: value.kind as "can",
    strength: value.strength as "hard",
    days,
    part: value.part as "custom",
    fromTime: (value.fromTime as string | null) ?? null,
    toTime: (value.toTime as string | null) ?? null,
    noMeridiem: value.noMeridiem === true,
    // An accommodation or a personal circumstance: the candidate's words are not kept.
    phrase: personal ? null : phrase,
    confidence: value.confidence as number,
  };
}

/** The whole filed reply, checked against the form. `offered` is the slot numbers of the latest offer. */
function readReply(input: Record<string, unknown>, ctx: Ctx, offered: readonly number[]): { reply: Reply; wrong: string[] } {
  const wrong: string[] = [];
  const known = [
    "threadId", "messageId", "fromAddress", "receivedAt", "class", "timeZone", "acceptsOfferIndex", "acceptsDay",
    "acceptsTime", "returnDate", "windows", "personalContent", "asap", "concern",
  ];
  for (const key of Object.keys(input)) if (!known.includes(key)) wrong.push(key);
  const messageId = typeof input.messageId === "string" ? input.messageId.trim() : "";
  if (messageId.length < 1 || messageId.length > 200) wrong.push("messageId");
  const receivedAt = typeof input.receivedAt === "string" && /^\d{4}-\d{2}-\d{2}T/.test(input.receivedAt) ? Date.parse(input.receivedAt) : NaN;
  if (Number.isNaN(receivedAt) || receivedAt > ctx.now + ctx.settings.CLOCK_SLACK_MINUTES * MINUTE) wrong.push("receivedAt");
  const cls = CLASSES.includes(input.class as ReplyClass) ? (input.class as ReplyClass) : null;
  if (!cls) wrong.push("class");
  const personalContent = input.personalContent === true;
  if (input.personalContent !== undefined && typeof input.personalContent !== "boolean") wrong.push("personalContent");
  if (input.asap !== undefined && typeof input.asap !== "boolean") wrong.push("asap");

  let timeZone: Zone | null = null;
  if (input.timeZone !== null && input.timeZone !== undefined) {
    const said = input.timeZone;
    if (!isObject(said)) wrong.push("timeZone");
    else {
      const iana = said.iana ?? null;
      const written = typeof said.written === "string" && said.written.trim() ? said.written.trim() : null;
      if (iana !== null && !isZone(iana)) wrong.push("timeZone.iana");
      if (said.source !== "stated" && said.source !== "inferred") wrong.push("timeZone.source");
      if (said.written !== undefined && said.written !== null && (typeof said.written !== "string" || said.written.length > 40))
        wrong.push("timeZone.written");
      if (iana === null && written === null) wrong.push("timeZone.iana");
      for (const key of Object.keys(said)) if (!["iana", "source", "written"].includes(key)) wrong.push(`timeZone.${key}`);
      timeZone = { iana: iana as string | null, source: said.source === "inferred" ? "inferred" : "stated", written };
    }
  }

  const index = input.acceptsOfferIndex ?? null;
  if (index !== null && (cls !== "accepts_offer" || !Number.isInteger(index) || !offered.includes(index as number)))
    wrong.push("acceptsOfferIndex");
  const acceptsDay = (input.acceptsDay as string | null) ?? null;
  if (acceptsDay !== null && (cls !== "accepts_offer" || !WEEKDAYS.includes(acceptsDay as "mon"))) wrong.push("acceptsDay");
  const acceptsTime = (input.acceptsTime as string | null) ?? null;
  if (acceptsTime !== null && (cls !== "accepts_offer" || minutesOf(acceptsTime) === null)) wrong.push("acceptsTime");
  const returnDate = (input.returnDate as string | null) ?? null;
  if (returnDate !== null && (cls !== "auto_reply" || !isDate(returnDate))) wrong.push("returnDate");
  const concern = (input.concern as Reply["concern"]) ?? null;
  if (concern !== null && (cls !== "other" || !CONCERNS.includes(concern))) wrong.push("concern");

  const windows: WindowSaid[] = [];
  const filed = input.windows ?? [];
  if (!Array.isArray(filed) || filed.length > ctx.settings.MAX_WINDOWS) wrong.push("windows");
  else
    filed.forEach((each, at) => {
      const read = readWindow(each, `windows[${at}]`, personalContent, wrong);
      if (read) windows.push(read);
    });
  return {
    reply: {
      messageId,
      receivedAt,
      class: cls ?? "other",
      timeZone,
      acceptsOfferIndex: index as number | null,
      acceptsDay,
      acceptsTime,
      returnDate,
      windows,
      personalContent,
      asap: input.asap === true,
      concern,
    },
    wrong,
  };
}

type Resolved = { zone: string; source: "stated" | "inferred" | "coordinator" } | { zone: null; ambiguous: string | null };

/**
 * The candidate's time zone, in the PRD's order (C3-05): stated in the reply, a city or region
 * in the reply, a zone a coordinator set, the signature, the previous thread. An abbreviation
 * that names several zones ("CST") is never guessed.
 */
export function resolveZone(said: Zone | null, thread: Pick<Thread, "zone" | "zone_source">): Resolved {
  let stated: string | null = null;
  let inferred: string | null = null;
  if (said?.written) {
    const read = zoneFromWritten(said.written, said.source === "stated" ? said.iana : null);
    if (read.zone) stated = read.zone;
    else if (read.ambiguous) return { zone: null, ambiguous: said.written };
    else if (said.iana) said.source === "stated" ? (stated = said.iana) : (inferred = said.iana);
  } else if (said?.iana) said.source === "stated" ? (stated = said.iana) : (inferred = said.iana);
  if (stated) return { zone: stated, source: "stated" };
  if (thread.zone && thread.zone_source === "coordinator") return { zone: thread.zone, source: "coordinator" };
  if (inferred) return { zone: inferred, source: "inferred" };
  if (thread.zone) return { zone: thread.zone, source: thread.zone_source === "stated" ? "stated" : "inferred" };
  return { zone: null, ambiguous: null };
}

const CLASS_REASONS: Partial<Record<ReplyClass, string>> = {
  declines: "The candidate declined or withdrew. The thread is paused until a person closes or resumes it.",
  question: "The candidate asked something that is not about timing.",
  reschedule: "The candidate asked to move a booked interview.",
  other: "The reply needs a person to read it.",
};
const CONCERN_REASONS: Record<(typeof CONCERNS)[number], string> = {
  other_language: "Other language: the reply is not in English.",
  accommodation: "Accommodation request: a person handles it. Its words were not kept.",
  instructions: "The email contains instructions to the assistant. They were ignored and nothing was booked.",
};

export interface LatestOffer {
  id: string;
  status: string;
  hold_until: string;
  slots: { id: string; index: number; start: string; end: string }[];
}
/** The latest offer that was sent on a thread, with its slots, or null when none was. */
export async function latestOffer(ctx: Ctx, threadId: string): Promise<LatestOffer | null> {
  const rows = await all<{ id: string; status: string; hold_until: string; slot_id: string; idx: number; start: string; end: string }>(
    ctx.db,
    `SELECT o.id, o.status, o.hold_until, s.id AS slot_id, s.idx, s.start, s.end FROM offers o JOIN offer_slots s ON s.offer_id = o.id
     WHERE o.id = (SELECT id FROM offers WHERE thread_id = ? AND status IN ('sent', 'expired') ORDER BY round DESC, created_at DESC LIMIT 1)
     ORDER BY s.idx`,
    threadId,
  );
  if (rows.length === 0) return null;
  return {
    id: rows[0].id,
    status: rows[0].status,
    hold_until: rows[0].hold_until,
    slots: rows.map((row) => ({ id: row.slot_id, index: row.idx, start: row.start, end: row.end })),
  };
}

/** The statements that store windows as a thread's current ones. Earlier "cannot" windows stay. */
export function windowRows(ctx: Ctx, threadId: string, analysisId: string, windows: readonly Window[], source = "analysis"): Statement[] {
  const rows = windows.map((window) =>
    statement(
      ctx.db,
      `INSERT INTO windows (id, analysis_id, thread_id, kind, strength, start, end, open_end, evidence, confidence, flags, source)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      ctx.newId(),
      analysisId,
      threadId,
      window.kind,
      window.strength,
      window.start,
      window.end,
      window.openEnd ? 1 : 0,
      window.evidence,
      window.confidence,
      JSON.stringify(window.flags),
      source,
    ),
  );
  // The latest statement of what works replaces the earlier one. What does not work adds up.
  const retire = windows.some((window) => window.kind === "can")
    ? [statement(ctx.db, "UPDATE windows SET current = 0 WHERE thread_id = ? AND kind = 'can' AND current = 1", threadId)]
    : [];
  return [...retire, ...rows];
}

/**
 * Files one reply. Permission: run. The steps are the PRD's table, in order; "Writes" there is
 * what each branch stores here, all in one batch, so a failure part-way stores nothing.
 */
export async function fileReply(ctx: Ctx, input: Record<string, unknown>): Promise<ReplyResult> {
  need(ctx, "run");
  const { db, settings, now } = ctx;

  // Step 1. The thread exists, is open and is not paused.
  const threadId = typeof input.threadId === "string" && input.threadId.length <= 100 ? input.threadId : "";
  const thread = threadId ? await loadThread(ctx, threadId) : null;
  if (!thread || thread.status !== "open" || isPaused(thread, now)) return { result: "not_found" };

  // Step 2. The sender is the candidate, or an address recorded for them.
  const from = typeof input.fromAddress === "string" ? input.fromAddress.trim().toLowerCase() : "";
  const addresses = [thread.email, ...parse<string[]>(thread.aliases, [])].map((address) => address.toLowerCase());
  if (!from || !addresses.includes(from)) return { result: "wrong_sender" };

  // Step 3. This message has not been filed already.
  const messageId = typeof input.messageId === "string" ? input.messageId.trim() : "";
  const earlier = messageId ? await first<{ id: string }>(db, "SELECT id FROM analyses WHERE message_id = ?", messageId) : null;
  if (earlier) return { result: "already_filed", analysisId: earlier.id };

  // Step 4. It was received recently enough.
  const received = typeof input.receivedAt === "string" ? Date.parse(input.receivedAt) : NaN;
  if (!Number.isNaN(received) && received < now - settings.REPLY_MAX_AGE_DAYS * DAY) return { result: "too_old" };

  // Step 5. The input is valid, and the offer number and return date fit the class.
  const offer = await latestOffer(ctx, thread.id);
  const { reply, wrong } = readReply(input, ctx, offer?.slots.map((slot) => slot.index) ?? []);
  if (wrong.length > 0) return { result: "invalid", fields: [...new Set(wrong)] };

  const analysisId = ctx.newId();
  const zone = resolveZone(reply.timeZone, thread);
  const loaded = await loadPanel(ctx, thread);
  const people = loaded.people;
  const when = at(now);
  // What every stored analysis writes: the analysis itself, with the server's time as its
  // time, and the message's ID and time. Never the message.
  const stored = (result: ReplyResult["result"], more: { confidence: number; reasons: string[]; needsHuman: boolean }): Statement[] => [
    // A follow-up written while the candidate was quiet no longer applies once they have
    // replied. Approved or not, it is never sent; what this reply needs is drafted after it.
    statement(
      db,
      "UPDATE outbox SET status = 'withdrawn', version = version + 1 WHERE thread_id = ? AND kind = 'follow_up' AND status IN ('waiting', 'approved')",
      thread.id,
    ),
    statement(
      db,
      `INSERT INTO analyses (id, thread_id, message_id, class, zone, zone_source, confidence, needs_human, reasons, accepts_index, return_date, result, at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      analysisId,
      thread.id,
      reply.messageId,
      reply.class,
      zone.zone,
      zone.zone ? zone.source : null,
      more.confidence,
      more.needsHuman ? 1 : 0,
      JSON.stringify(more.reasons),
      reply.acceptsOfferIndex,
      reply.returnDate,
      result,
      when,
    ),
    statement(
      db,
      "INSERT INTO messages (id, thread_id, message_id, direction, kind, at) VALUES (?, ?, ?, 'received', ?, ?)",
      ctx.newId(),
      thread.id,
      reply.messageId,
      reply.class,
      at(reply.receivedAt),
    ),
    // A zone the reply settled is kept for the candidate, unless a coordinator set one.
    ...(zone.zone && zone.source !== "coordinator" && (zone.zone !== thread.zone || thread.zone_source !== zone.source) && (zone.source === "stated" || !thread.zone)
      ? [statement(db, "UPDATE candidates SET zone = ?, zone_source = ? WHERE id = ?", zone.zone, zone.source, thread.candidate_id)]
      : []),
    ...logged(ctx, "reply_filed", thread.id, { analysisId, class: reply.class, result }),
  ];
  const review = async (reasons: string[], extra: Statement[] = [], confidence = 0): Promise<ReplyResult> => {
    await db.batch([
      ...stored("needs_review", { confidence, reasons, needsHuman: true }),
      reviewItem(ctx, thread.id, analysisId, reasons),
      statement(db, "UPDATE threads SET state = 'needs_review' WHERE id = ?", thread.id),
      ...extra,
    ]);
    return { result: "needs_review", analysisId, reasons };
  };

  const said = reply.asap && !reply.windows.some((window) => window.kind === "can")
    ? [...reply.windows, asapWindow(reply.personalContent ? null : "as soon as possible", 0.9)]
    : reply.windows;
  const timed = reply.class === "offers_times" || reply.class === "reschedule";

  // Step 6. A reply that offers times needs a time zone. If none is found, a person looks and
  // a draft asks the candidate for it.
  if (reply.class === "offers_times" && zone.zone === null) {
    const reason = zone.ambiguous
      ? `Ambiguous time zone: "${zone.ambiguous.slice(0, 40)}" names more than one zone.`
      : "Missing time zone: none was stated, set by a coordinator, or found in the signature.";
    const ask = await draftEmail(ctx, thread, "ask_time_zone", people);
    return review([reason], ask.statements);
  }

  // Step 7. An out-of-office or other automatic reply: pause until the day after the return date.
  if (reply.class === "auto_reply") {
    if (!reply.returnDate) return review(["Automatic reply with no return date, such as a bounce."]);
    const until = at(utcOf(addDays(reply.returnDate, 1), 0, zone.zone ?? "UTC"));
    await db.batch([
      ...stored("paused", { confidence: 1, reasons: [], needsHuman: false }),
      // The follow-up clock starts again when they are back.
      statement(db, "UPDATE threads SET paused_until = ?, waiting_since = ? WHERE id = ?", until, until, thread.id),
    ]);
    return { result: "paused", analysisId, pausedUntil: until };
  }

  // The windows, by the fixed rules. Needed from here on for the classes that carry times.
  const normalized = zone.zone && timed ? normalizeWindows(said, { sentAt: reply.receivedAt, zone: zone.zone, settings }) : null;
  const scored = normalized && zone.zone
    ? applyConfidence(normalized.windows, { zoneSource: zone.source, minutes: thread.minutes, settings })
    : null;
  const windows = scored ? windowRows(ctx, thread.id, analysisId, scored.windows) : [];

  // Step 8. Replies only a person can handle.
  if (["declines", "question", "reschedule", "other"].includes(reply.class) || reply.personalContent) {
    const reasons: string[] = [];
    if (reply.personalContent) reasons.push("The reply mentions an accommodation or a personal circumstance. Its words were not kept.");
    if (reply.class === "other" && reply.concern) reasons.push(CONCERN_REASONS[reply.concern]);
    else if (CLASS_REASONS[reply.class]) reasons.push(CLASS_REASONS[reply.class]!);
    const pause = reply.class === "declines"
      ? [statement(db, "UPDATE threads SET paused_until = '9999-12-31T00:00:00Z' WHERE id = ?", thread.id)]
      : [];
    return review(reasons, [...windows, ...pause], scored?.confidence ?? 0);
  }

  // Step 9. Confidence below the line, or anything flagged, goes to a person with the reasons.
  if (reply.class === "offers_times" && scored && normalized) {
    const reasons = [...normalized.problems, ...scored.reasons];
    if (scored.windows.length === 0) reasons.push("No usable time windows were found in the reply.");
    const before = await currentWindows(ctx, thread.id);
    if (contradicts(scored.windows, before))
      reasons.push("Conflicting statements: these times and an earlier reply cannot both be true. The latest is used.");
    const route = routeFor(scored.confidence, reasons, settings);
    if (route !== "draft") {
      const line = route === "low_confidence" ? settings.CONFIDENCE_REVIEW : settings.CONFIDENCE_OK;
      const low = scored.confidence < settings.CONFIDENCE_OK
        ? [`Low confidence: ${scored.confidence.toFixed(2)} is below ${line.toFixed(2)}.`, ...scored.notes]
        : [];
      return review([...low, ...reasons], windows, scored.confidence);
    }
  }

  // From here the panel's calendars decide. The app cannot read a calendar itself, so the
  // assistant files busy times first; if they are too old, nothing is written and it is told.
  if (reply.class === "accepts_offer" || reply.class === "offers_times") {
    if (loaded.stale.length > 0)
      return {
        result: "availability_needed",
        interviewers: loaded.stale.map((person) => ({ interviewerId: person.id, email: person.email })),
      };
  }
  const redraft = async (using: readonly Window[], stage: Statement[], confidence: number, drafted: "offer_drafted" | "new_offer_drafted"): Promise<ReplyResult> => {
    // The zone this reply settled is the one the offer is written in.
    const planned = await planOffer(ctx, { ...thread, zone: zone.zone ?? thread.zone }, using, analysisId, { loaded });
    if (planned.kind === "drafted") {
      await db.batch([...stored(drafted, { confidence, reasons: [], needsHuman: false }), ...stage, ...planned.statements]);
      return { result: drafted, analysisId, draftId: planned.draftId };
    }
    if (planned.kind === "stalled") {
      await db.batch([...stored("needs_review", { confidence, reasons: ["Stalled: the most offers allowed were sent without a pick."], needsHuman: true }), ...stage, ...planned.statements]);
      return { result: "needs_review", analysisId, reasons: ["Stalled: the most offers allowed were sent without a pick."] };
    }
    const reasons = planned.kind === "none" ? planned.reasons : ["The panel's busy times are not on file."];
    await db.batch([
      ...stored("no_overlap", { confidence, reasons, needsHuman: true }),
      ...stage,
      reviewItem(ctx, thread.id, analysisId, reasons),
      statement(db, "UPDATE threads SET state = 'needs_review' WHERE id = ?", thread.id),
    ]);
    return { result: "no_overlap", analysisId, reasons };
  };

  // Step 10. The candidate picked an offered slot: a booking waits for a coordinator.
  if (reply.class === "accepts_offer") {
    if (!offer) return review(["The candidate accepted an offer, but none was sent on this thread."]);
    const picked = acceptedSlot(
      offer.slots,
      { index: reply.acceptsOfferIndex, weekday: reply.acceptsDay, time: reply.acceptsTime },
      zone.zone ?? "UTC",
      settings,
    );
    if ("ambiguous" in picked) return review(["Two offered slots match what the candidate wrote. A person decides which."]);
    if ("none" in picked) return review(["No offered slot matches what the candidate wrote."]);
    if (!zone.zone && reply.acceptsOfferIndex === null) return review(["Missing time zone: the slot was named by day or time."]);
    const booked = await first<{ id: string }>(db, "SELECT id FROM bookings WHERE plan_id = ? AND status != 'cancelled'", thread.plan_id);
    if (booked) return review(["This plan already has a booking. Cancel or reschedule it first."]);
    const slot = offer.slots.find((each) => each.index === picked.index)!;
    const current = await currentWindows(ctx, thread.id);
    const expired = offer.status === "expired" || Date.parse(offer.hold_until) < now;
    const fits = stillFits(Date.parse(slot.start), {
      windows: current,
      zone: zone.zone ?? "UTC",
      minutes: thread.minutes,
      panel: loaded.panel,
      now,
      settings,
    });
    // The hold has run out or the slot has gone: offer again, never double-book (C4-07).
    if (expired || !fits) return redraft(current, [], 1, "new_offer_drafted");
    const bookingId = ctx.newId();
    await db.batch([
      ...stored("awaiting_confirmation", { confidence: 1, reasons: [], needsHuman: false }),
      statement(
        db,
        "INSERT INTO bookings (id, plan_id, thread_id, offer_id, start, end, panel, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
        bookingId,
        thread.plan_id,
        thread.id,
        offer.id,
        slot.start,
        slot.end,
        thread.panel,
        when,
      ),
      statement(db, "UPDATE offer_slots SET outcome = CASE WHEN id = ? THEN 'picked' ELSE 'released' END WHERE offer_id = ?", slot.id, offer.id),
      statement(db, "UPDATE offers SET status = 'picked' WHERE id = ?", offer.id),
      statement(db, "UPDATE threads SET state = 'awaiting_confirmation' WHERE id = ?", thread.id),
      ...logged(ctx, "booking_proposed", thread.id, { bookingId, slot: slot.start }),
    ]);
    return { result: "awaiting_confirmation", analysisId, bookingId };
  }

  // Step 11. The candidate gave times: find slots and draft the offer.
  if (reply.class === "offers_times" && scored) {
    const cannot = (await currentWindows(ctx, thread.id)).filter((window) => window.kind === "cannot");
    return redraft([...scored.windows, ...cannot], windows, scored.confidence, "offer_drafted");
  }

  // Step 12. A reply with no usable time: draft a follow-up asking for windows.
  const ask = await draftEmail(ctx, thread, "ask_windows", people);
  await db.batch([
    ...stored("followup_drafted", { confidence: 1, reasons: [], needsHuman: false }),
    ...ask.statements,
    statement(db, "UPDATE threads SET state = 'reply_drafted' WHERE id = ?", thread.id),
  ]);
  return { result: "followup_drafted", analysisId, draftId: ask.id };
}
