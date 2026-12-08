// The review queue and the outbox (PRD C5, sections 8 and 9): a person approves, the assistant
// sends what was approved and nothing else, and what was sent is filed back.
import assert from "node:assert/strict";
import { test } from "node:test";
import { busyDue, busyFile, outboxDue, outboxFile, schedulingDue } from "../server/helper.ts";
import { fileReply } from "../server/reply.ts";
import { setUpInterviews } from "../server/records.ts";
import { approveOutreach, changeOffer, correct, decide, markHandled, queue, slotSearch, span } from "../server/review.ts";
import { ALEX, DAY, HOUR, type LocalDatabase, MINUTE, NOW, PEOPLE, SAM, as, at, refusal, reply, said, sampled } from "./support.ts";

const helper = (db: LocalDatabase, now = NOW) => as(db, PEOPLE.helper, now);
const coordinator = (db: LocalDatabase, now = NOW) => as(db, PEOPLE.coordinator, now);
const item = async (db: LocalDatabase, id: string, now = NOW) => {
  const found = (await queue(await coordinator(db, now))).items.find((each) => each.id === id);
  assert.ok(found, `${id} is in the queue`);
  return found;
};
const approve = async (db: LocalDatabase, id: string, now = NOW, more: Record<string, unknown> = {}) =>
  decide(await coordinator(db, now), id, { decision: "approved", version: (await item(db, id, now)).version, ...more });
const sent = async (db: LocalDatabase, outboxId: string, now: number, ref: Record<string, unknown> = { sentMessageId: `sent-${outboxId}@mail.example.com` }) =>
  outboxFile(await helper(db, now), { outboxId, sentAt: at(now), ...ref });

/** Alex's reply is filed, the offer approved and sent, and Alex picks slot 1. Returns the booking's queue ID and the time. */
async function picked(db: LocalDatabase): Promise<{ id: string; now: number }> {
  const offer = await fileReply(await helper(db), reply({ windows: [said(), said({ weekdays: ["wed"], phrase: "or Wednesday afternoon" })] }));
  await approve(db, `d_${offer.draftId}`);
  await sent(db, offer.draftId!, NOW + 10 * MINUTE);
  const now = NOW + HOUR;
  const pick = await fileReply(
    await helper(db, now),
    reply({ messageId: "msg-2@mail.example.com", receivedAt: at(now - MINUTE), class: "accepts_offer", acceptsOfferIndex: 1, timeZone: null, windows: [] }),
  );
  assert.equal(pick.result, "awaiting_confirmation");
  return { id: `b_${pick.bookingId}`, now };
}

test("done means: due list, a reply offering times, one drafted offer, approval, then the outbox", async () => {
  const db = await sampled();
  const due = await schedulingDue(await helper(db), {});
  const alex = due.threads.find((thread) => thread.candidateEmail === "alex@example.com");
  assert.ok(alex);
  const filed = await fileReply(await helper(db), reply({ threadId: alex.threadId }));
  assert.equal(filed.result, "offer_drafted");
  assert.equal(db.table("outbox", "kind = 'offer'").length, 1);
  // Until a coordinator approves it, the assistant is handed nothing.
  assert.deepEqual((await outboxDue(await helper(db), {})).items, []);
  const row = await item(db, `d_${filed.draftId}`);
  assert.equal(row.type, "draft");
  assert.equal(row.candidateName, "Alex Example");
  assert.equal(row.summary, "Slot offer email to Alex Example");
  // The slots with their reasons, and the candidate's own words beside the windows they became.
  assert.deepEqual(row.slots.map((slot) => [slot.index, slot.label]), [[1, "Tue Dec 8, 2:30 PM CT"]]);
  assert.match(row.slots[0].reason, /Tue afternoon; both interviewers free/);
  assert.equal(row.windows[0].evidence, "Tuesday afternoon works");
  assert.equal(row.windows[0].label, "Tue Dec 8, 12:00 PM to 5:00 PM CT");
  assert.deepEqual(await approve(db, row.id), { result: "approved" });
  const out = (await outboxDue(await helper(db), {})).items;
  assert.equal(out.length, 1);
  assert.deepEqual(
    { outboxId: out[0].outboxId, kind: out[0].kind, recipient: out[0].recipient },
    { outboxId: filed.draftId, kind: "offer", recipient: "alex@example.com" },
  );
  assert.match(String(out[0].body), /Ref SCH-/);
  // The approval is on record with who gave it.
  const approval = db.table("outbox", "id = ?", filed.draftId!)[0];
  assert.deepEqual([approval.status, approval.decided_by, approval.decided_name], ["approved", "m_coordinator", "Casey Coordinator"]);
  assert.equal(db.table("log", "action = 'approved' AND actor_id = 'm_coordinator'").length, 1);
});

test("the queue lists drafts, bookings and flagged replies, oldest first, and has an empty state", async () => {
  const empty = new (await import("./support.ts")).LocalDatabase();
  assert.deepEqual(await queue(await coordinator(empty)), { items: [] });
  const db = await sampled();
  await fileReply(await helper(db, NOW + MINUTE), reply({ class: "question", timeZone: null, windows: [], receivedAt: at(NOW) }));
  const items = (await queue(await coordinator(db, NOW + 2 * MINUTE))).items;
  assert.deepEqual(items.map((each) => [each.type, each.candidateName]), [
    ["draft", "Sam Rivera"],
    ["reply", "Alex Example"],
  ]);
  const flagged = items[1];
  assert.equal(flagged.type, "reply");
  assert.deepEqual(flagged.type === "reply" && flagged.reasons, ["The candidate asked something that is not about timing."]);
});

test("reject sends nothing", async () => {
  const db = await sampled();
  const filed = await fileReply(await helper(db), reply());
  const row = await item(db, `d_${filed.draftId}`);
  assert.deepEqual(await decide(await coordinator(db), row.id, { decision: "rejected", version: row.version }), { result: "rejected" });
  assert.deepEqual((await outboxDue(await helper(db, NOW + HOUR), {})).items, []);
  assert.equal(db.table("outbox", "id = ?", filed.draftId!)[0].status, "rejected");
  // Its slots are no longer held, and the thread goes back to a person.
  assert.equal(db.table("offer_slots", "outcome = 'offered'").length, 0);
  assert.equal(db.table("threads", "id = ?", ALEX)[0].state, "needs_review");
  // The outbox refuses anything filed for it.
  const refused = await refusal(async () => sent(db, filed.draftId!, NOW + HOUR));
  assert.deepEqual(refused, { status: 409, message: "That item is not approved, so nothing can be filed for it." });
});

test("an item that changed or was already decided is refused in plain words", async () => {
  const db = await sampled();
  const outreach = (await queue(await coordinator(db))).items.find((each) => each.threadId === SAM)!;
  const stale = await refusal(async () => decide(await coordinator(db), outreach.id, { decision: "approved", version: outreach.version + 1 }));
  assert.equal(stale?.status, 409);
  assert.match(stale?.message ?? "", /changed or already decided since you opened it/);
  await decide(await coordinator(db), outreach.id, { decision: "approved", version: outreach.version });
  const twice = await refusal(async () => decide(await coordinator(db), outreach.id, { decision: "rejected", version: outreach.version }));
  assert.equal(twice?.status, 409);
  assert.equal(db.table("outbox", "id = ?", outreach.id.slice(2))[0].status, "approved");
  for (const body of [{ decision: "maybe", version: 1 }, { decision: "approved" }, null]) {
    const bad = await refusal(async () => decide(await coordinator(db), outreach.id, body));
    assert.equal(bad?.status, 400);
  }
  const missing = await refusal(async () => decide(await coordinator(db), "d_nosuchitem", { decision: "approved", version: 1 }));
  assert.equal(missing?.status, 409);
  const malformed = await refusal(async () => decide(await coordinator(db), "../outbox", { decision: "approved", version: 1 }));
  assert.equal(malformed?.status, 404);
});

/** Sam's sample outreach plus two more set up from a list: three outreach drafts waiting. */
async function threeOutreach(db: LocalDatabase) {
  await setUpInterviews(await coordinator(db), {
    people: [{ name: "Taylor Test", email: "taylor@example.com" }, { name: "Priya Example", email: "priya@example.com" }],
    role: "Analyst",
    stage: "First round",
    minutes: 45,
    format: "video",
    panel: ["samplemorgan"],
  });
  const waiting = (await queue(await coordinator(db))).items.filter((each) => each.type === "draft" && each.kind === "outreach");
  assert.equal(waiting.length, 3);
  return waiting.map((each) => ({ id: each.id, version: each.version }));
}

test("outreach emails can be approved together: each is approved by name, and the helper is handed all of them", async () => {
  const db = await sampled();
  const items = await threeOutreach(db);
  const answer = await approveOutreach(await coordinator(db), { items });
  assert.deepEqual({ approved: answer.approved, changed: answer.changed }, { approved: 3, changed: 0 });
  assert.equal((await queue(await coordinator(db))).items.filter((each) => each.type === "draft").length, 0);
  const due = (await outboxDue(await helper(db), {})).items;
  assert.deepEqual(due.map((each) => ("recipient" in each ? each.recipient : "")).sort(), ["priya@example.com", "sam.rivera@example.com", "taylor@example.com"]);
  const approvals = db.table<{ actor_name: string }>("log", "action = 'approved'");
  assert.equal(approvals.length, 3, "one log line for each email, not one for the batch");
  assert.ok(approvals.every((line) => line.actor_name === PEOPLE.coordinator.name));
});

test("approving together leaves alone an email that changed or was already decided, and says how many", async () => {
  const db = await sampled();
  const items = await threeOutreach(db);
  await decide(await coordinator(db), items[0].id, { decision: "rejected", version: items[0].version });
  const answer = await approveOutreach(await coordinator(db), { items });
  assert.deepEqual({ approved: answer.approved, changed: answer.changed }, { approved: 2, changed: 1 });
  assert.match(answer.message, /1 had changed/);
  assert.equal((await outboxDue(await helper(db), {})).items.length, 2);
});

test("only first outreach emails can be approved together: an offer, a booking or a bad list is refused whole", async () => {
  const db = await sampled();
  const items = await threeOutreach(db);
  const offer = await fileReply(await helper(db), reply());
  const offered = await item(db, `d_${offer.draftId}`);
  const before = db.table("outbox", "status = 'waiting'").length;
  const wrong: unknown[] = [
    { items: [...items, { id: offered.id, version: offered.version }] },
    { items: [{ id: "b_abc", version: 1 }] },
    { items: [{ id: "r_abc", version: 1 }] },
    { items: [] },
    { items: [{ id: items[0].id }] },
    { items: Array.from({ length: 51 }, () => items[0]) },
    {},
  ];
  for (const body of wrong) assert.equal((await refusal(async () => approveOutreach(await coordinator(db), body)))?.status, 400, JSON.stringify(body).slice(0, 60));
  assert.equal(db.table("outbox", "status = 'waiting'").length, before, "nothing was approved");
  assert.equal((await outboxDue(await helper(db), {})).items.length, 0);
});

test("a coordinator can edit a draft before approving it; the reference code always stays", async () => {
  const db = await sampled();
  const outreach = (await queue(await coordinator(db))).items.find((each) => each.threadId === SAM)!;
  await decide(await coordinator(db), outreach.id, { decision: "approved", version: outreach.version, subject: "An interview with us", body: "Hi Sam,\n\nWhen are you free next week?" });
  const out = (await outboxDue(await helper(db), {})).items[0];
  assert.equal(out.subject, "An interview with us");
  assert.match(String(out.body), /^Hi Sam,\n\nWhen are you free next week\?\n\nRef SCH-[2-9A-Z]{4}$/);
});

test("a filed send is not handed out again, and filing it sets the thread waiting for a reply", async () => {
  const db = await sampled();
  const outreach = (await queue(await coordinator(db))).items.find((each) => each.threadId === SAM)!;
  const outboxId = outreach.id.slice(2);
  // Not approved yet: refused, and not listed.
  assert.equal((await refusal(async () => sent(db, outboxId, NOW)))?.status, 409);
  await decide(await coordinator(db), outreach.id, { decision: "approved", version: outreach.version });
  assert.equal((await outboxDue(await helper(db), {})).items.length, 1);
  const when = NOW + 5 * MINUTE;
  assert.deepEqual(await sent(db, outboxId, when), { result: "filed", kind: "outreach" });
  assert.deepEqual((await outboxDue(await helper(db, when + DAY), {})).items, []);
  const again = await refusal(async () => sent(db, outboxId, when));
  assert.deepEqual(again, { status: 409, message: "That item was already filed as sent." });
  const thread = db.table("threads", "id = ?", SAM)[0];
  assert.deepEqual([thread.state, thread.waiting_since], ["waiting_reply", at(when)]);
  assert.deepEqual(
    db.table("messages", "thread_id = ?", SAM).map((message) => [message.direction, message.kind, message.at]),
    [["sent", "outreach", at(when)]],
  );
});

test("filing a send takes the ID of what was sent and when, and nothing else", async () => {
  const db = await sampled();
  const outreach = (await queue(await coordinator(db))).items.find((each) => each.threadId === SAM)!;
  const outboxId = outreach.id.slice(2);
  await decide(await coordinator(db), outreach.id, { decision: "approved", version: outreach.version });
  const file = (input: Record<string, unknown>) => refusal(async () => outboxFile(await helper(db), input));
  assert.equal((await file({ outboxId, sentAt: at(NOW) }))?.status, 400);
  assert.equal((await file({ outboxId, sentMessageId: "sent-1@mail.example.com" }))?.status, 400);
  assert.equal((await file({ outboxId, sentMessageId: "sent-1@mail.example.com", sentAt: at(NOW + DAY) }))?.status, 400);
  assert.match((await file({ outboxId, sentMessageId: "sent-1@mail.example.com", sentAt: at(NOW), body: "Hi Sam" }))?.message ?? "", /"body" is not an input/);
  assert.equal((await file({ outboxId: "nosuchitem", sentMessageId: "sent-1@mail.example.com", sentAt: at(NOW) }))?.status, 404);
  assert.equal(db.table("outbox", "id = ?", outboxId)[0].status, "approved");
});

test("a failed send is handed out again after the recheck time, then marked failed for a coordinator", async () => {
  const db = await sampled();
  const outreach = (await queue(await coordinator(db))).items.find((each) => each.threadId === SAM)!;
  const outboxId = outreach.id.slice(2);
  await decide(await coordinator(db), outreach.id, { decision: "approved", version: outreach.version });
  const fail = async (now: number) => outboxFile(await helper(db, now), { outboxId, outcome: "failed", detail: "The email connection was signed out." });
  const listed = async (now: number) => (await outboxDue(await helper(db, now), {})).items.map((each) => each.outboxId);
  assert.deepEqual(await fail(NOW), { result: "will_retry", tries: 1 });
  assert.equal(db.table("outbox", "id = ?", outboxId)[0].status, "approved");
  assert.deepEqual(await listed(NOW + 10 * MINUTE), []);
  assert.deepEqual(await listed(NOW + 31 * MINUTE), [outboxId]);
  assert.deepEqual(await fail(NOW + 31 * MINUTE), { result: "will_retry", tries: 2 });
  assert.deepEqual(await fail(NOW + 62 * MINUTE), { result: "failed", tries: 3 });
  assert.deepEqual(await listed(NOW + 3 * HOUR), []);
  assert.equal(db.table("outbox", "id = ?", outboxId)[0].status, "failed");
  const review = db.table("reviews", "thread_id = ? AND status = 'open'", SAM);
  assert.match(String(review[0].reasons), /Sending failed 3 times: The email connection was signed out\./);
  // A failure needs a reason, and a short one.
  const blank = await refusal(async () => outboxFile(await helper(db), { outboxId, outcome: "failed" }));
  assert.ok(blank);
});

test("confirming a booking hands the assistant one calendar event and the confirmation email", async () => {
  const db = await sampled();
  const { id, now } = await picked(db);
  const row = await item(db, id, now);
  assert.equal(row.type, "booking");
  assert.equal(row.summary, "Book Alex Example for Tuesday, December 8, 2:30 PM CT (UTC-06:00)");
  assert.deepEqual(row.type === "booking" && row.invites, ["Alex Example", "Morgan Lee", "Devon Park"]);
  assert.deepEqual(await approve(db, id, now), { result: "approved" });
  const booking = db.table("bookings")[0];
  assert.deepEqual([booking.status, booking.approved_by, booking.approved_name], ["approved", "m_coordinator", "Casey Coordinator"]);
  assert.equal(db.table("log", "action = 'booking_approved' AND actor_name = 'Casey Coordinator'").length, 1);
  const out = (await outboxDue(await helper(db, now), {})).items;
  assert.deepEqual(out.map((each) => each.kind).sort(), ["calendar_event", "confirmation"]);
  const event = out.find((each) => each.kind === "calendar_event") as Record<string, unknown>;
  assert.deepEqual(
    { action: event.action, start: event.start, end: event.end, attendees: event.attendees, timeZone: event.timeZone },
    {
      action: "create",
      start: "2026-12-08T20:30:00Z",
      end: "2026-12-08T21:15:00Z",
      attendees: ["alex@example.com", "morgan.lee@example.com", "devon.park@example.com"],
      timeZone: "America/Chicago",
    },
  );
  const email = out.find((each) => each.kind === "confirmation") as Record<string, unknown>;
  assert.match(String(email.body), /Tuesday, December 8, 2:30 PM CT \(UTC-06:00\)/);
  // The event's ID is filed back, and the booking is then complete.
  await sent(db, String(event.outboxId), now + MINUTE, { calendarEventId: "event-123" });
  const done = db.table("bookings")[0];
  assert.deepEqual([done.status, done.event_id], ["booked", "event-123"]);
  assert.equal(db.table("threads", "id = ?", ALEX)[0].state, "booked");
  // A calendar event is filed with its own ID, not a message's.
  const wrong = await refusal(async () => sent(db, String(email.outboxId), now + MINUTE, { calendarEventId: "event-123" }));
  assert.match(wrong?.message ?? "", /sentMessageId/);
});

test("availability is checked again when a coordinator confirms: a slot that has gone is not booked", async () => {
  const db = await sampled();
  const { id, now } = await picked(db);
  const run = await helper(db, now);
  await busyFile(run, { interviewerId: "sampledevon", from: at(now), to: at(now + 15 * DAY), blocks: [{ start: "2026-12-08T20:00:00Z", end: "2026-12-08T22:30:00Z" }] });
  const result = await approve(db, id, now);
  assert.equal(result.result, "new_offer_drafted");
  assert.match(String("message" in result && result.message), /no longer free for the panel, so nothing was booked/);
  assert.equal(db.table("bookings")[0].status, "cancelled");
  assert.equal(db.table("outbox", "kind = 'calendar_event'").length, 0);
  assert.equal(db.table("outbox", "kind = 'offer' AND status = 'waiting'").length, 1);
});

test("rejecting a booking books nothing and tells a person", async () => {
  const db = await sampled();
  const { id, now } = await picked(db);
  const row = await item(db, id, now);
  await decide(await coordinator(db, now), id, { decision: "rejected", version: row.version });
  assert.equal(db.table("bookings")[0].status, "cancelled");
  assert.deepEqual((await outboxDue(await helper(db, now), {})).items, []);
  assert.equal(db.table("threads", "id = ?", ALEX)[0].state, "needs_review");
});

test("a correction replaces the windows, is kept as a labeled example, and matching runs again", async () => {
  const db = await sampled();
  const filed = await fileReply(await helper(db), reply({ windows: [said({ confidence: 0.5 })] }));
  assert.equal(filed.result, "needs_review");
  const flagged = (await queue(await coordinator(db))).items.find((each) => each.type === "reply")!;
  const corrected = await correct(await coordinator(db), flagged.id, {
    version: flagged.version,
    timeZone: "America/Chicago",
    windows: [{ kind: "can", strength: "hard", date: "2026-12-09", from: "13:00", to: "17:00" }],
  });
  assert.equal(corrected.result, "offer_drafted");
  const current = db.table("windows", "current = 1");
  assert.deepEqual(current.map((window) => [window.start, window.end, window.source]), [["2026-12-09T19:00:00Z", "2026-12-09T23:00:00Z", "coordinator"]]);
  // The offer that follows uses the corrected windows.
  const slots = db.table("offer_slots", "outcome = 'offered'");
  assert.ok(slots.length > 0 && slots.every((slot) => String(slot.start).startsWith("2026-12-09")));
  const label = db.table("labels")[0];
  assert.deepEqual(JSON.parse(String(label.after)), [{ kind: "can", strength: "hard", start: "2026-12-09T19:00:00Z", end: "2026-12-09T23:00:00Z" }]);
  assert.equal(JSON.parse(String(label.before))[0].start, "2026-12-08T18:00:00Z");
  assert.equal(db.table("log", "action = 'windows_corrected'").length, 1);
  assert.equal(db.table("reviews", "status = 'open'").length, 0);
  assert.equal(db.table("candidates", "id = 'samplealex'")[0].zone_source, "coordinator");
  // It cannot be corrected twice, and a window must be a real stretch of time.
  const again = await refusal(async () => correct(await coordinator(db), flagged.id, { version: flagged.version, windows: [] }));
  assert.equal(again?.status, 409);
});

test("a correction with times that do not fit says why", async () => {
  const db = await sampled();
  await fileReply(await helper(db), reply({ windows: [said({ confidence: 0.5 })] }));
  const flagged = (await queue(await coordinator(db))).items.find((each) => each.type === "reply")!;
  const bad = await refusal(async () =>
    correct(await coordinator(db), flagged.id, { version: flagged.version, windows: [{ kind: "can", strength: "hard", date: "2026-12-09", from: "17:00", to: "13:00" }] }),
  );
  assert.match(bad?.message ?? "", /^Window 1: /);
  const none = await correct(await coordinator(db), flagged.id, {
    version: flagged.version,
    windows: [{ kind: "can", strength: "hard", date: "2026-12-12", from: "13:00", to: "17:00" }],
  });
  assert.equal(none.result, "no_overlap");
  assert.match(none.reasons?.[0] ?? "", /^No overlap/);
  assert.equal(db.table("reviews", "status = 'open'").length, 1);
});

test("a flagged reply can be marked handled", async () => {
  const db = await sampled();
  await fileReply(await helper(db), reply({ class: "question", timeZone: null, windows: [] }));
  const flagged = (await queue(await coordinator(db))).items.find((each) => each.type === "reply")!;
  assert.deepEqual(await markHandled(await coordinator(db), flagged.id, { version: flagged.version }), { result: "handled" });
  assert.equal((await queue(await coordinator(db))).items.filter((each) => each.type === "reply").length, 0);
  const handled = db.table("reviews")[0];
  assert.deepEqual([handled.status, handled.handled_by], ["handled", "m_coordinator"]);
  assert.equal(db.table("threads", "id = ?", ALEX)[0].state, "waiting_reply");
  assert.equal((await refusal(async () => markHandled(await coordinator(db), flagged.id, { version: flagged.version })))?.status, 409);
});

test("editing an offer's slots writes the draft again from the slots chosen", async () => {
  const db = await sampled();
  const filed = await fileReply(await helper(db), reply({ windows: [said({ part: "all_day", phrase: "Tuesday, any time" })] }));
  const fitting = await slotSearch(await coordinator(db), ALEX);
  assert.ok(fitting.slots.length > 3);
  const chosen = [fitting.slots[fitting.slots.length - 1].id];
  const row = await item(db, `d_${filed.draftId}`);
  const changed = await changeOffer(await coordinator(db), row.id, { version: row.version, slots: chosen });
  assert.equal(changed.result, "offer_drafted");
  assert.deepEqual(db.table("offer_slots", "outcome = 'offered'").map((slot) => slot.start), chosen);
  assert.equal(db.table("outbox", "id = ?", filed.draftId!)[0].status, "withdrawn");
  const fresh = await item(db, `d_${changed.draftId}`);
  assert.equal(fresh.type === "draft" && fresh.slots.length, 1);
  // A time that does not fit cannot be put in an offer.
  const bad = await refusal(async () => changeOffer(await coordinator(db), fresh.id, { version: fresh.version, slots: ["2026-12-08T09:00:00Z"] }));
  assert.equal(bad?.status, 409);
});

test("busy times are kept as a start and an end, and nothing else is accepted", async () => {
  const db = await sampled();
  const now = NOW + 3 * HOUR;
  const due = await busyDue(await helper(db, now), {});
  assert.deepEqual(due.interviewers.map((person) => person.interviewerId).sort(), ["sampledevon", "samplemorgan"]);
  assert.deepEqual([due.from, due.to], [at(now), at(now + 15 * DAY)]);
  const withTitle = await refusal(async () =>
    busyFile(await helper(db, now), {
      interviewerId: "samplemorgan",
      from: at(now),
      to: at(now + 15 * DAY),
      blocks: [{ start: "2026-12-08T20:00:00Z", end: "2026-12-08T21:00:00Z", title: "Budget review" }],
    }),
  );
  assert.deepEqual(withTitle, { status: 400, message: 'blocks[0]: only "start" and "end" are accepted.' });
  await busyFile(await helper(db, now), { interviewerId: "samplemorgan", from: at(now), to: at(now + 15 * DAY), blocks: [{ start: "2026-12-08T20:00:00Z", end: "2026-12-08T21:00:00Z" }] });
  assert.deepEqual(db.table("busy", "interviewer_id = 'samplemorgan'"), [{ interviewer_id: "samplemorgan", start: "2026-12-08T20:00:00Z", end: "2026-12-08T21:00:00Z" }]);
  assert.deepEqual((await busyDue(await helper(db, now), {})).interviewers.map((person) => person.interviewerId), ["sampledevon"]);
  // Too short a stretch would leave days the matching cannot trust.
  const short = await refusal(async () => busyFile(await helper(db, now), { interviewerId: "sampledevon", from: at(now), to: at(now + 2 * DAY), blocks: [] }));
  assert.match(short?.message ?? "", /Check at least the next 14 days/);
});

test("a window on one day says the day and the zone once; one that crosses midnight says both ends", () => {
  assert.equal(span("Wed Dec 9, 12:00 PM CT", "Wed Dec 9, 5:00 PM CT"), "Wed Dec 9, 12:00 PM to 5:00 PM CT");
  assert.equal(span("Fri Dec 11, 12:00 AM CT", "Sat Dec 12, 12:00 AM CT"), "Fri Dec 11, 12:00 AM CT to Sat Dec 12, 12:00 AM CT");
  // The clocks change between the two: each end keeps its own zone.
  assert.equal(span("Sun Nov 1, 1:00 AM CDT", "Sun Nov 1, 3:00 AM CST"), "Sun Nov 1, 1:00 AM CDT to Sun Nov 1, 3:00 AM CST");
});
