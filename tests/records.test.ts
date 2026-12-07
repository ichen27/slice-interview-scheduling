// The shared record (PRD C1), the pipeline and thread views (C2), and booking rules (C4) that
// need a database: each test is named for the requirement's own "how we know it works".
import assert from "node:assert/strict";
import { test } from "node:test";
import { adminView, deleteCandidate, loadSamples, readLog, removeSamples, resolveDuplicate, saveSettings, saveTemplate } from "../server/admin.ts";
import { busyFile, outboxDue, outboxFile, schedulingDue } from "../server/helper.ts";
import {
  addCandidate,
  addPlan,
  cancelBooking,
  candidateHistory,
  closeThread,
  findAgain,
  followUps,
  interviewers,
  pauseThread,
  pipeline,
  resumeThread,
  saveInterviewer,
  threadView,
} from "../server/records.ts";
import { fileReply } from "../server/reply.ts";
import { decide, queue } from "../server/review.ts";
import { ALEX, DAY, HOUR, JORDAN, LocalDatabase, MINUTE, NOW, PEOPLE, SAM, as, at, refusal, reply, said, sampled } from "./support.ts";

const coordinator = (db: LocalDatabase, now = NOW) => as(db, PEOPLE.coordinator, now);
const helper = (db: LocalDatabase, now = NOW) => as(db, PEOPLE.helper, now);
const admin = (db: LocalDatabase, now = NOW) => as(db, PEOPLE.admin, now);
const approveAll = async (db: LocalDatabase, now: number) => {
  const ctx = await coordinator(db, now);
  for (const item of (await queue(ctx)).items) if (item.type !== "reply") await decide(ctx, item.id, { decision: "approved", version: item.version });
};
/** Sends everything approved, as the assistant would, and files each send. */
const sendAll = async (db: LocalDatabase, now: number) => {
  const ctx = await helper(db, now);
  for (const item of (await outboxDue(ctx, {})).items)
    await outboxFile(ctx, { outboxId: item.outboxId, sentAt: at(now), ...(item.kind === "calendar_event" ? { calendarEventId: `event-${item.outboxId}` } : { sentMessageId: `sent-${item.outboxId}@mail.example.com` }) });
};
/** Alex from outreach to a booking that is on the calendar. Returns the time it finished. */
async function booked(db: LocalDatabase): Promise<number> {
  await fileReply(await helper(db), reply({ windows: [said(), said({ weekdays: ["wed"], phrase: "or Wednesday afternoon" })] }));
  await approveAll(db, NOW);
  await sendAll(db, NOW + 5 * MINUTE);
  const now = NOW + HOUR;
  await fileReply(await helper(db, now), reply({ messageId: "msg-2@mail.example.com", receivedAt: at(now - MINUTE), class: "accepts_offer", acceptsOfferIndex: 1, timeZone: null, windows: [] }));
  const ctx = await coordinator(db, now);
  const booking = (await queue(ctx)).items.find((item) => item.type === "booking")!;
  await decide(ctx, booking.id, { decision: "approved", version: booking.version });
  await sendAll(db, now + 5 * MINUTE);
  return now + 5 * MINUTE;
}

test("C1-01: adding Sam Rivera twice with one address makes one candidate and one possible duplicate", async () => {
  const db = new LocalDatabase();
  const ctx = await coordinator(db);
  const first = await addCandidate(ctx, { name: "Sam Rivera", email: "sam.rivera@example.com", role: "Product Designer" });
  assert.equal(first.result, "added");
  const second = await addCandidate(ctx, { name: "Sam Rivera", email: "Sam.Rivera@example.com", role: "Product Designer" });
  assert.equal(second.result, "possible_duplicate");
  assert.equal(second.candidateId, first.candidateId);
  assert.equal(db.table("candidates").length, 1);
  const held = (await adminView(await admin(db))).duplicates;
  assert.equal(held.length, 1);
  assert.deepEqual([held[0].reason, held[0].existing?.name], ["same_email", "Sam Rivera"]);
});

test("C1-01: the same name and role under another address is held for an admin, who decides", async () => {
  const db = new LocalDatabase();
  const ctx = await coordinator(db);
  await addCandidate(ctx, { name: "Sam Rivera", email: "sam.rivera@example.com", role: "Product Designer" });
  const other = await addCandidate(ctx, { name: "sam rivera", email: "s.rivera@example.com", role: "product designer" });
  assert.deepEqual([other.result, other.reason], ["possible_duplicate", "same_name_and_role"]);
  assert.equal(db.table("candidates").length, 1);
  const [held] = (await adminView(await admin(db))).duplicates;
  // The same person: the new address is kept as another address of theirs.
  await resolveDuplicate(await admin(db), held.id, { decision: "same" });
  assert.deepEqual(JSON.parse(String(db.table("candidates")[0].aliases)), ["s.rivera@example.com"]);
  assert.equal((await adminView(await admin(db))).duplicates.length, 0);
  assert.equal((await refusal(async () => resolveDuplicate(await admin(db), held.id, { decision: "different" })))?.status, 409);
  // Different people: the held record is added.
  await addCandidate(ctx, { name: "Sam Rivera", email: "samantha.rivera@example.com", role: "Product Designer" });
  const [next] = (await adminView(await admin(db))).duplicates;
  await resolveDuplicate(await admin(db), next.id, { decision: "different" });
  assert.deepEqual(db.table("candidates").map((candidate) => candidate.email).sort(), ["sam.rivera@example.com", "samantha.rivera@example.com"]);
});

test("C1-02: a plan with a 45-minute video interview and two interviewers reads back with every field", async () => {
  const db = await sampled();
  const made = await addPlan(await coordinator(db), {
    candidateId: "samplealex",
    stage: "Final interview",
    minutes: 45,
    format: "video",
    panel: ["samplemorgan", "sampledevon"],
    earliest: "2026-12-09",
    latest: "2026-12-18",
  });
  const view = await threadView(await as(db, PEOPLE.reader), made.threadId);
  assert.deepEqual(view.plan, {
    role: "Product Designer",
    stage: "Final interview",
    minutes: 45,
    format: "video",
    earliest: "2026-12-09",
    latest: "2026-12-18",
    panel: [
      { id: "samplemorgan", name: "Morgan Lee" },
      { id: "sampledevon", name: "Devon Park" },
    ],
  });
  assert.equal(view.thread.state, "needs_outreach");
  // C2-02: the outreach shows length, format and panel names, and nothing is sent until approved.
  const [draft] = view.outbox;
  assert.equal(draft.status, "waiting");
  assert.match(String(draft.body), /45-minute video interview with Morgan Lee and Devon Park/);
  assert.deepEqual((await outboxDue(await helper(db), {})).items, []);
  // One open plan per candidate and stage; a panel of 1 to 5 people who are on record.
  const again = await refusal(async () => addPlan(await coordinator(db), { candidateId: "samplealex", stage: "final interview", minutes: 45, format: "video", panel: ["samplemorgan"] }));
  assert.equal(again?.status, 409);
  for (const bad of [{ panel: [] }, { panel: ["nobody"] }, { minutes: 7 }, { format: "onsite" }, { latest: "2026-12-01" }])
    assert.equal((await refusal(async () => addPlan(await coordinator(db), { candidateId: "samplejordan", stage: "Final", minutes: 45, format: "video", panel: ["samplemorgan"], earliest: "2026-12-09", ...bad })))?.status, 400, JSON.stringify(bad));
});

test("C1-03 and C2-03: a zone inferred from a signature is marked inferred, and the thread shows the analysis", async () => {
  const db = await sampled();
  await fileReply(await helper(db), reply({ timeZone: { iana: "America/Chicago", source: "inferred" }, windows: [said({ confidence: 1 })] }));
  const view = await threadView(await as(db, PEOPLE.reader), ALEX);
  assert.deepEqual([view.candidate.zone, view.candidate.zoneSource], ["America/Chicago", "inferred"]);
  const [analysis] = view.analyses;
  assert.deepEqual([analysis.class, analysis.zoneSource, analysis.confidence], ["offers_times", "inferred", 0.85]);
  // Each window is linked to the candidate's phrase it came from (C1-05).
  assert.deepEqual(analysis.windows.map((window) => [window.kind, window.strength, window.startUtc, window.endUtc, window.evidence]), [
    ["can", "hard", "2026-12-08T18:00:00Z", "2026-12-08T23:00:00Z", "Tuesday afternoon works"],
  ]);
  // C1-04: the received message is there with its ID and time, and no text.
  assert.deepEqual(view.messages.at(-1), { messageId: "msg-1@mail.example.com", direction: "received", kind: "offers_times", at: at(NOW - HOUR) });
  assert.ok(!JSON.stringify(db.table("messages")).includes("Tuesday"));
});

test("C1-06 and C4-01: a busy time excludes a slot, and nowhere can a meeting's details be kept", async () => {
  const db = await sampled();
  assert.deepEqual(db.raw.prepare("SELECT name FROM pragma_table_info('busy')").all().map((column) => column.name), ["interviewer_id", "start", "end"]);
  const filed = await fileReply(await helper(db), reply());
  assert.equal(filed.result, "offer_drafted");
  // Devon is busy until 2 PM in Chicago, so nothing before 2:30 PM (with the buffer) is offered.
  assert.ok(db.table("offer_slots").every((slot) => String(slot.start) >= "2026-12-08T20:15:00Z"));
});

test("C1-07: an offer past its hold time is marked expired", async () => {
  const db = await sampled();
  await fileReply(await helper(db), reply());
  await approveAll(db, NOW);
  await sendAll(db, NOW + 5 * MINUTE);
  assert.equal(db.table("offers")[0].status, "sent");
  await pipeline(await coordinator(db, NOW + 25 * HOUR), new URLSearchParams());
  assert.equal(db.table("offers")[0].status, "expired");
  assert.deepEqual(db.table("offer_slots").map((slot) => slot.outcome), ["expired"]);
});

test("C1-08 and C1-09: one booking per plan, with who approved it in the log", async () => {
  const db = await sampled();
  await booked(db);
  const [booking] = db.table("bookings");
  assert.deepEqual([booking.status, booking.approved_name, booking.event_id !== null], ["booked", "Casey Coordinator", true]);
  assert.throws(() =>
    db.raw
      .prepare("INSERT INTO bookings (id, plan_id, thread_id, start, end, panel, created_at) VALUES ('second', ?, ?, ?, ?, '[]', ?)")
      .run(booking.plan_id, booking.thread_id, booking.start, booking.end, at(NOW)),
  );
  const log = await readLog(await admin(db), new URLSearchParams());
  const approval = log.lines.find((line) => line.action === "booking_approved");
  assert.equal(approval?.by, "Casey Coordinator");
  // The log holds IDs and counts, never a name, an address or a candidate's words.
  const kept = JSON.stringify(db.table("log").map((line) => line.detail));
  for (const word of ["Alex", "example.com", "Tuesday afternoon"]) assert.ok(!kept.includes(word), word);
});

test("C1-13: after deletion, no analysis, evidence phrase or thread row links to the person", async () => {
  const db = await sampled();
  const done = await booked(db);
  const blocked = await refusal(async () => deleteCandidate(await admin(db, done), "samplealex"));
  assert.match(blocked?.message ?? "", /Cancel the booking first/);
  await cancelBooking(await coordinator(db, done), ALEX, {});
  await deleteCandidate(await admin(db, done), "samplealex");
  for (const table of ["threads", "analyses", "windows", "messages", "offers", "offer_slots", "bookings", "outbox", "reviews", "plans"]) {
    const rows = JSON.stringify(db.table(table));
    assert.ok(!rows.includes(ALEX) && !rows.includes("samplealex") && !rows.includes("alex@example.com"), table);
  }
  assert.equal(db.table("candidates", "id = 'samplealex'").length, 0);
  assert.equal(db.table("log", "thread_id = ?", ALEX).length, 0);
  // Everyone else is untouched.
  assert.equal(db.table("threads").length, 2);
});

test("C2-01: filtering the pipeline by Needs review shows only candidates with an unreviewed reply", async () => {
  const db = await sampled();
  await fileReply(await helper(db), reply({ class: "question", timeZone: null, windows: [] }));
  const all = await pipeline(await as(db, PEOPLE.reader), new URLSearchParams());
  assert.deepEqual(all.counts, { needs_review: 1, waiting_reply: 1, needs_outreach: 1 });
  assert.equal(all.threads.find((thread) => thread.threadId === JORDAN)?.daysWaiting, 3);
  const filtered = await pipeline(await as(db, PEOPLE.reader), new URLSearchParams({ status: "needs_review" }));
  assert.deepEqual(filtered.threads.map((thread) => [thread.candidateName, thread.stateLabel]), [["Alex Example", "Needs review"]]);
  const byRole = await pipeline(await as(db, PEOPLE.reader), new URLSearchParams({ role: "Data Analyst" }));
  assert.deepEqual(byRole.threads.map((thread) => thread.candidateName), ["Jordan Kim"]);
  assert.deepEqual(all.roles, ["Data Analyst", "Product Designer"]);
});

test("C2-08: a candidate at the maximum follow-ups appears as stalled, and can be closed, paused or resumed", async () => {
  const db = await sampled();
  db.raw.prepare("UPDATE threads SET followups = 2 WHERE id = ?").run(JORDAN);
  const view = await followUps(await as(db, PEOPLE.reader));
  assert.deepEqual(view.stalled.map((row) => [row.candidateName, row.followups]), [["Jordan Kim", 2]]);
  assert.deepEqual(view.waiting.map((row) => row.candidateName), ["Alex Example"]);
  await resumeThread(await coordinator(db), JORDAN);
  const resumed = db.table("threads", "id = ?", JORDAN)[0];
  assert.deepEqual([resumed.state, resumed.followups, resumed.waiting_since], ["waiting_reply", 0, at(NOW)]);
  await pauseThread(await coordinator(db), ALEX, { until: "2026-12-14" });
  assert.deepEqual((await followUps(await as(db, PEOPLE.reader))).paused.map((row) => row.candidateName), ["Alex Example"]);
  assert.ok(!(await schedulingDue(await helper(db), {})).threads.some((thread) => thread.threadId === ALEX));
  await closeThread(await coordinator(db), SAM);
  assert.equal(db.table("outbox", "thread_id = ?", SAM)[0].status, "withdrawn");
  assert.equal((await pipeline(await as(db, PEOPLE.reader), new URLSearchParams({ status: "closed" }))).threads[0].candidateName, "Sam Rivera");
  assert.equal((await refusal(async () => closeThread(await coordinator(db), SAM)))?.status, 409);
});

test("C4-05: a slot offered to one candidate is not offered to another during its hold", async () => {
  const db = await sampled();
  const first = await fileReply(await helper(db), reply());
  assert.equal(first.result, "offer_drafted");
  const taken = db.table("offer_slots").map((slot) => slot.start);
  const second = await fileReply(
    await helper(db),
    reply({ threadId: JORDAN, fromAddress: "jordan.kim@example.com", messageId: "msg-j1@mail.example.com", windows: [said({ phrase: "Tuesday afternoon" })] }),
  );
  // Tuesday afternoon has room for one interview after the panel's lunches, and Alex holds it.
  assert.equal(second.result, "no_overlap");
  assert.equal(db.table("offer_slots").filter((slot) => taken.includes(slot.start)).length, taken.length);
});

test("C4-09: a reschedule keeps the first booking, marked cancelled, and starts a new offer", async () => {
  const db = await sampled();
  const done = await booked(db);
  const moved = await cancelBooking(await coordinator(db, done), ALEX, { reschedule: true });
  assert.equal(moved.result, "new_offer_drafted");
  const [first] = db.table("bookings");
  assert.equal(first.status, "cancelled");
  assert.equal(db.table("log", "action = 'booking_rescheduled'").length, 1);
  // Removing the calendar event is handed to the assistant; the new offer waits for approval.
  const out = (await outboxDue(await helper(db, done), {})).items as Record<string, unknown>[];
  assert.deepEqual(out.map((item) => [item.kind, item.action, item.eventId]), [["calendar_event", "cancel", first.event_id]]);
  assert.equal(db.table("outbox", "kind = 'offer' AND status = 'waiting'").length, 1);
  assert.equal(db.table("threads", "id = ?", ALEX)[0].state, "offer_drafted");
});

test("C4-09: cancelling closes the thread and drafts a cancellation email for approval", async () => {
  const db = await sampled();
  const done = await booked(db);
  const cancelled = await cancelBooking(await coordinator(db, done), ALEX, {});
  assert.equal(cancelled.result, "cancelled");
  assert.equal(db.table("threads", "id = ?", ALEX)[0].status, "closed");
  const draft = db.table("outbox", "id = ?", cancelled.draftId ?? "")[0];
  assert.equal(draft.status, "waiting");
  assert.match(String(draft.body), /interview on Tuesday, December 8, 2:30 PM CT \(UTC-06:00\) has been cancelled/);
  assert.equal((await refusal(async () => cancelBooking(await coordinator(db, done), ALEX, {})))?.status, 409);
});

test("C4-11: after three offers without a pick, the thread shows as stalled", async () => {
  const db = await sampled();
  let now = NOW;
  for (let round = 1; round <= 3; round++) {
    const filed = await fileReply(
      await helper(db, now),
      reply({ messageId: `msg-${round}@mail.example.com`, receivedAt: at(now - MINUTE), windows: [said({ weekdays: ["thu"], part: "all_day", phrase: "Thursday" })] }),
    );
    assert.equal(filed.result, "offer_drafted", `round ${round}`);
    await approveAll(db, now);
    await sendAll(db, now + MINUTE);
    now += 2 * MINUTE;
  }
  assert.equal(db.table("threads", "id = ?", ALEX)[0].rounds, 3);
  const fourth = await fileReply(await helper(db, now), reply({ messageId: "msg-4@mail.example.com", receivedAt: at(now - MINUTE), windows: [said({ weekdays: ["fri"], phrase: "Friday afternoon" })] }));
  assert.equal(fourth.result, "needs_review");
  assert.match(fourth.reasons?.[0] ?? "", /^Stalled/);
  const view = await pipeline(await as(db, PEOPLE.reader, now), new URLSearchParams({ status: "stalled" }));
  assert.deepEqual(view.threads.map((thread) => thread.candidateName), ["Alex Example"]);
  assert.equal(db.table("offers", "status = 'drafted'").length, 0);
});

test("finding slots again drafts a new offer from the times on file", async () => {
  const db = await sampled();
  const filed = await fileReply(await helper(db), reply({ windows: [said(), said({ weekdays: ["wed"], phrase: "or Wednesday" })] }));
  const ctx = await coordinator(db);
  const draft = (await queue(ctx)).items.find((item) => item.id === `d_${filed.draftId}`)!;
  await decide(ctx, draft.id, { decision: "rejected", version: draft.version });
  await busyFile(await helper(db), { interviewerId: "samplemorgan", from: at(NOW), to: at(NOW + 15 * DAY), blocks: [{ start: "2026-12-08T14:00:00Z", end: "2026-12-08T23:00:00Z" }] });
  const again = await findAgain(await coordinator(db), ALEX);
  assert.equal(again.result, "offer_drafted");
  assert.ok(db.table("offer_slots", "outcome = 'offered'").every((slot) => String(slot.start).startsWith("2026-12-09")));
  assert.equal(db.table("reviews", "status = 'open'").length, 0);
  assert.equal((await refusal(async () => findAgain(await coordinator(db), SAM)))?.status, 409);
});

test("C1-10: one candidate's history, by ID or by address", async () => {
  const db = await sampled();
  await booked(db);
  const history = await candidateHistory(await as(db, PEOPLE.reader), { email: "alex@example.com" });
  assert.equal(history.candidate.name, "Alex Example");
  assert.deepEqual(history.threads.map((thread) => [thread.stage, thread.state, thread.replies, thread.bookings.map((booking) => booking.status)]), [
    ["First interview", "booked", 2, ["booked"]],
  ]);
  assert.equal((await refusal(async () => candidateHistory(await as(db, PEOPLE.reader), {})))?.status, 400);
  assert.equal((await refusal(async () => candidateHistory(await as(db, PEOPLE.reader), { candidateId: "nobody" })))?.status, 404);
});

test("interviewers: working hours and a calendar, with how fresh their busy times are", async () => {
  const db = await sampled();
  const made = await saveInterviewer(await coordinator(db), null, { name: "Pat Panel", email: "Pat.Panel@example.com", zone: "Europe/London", workStart: "08:30", workEnd: "16:30", workDays: ["mon", "wed", "fri"], calendar: "" });
  const list = (await interviewers(await as(db, PEOPLE.reader))).interviewers;
  assert.deepEqual(list.find((person) => person.id === made.interviewerId), {
    id: made.interviewerId,
    name: "Pat Panel",
    email: "pat.panel@example.com",
    zone: "Europe/London",
    workStart: "08:30",
    workEnd: "16:30",
    workDays: ["mon", "wed", "fri"],
    calendar: "",
    active: true,
    busyFiledAt: null,
    busyOld: true,
  });
  assert.equal(list.find((person) => person.id === "samplemorgan")?.busyOld, false);
  assert.equal((await refusal(async () => saveInterviewer(await coordinator(db), null, { name: "Pat Two", email: "pat.panel@example.com", zone: "UTC", workStart: "09:00", workEnd: "17:00", workDays: ["mon"] })))?.status, 409);
  assert.equal((await refusal(async () => saveInterviewer(await coordinator(db), made.interviewerId, { name: "Pat Panel", email: "pat.panel@example.com", zone: "UTC", workStart: "17:00", workEnd: "09:00", workDays: ["mon"] })))?.status, 400);
});

test("C2-09: an admin edits templates and settings; both are used from then on", async () => {
  const db = await sampled();
  await saveTemplate(await admin(db), "ask_windows", { subject: "Times for your {{role}} interview", body: "Hello {{candidateFirstName}}, which times suit you?" });
  const unknown = await refusal(async () => saveTemplate(await admin(db), "outreach", { subject: "Hi", body: "Dear {{salary}}" }));
  assert.match(unknown?.message ?? "", /"\{\{salary\}\}" is not a field/);
  const noSlots = await refusal(async () => saveTemplate(await admin(db), "offer", { subject: "Times", body: "Pick one." }));
  assert.match(noSlots?.message ?? "", /must contain \{\{slots\}\}/);
  const filed = await fileReply(await helper(db), reply({ class: "no_scheduling_info", timeZone: null, windows: [] }));
  const draft = db.table("outbox", "id = ?", filed.draftId ?? "")[0];
  assert.equal(draft.subject, "Times for your Product Designer interview");
  assert.match(String(draft.body), /^Hello Alex, which times suit you\?\n\nRef SCH-/);
  await saveTemplate(await admin(db), "ask_windows", { reset: true });
  assert.equal((await adminView(await admin(db))).templates.find((template) => template.kind === "ask_windows")?.changed, false);

  await saveSettings(await admin(db), { FOLLOWUP_AFTER_HOURS: 12 });
  assert.equal((await as(db, PEOPLE.helper)).settings.FOLLOWUP_AFTER_HOURS, 12);
  // Alex has waited 20 hours: with the new setting, that is long enough for a follow-up.
  await schedulingDue(await helper(db), {});
  assert.equal(db.table("outbox", "kind = 'follow_up' AND thread_id = ? AND status = 'waiting'", JORDAN).length, 1);
  for (const bad of [{ FOLLOWUP_AFTER_HOURS: 0 }, { MAX_PANEL: 9 }, { CONFIDENCE_OK: 0.5, CONFIDENCE_REVIEW: 0.9 }, {}])
    assert.equal((await refusal(async () => saveSettings(await admin(db), bad)))?.status, 400, JSON.stringify(bad));
  await saveSettings(await admin(db), { FOLLOWUP_AFTER_HOURS: null });
  assert.equal((await as(db, PEOPLE.helper)).settings.FOLLOWUP_AFTER_HOURS, 48);
});

test("sample data loads once, only into an empty app, and is removed without touching anyone else", async () => {
  const db = await sampled();
  assert.equal((await refusal(async () => loadSamples(await admin(db))))?.status, 409);
  await addCandidate(await coordinator(db), { name: "Taylor Test", email: "taylor@example.com", role: "Engineer" });
  await removeSamples(await admin(db));
  assert.deepEqual(db.table("candidates").map((candidate) => candidate.name), ["Taylor Test"]);
  assert.equal(db.table("threads").length + db.table("interviewers").length + db.table("busy").length + db.table("outbox").length, 0);
  // Everyone in the sample data is invented and at example.com.
  const fresh = await sampled();
  for (const row of [...fresh.table("candidates"), ...fresh.table("interviewers")]) assert.match(String(row.email), /@example\.com$/);
});
