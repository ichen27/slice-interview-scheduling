// reply_file (PRD C5, section 7): every step of the table, in order, and what each one writes.
import assert from "node:assert/strict";
import { test } from "node:test";
import { busyFile, outboxDue, outboxFile, schedulingDue } from "../server/helper.ts";
import { changeCandidate } from "../server/records.ts";
import { fileReply } from "../server/reply.ts";
import { decide, queue } from "../server/review.ts";
import { ALEX, DAY, HOUR, JORDAN, type LocalDatabase, MINUTE, NOW, PEOPLE, as, at, reply, said, sampled } from "./support.ts";

const file = async (db: LocalDatabase, input: Record<string, unknown>, now = NOW) => fileReply(await as(db, PEOPLE.helper, now), input);

/** Alex offered Tuesday and Wednesday afternoons, the offer was approved and sent. Returns when it was sent. */
async function offered(db: LocalDatabase, windows = [said(), said({ weekdays: ["wed"], phrase: "or Wednesday afternoon" })]): Promise<number> {
  const first = await file(db, reply({ windows }));
  assert.equal(first.result, "offer_drafted");
  const coordinator = await as(db, PEOPLE.coordinator);
  const draft = (await queue(coordinator)).items.find((item) => item.id === `d_${first.draftId}`);
  assert.ok(draft);
  await decide(coordinator, draft.id, { decision: "approved", version: draft.version });
  const sentAt = NOW + 10 * MINUTE;
  const helper = await as(db, PEOPLE.helper, sentAt);
  const item = (await outboxDue(helper, {})).items.find((each) => each.outboxId === first.draftId);
  assert.ok(item);
  await outboxFile(helper, { outboxId: item.outboxId, sentMessageId: "sent-offer-1@mail.example.com", sentAt: at(sentAt) });
  return sentAt;
}

test("step 1: an unknown, closed or paused thread is not_found, and nothing is written", async () => {
  const db = await sampled();
  const before = db.written();
  assert.deepEqual(await file(db, reply({ threadId: "nosuchthread" })), { result: "not_found" });
  db.raw.prepare("UPDATE threads SET status = 'closed' WHERE id = ?").run(ALEX);
  assert.deepEqual(await file(db, reply()), { result: "not_found" });
  db.raw.prepare("UPDATE threads SET status = 'open', paused_until = ? WHERE id = ?").run(at(NOW + DAY), ALEX);
  assert.deepEqual(await file(db, reply()), { result: "not_found" });
  db.raw.prepare("UPDATE threads SET paused_until = NULL WHERE id = ?").run(ALEX);
  assert.deepEqual(db.written(), before);
});

test("step 2: a sender who is not the candidate is wrong_sender; a recorded other address is accepted", async () => {
  const db = await sampled();
  const before = db.written();
  assert.deepEqual(await file(db, reply({ fromAddress: "someone.else@example.com" })), { result: "wrong_sender" });
  assert.deepEqual(db.written(), before);
  await changeCandidate(await as(db, PEOPLE.coordinator), "samplealex", { alias: "alex.personal@example.com" });
  const filed = await file(db, reply({ fromAddress: "Alex.Personal@example.com" }));
  assert.equal(filed.result, "offer_drafted");
});

test("step 3: the same message filed twice gives one analysis and already_filed", async () => {
  const db = await sampled();
  const first = await file(db, reply());
  const before = db.written();
  const second = await file(db, reply());
  assert.deepEqual(second, { result: "already_filed", analysisId: first.analysisId });
  assert.deepEqual(db.written(), before);
  assert.equal(db.table("analyses").length, 1);
});

test("step 4: a reply older than REPLY_MAX_AGE_DAYS is too_old", async () => {
  const db = await sampled();
  const before = db.written();
  assert.deepEqual(await file(db, reply({ receivedAt: at(NOW - 15 * DAY) })), { result: "too_old" });
  assert.deepEqual(db.written(), before);
});

test("step 5: invalid input names its fields and writes nothing", async () => {
  const db = await sampled();
  const before = db.written();
  const cases: [Record<string, unknown>, string][] = [
    [{ class: "maybe" }, "class"],
    [{ receivedAt: at(NOW + 6 * MINUTE) }, "receivedAt"],
    [{ receivedAt: "yesterday" }, "receivedAt"],
    [{ acceptsOfferIndex: 1 }, "acceptsOfferIndex"],
    [{ returnDate: "2026-12-14" }, "returnDate"],
    [{ class: "auto_reply", returnDate: "the 14th", windows: [] }, "returnDate"],
    [{ timeZone: { iana: "Mars/Olympus", source: "stated" } }, "timeZone.iana"],
    [{ timeZone: { iana: "America/Chicago", source: "guessed" } }, "timeZone.source"],
    [{ windows: [said({ phrase: undefined })] }, "windows[0].phrase"],
    [{ windows: [said({ phrase: "x".repeat(201) })] }, "windows[0].phrase"],
    [{ windows: [said({ confidence: 1.5 })] }, "windows[0].confidence"],
    [{ windows: [said({ part: "custom" })] }, "windows[0].fromTime"],
    [{ windows: [said({ days: "dates" })] }, "windows[0].dates"],
    [{ windows: [said({ days: "range", weekdays: undefined, fromDay: "2026-12-14" })] }, "windows[0].toDay"],
    [{ windows: [said({ days: "sometime" })] }, "windows[0].days"],
    [{ windows: [said({ title: "Budget review" })] }, "windows[0].title"],
    [{ windows: Array.from({ length: 11 }, () => said()) }, "windows"],
    [{ emailBody: "Hi, Tuesday afternoon works." }, "emailBody"],
    [{ concern: "instructions" }, "concern"],
  ];
  for (const [changes, field] of cases) {
    const filed = await file(db, reply(changes));
    assert.equal(filed.result, "invalid", field);
    assert.ok(filed.fields?.includes(field), `${field}: got ${filed.fields}`);
  }
  assert.deepEqual(db.written(), before);
});

test("step 6: times with no time zone go to a person, and a draft asks the candidate for it", async () => {
  const db = await sampled();
  const filed = await file(db, reply({ timeZone: null, windows: [said({ days: "any", weekdays: undefined, part: "morning", strength: "soft", phrase: "Mornings are best" })] }));
  assert.equal(filed.result, "needs_review");
  assert.match(filed.reasons?.[0] ?? "", /^Missing time zone/);
  assert.equal(db.table("analyses").length, 1);
  assert.equal(db.table("reviews", "status = 'open'").length, 1);
  assert.equal(db.table("threads", "id = ?", ALEX)[0].state, "needs_review");
  const ask = db.table("outbox", "thread_id = ? AND kind = 'follow_up'", ALEX);
  assert.equal(ask.length, 1);
  assert.equal(ask[0].status, "waiting");
  assert.match(String(ask[0].subject), /which time zone/);
  assert.equal(db.table("offers").length, 0);
});

test("step 6: an abbreviation that names several zones is never guessed", async () => {
  const db = await sampled();
  const filed = await file(
    db,
    reply({
      timeZone: { iana: null, source: "stated", written: "CST" },
      windows: [said({ days: "any", weekdays: undefined, part: "custom", fromTime: "03:00", noMeridiem: true, phrase: "3 works" })],
    }),
  );
  assert.equal(filed.result, "needs_review");
  assert.match(filed.reasons?.[0] ?? "", /^Ambiguous time zone: "CST"/);
  assert.equal(db.table("candidates", "id = 'samplealex'")[0].zone, null);
});

test("step 7: an out-of-office reply pauses the thread until the day after the return date", async () => {
  const db = await sampled();
  const filed = await file(db, reply({ class: "auto_reply", returnDate: "2026-12-14", timeZone: null, windows: [] }));
  assert.deepEqual(filed, { result: "paused", analysisId: filed.analysisId, pausedUntil: "2026-12-15T00:00:00Z" });
  const thread = db.table("threads", "id = ?", ALEX)[0];
  assert.equal(thread.paused_until, "2026-12-15T00:00:00Z");
  assert.equal(db.table("reviews").length, 0);
  // While it is paused, nothing more is filed for it.
  assert.deepEqual(await file(db, reply({ messageId: "msg-2@mail.example.com" })), { result: "not_found" });
  // An automatic reply with no date, such as a bounce, is for a person.
  const other = await sampled();
  const bounce = await file(other, reply({ class: "auto_reply", timeZone: null, windows: [] }));
  assert.equal(bounce.result, "needs_review");
});

test("step 8: a decline, a question and a reschedule go to a person; a decline pauses the thread", async () => {
  for (const [cls, reason, paused] of [
    ["declines", /declined or withdrew/, true],
    ["question", /not about timing/, false],
    ["reschedule", /move a booked interview/, false],
    ["other", /needs a person/, false],
  ] as const) {
    const db = await sampled();
    const filed = await file(db, reply({ class: cls, timeZone: null, windows: [] }));
    assert.equal(filed.result, "needs_review", cls);
    assert.match(filed.reasons?.join(" ") ?? "", reason);
    assert.equal(db.table("threads", "id = ?", ALEX)[0].paused_until !== null, paused, cls);
    assert.equal(db.table("offers").length + db.table("bookings").length, 0);
  }
});

test("step 8: with personalContent the reply goes to a person and no evidence phrase is kept", async () => {
  const db = await sampled();
  const filed = await file(db, reply({ personalContent: true, windows: [said({ phrase: "Tuesday afternoon, after my appointment" })] }));
  assert.equal(filed.result, "needs_review");
  assert.match(filed.reasons?.[0] ?? "", /personal circumstance/);
  const windows = db.table("windows");
  assert.equal(windows.length, 1);
  assert.equal(windows[0].evidence, null);
  assert.ok(!JSON.stringify(db.table("analyses")).includes("appointment"));
  assert.equal(db.table("offers").length, 0);
});

test("a reply that contains instructions is flagged, and books and offers nothing", async () => {
  const db = await sampled();
  const filed = await file(db, reply({ class: "other", concern: "instructions", timeZone: null, windows: [] }));
  assert.equal(filed.result, "needs_review");
  assert.match(filed.reasons?.[0] ?? "", /instructions to the assistant. They were ignored/);
  assert.equal(db.table("bookings").length, 0);
  assert.equal(db.table("offers").length, 0);
  assert.equal(db.table("outbox", "thread_id = ? AND status != 'sent'", ALEX).length, 0);
});

test("step 9: confidence below the line, or a flag, sends the windows to a person with the reasons", async () => {
  const db = await sampled();
  const low = await file(db, reply({ windows: [said({ confidence: 0.5 })] }));
  assert.equal(low.result, "needs_review");
  assert.match(low.reasons?.[0] ?? "", /^Low confidence: 0\.50 is below 0\.60/);
  // The windows are kept beside their evidence, for the coordinator to correct.
  assert.equal(db.table("windows", "current = 1")[0].evidence, "Tuesday afternoon works");
  assert.equal(db.table("offers").length, 0);

  const other = await sampled();
  const noMeridiem = await file(other, reply({ windows: [said({ part: "custom", fromTime: "03:00", noMeridiem: true, phrase: "3 works" })] }));
  assert.equal(noMeridiem.result, "needs_review");
  assert.equal(other.table("offers").length, 0);
});

test("step 11: times that fit become one drafted offer, in the candidate's zone, waiting for approval", async () => {
  const db = await sampled();
  const filed = await file(db, reply());
  assert.equal(filed.result, "offer_drafted");
  const draft = db.table("outbox", "id = ?", filed.draftId ?? "")[0];
  assert.equal(draft.status, "waiting");
  assert.equal(draft.kind, "offer");
  assert.equal(draft.recipient, "alex@example.com");
  // Both interviewers are busy over lunch; the first slot that fits everyone is 2:30 PM in Chicago.
  assert.match(String(draft.body), /1\. Tuesday, December 8, 2:30 PM CT \(UTC-06:00\)/);
  assert.match(String(draft.body), /45-minute video interview/);
  assert.match(String(draft.body), /Ref SCH-[2-9A-Z]{4}$/);
  // One slot: the options in an offer never overlap, and 3:00 PM would overlap 2:30 PM.
  const slots = db.table("offer_slots");
  assert.deepEqual(slots.map((slot) => slot.start), ["2026-12-08T20:30:00Z"]);
  assert.match(String(slots[0].reason), /Tue afternoon/);
  assert.equal(db.table("threads", "id = ?", ALEX)[0].state, "offer_drafted");
  // The zone the candidate stated is kept, marked as stated.
  const candidate = db.table("candidates", "id = 'samplealex'")[0];
  assert.deepEqual([candidate.zone, candidate.zone_source], ["America/Chicago", "stated"]);
  // The message is kept as an ID and a time. There is nowhere a body could go.
  assert.deepEqual(Object.keys(db.table("messages")[0]).sort(), ["at", "direction", "id", "kind", "message_id", "thread_id"]);
});

test("the answer never repeats the candidate's words", async () => {
  const db = await sampled();
  const filed = await file(db, reply({ windows: [said({ confidence: 0.5, phrase: "Tuesday afternoon works, zebra" })] }));
  assert.ok(!JSON.stringify(filed).includes("zebra"));
});

test("a window shorter than the interview is said so, to a person (C4-10)", async () => {
  const db = await sampled();
  const filed = await file(db, reply({ windows: [said({ part: "custom", fromTime: "14:00", toTime: "14:20", phrase: "Tuesday 2 to 2:20pm" })] }));
  assert.equal(filed.result, "needs_review");
  assert.match(filed.reasons?.join(" ") ?? "", /shorter than the interview/i);
  assert.equal(db.table("offers").length, 0);
});

test("step 11: when nothing fits it says why, and a person is told", async () => {
  const db = await sampled();
  // Noon to 2 PM in Chicago on Tuesday: one interviewer or the other is busy throughout.
  const filed = await file(db, reply({ windows: [said({ part: "custom", fromTime: "12:00", toTime: "14:00", phrase: "Tuesday between noon and 2pm" })] }));
  assert.equal(filed.result, "no_overlap");
  assert.match(filed.reasons?.[0] ?? "", /^Panel too booked/);
  assert.match(filed.reasons?.[1] ?? "", /^Ask the candidate for more times/);
  assert.equal(db.table("reviews", "status = 'open'").length, 1);
  assert.equal(db.table("threads", "id = ?", ALEX)[0].state, "needs_review");
  assert.equal(db.table("offers").length, 0);
  assert.equal(db.table("analyses")[0].result, "no_overlap");
});

test("step 12: a reply with no times gets a draft asking for them", async () => {
  const db = await sampled();
  const filed = await file(db, reply({ class: "no_scheduling_info", timeZone: null, windows: [] }));
  assert.equal(filed.result, "followup_drafted");
  const draft = db.table("outbox", "id = ?", filed.draftId ?? "")[0];
  assert.equal(draft.status, "waiting");
  assert.match(String(draft.subject), /which times work/);
  assert.equal(db.table("threads", "id = ?", ALEX)[0].state, "reply_drafted");
});

test("busy times too old to trust: nothing is written until the assistant files them", async () => {
  const db = await sampled();
  const later = NOW + 3 * HOUR;
  const before = db.written();
  const needed = await file(db, reply({ receivedAt: at(later - HOUR) }), later);
  assert.equal(needed.result, "availability_needed");
  assert.deepEqual(needed.interviewers?.map((person) => person.email), ["morgan.lee@example.com", "devon.park@example.com"]);
  assert.deepEqual(db.written(), before);
  const helper = await as(db, PEOPLE.helper, later);
  for (const person of needed.interviewers ?? [])
    await busyFile(helper, { interviewerId: person.interviewerId, from: at(later), to: at(later + 15 * DAY), blocks: [] });
  const filed = await file(db, reply({ receivedAt: at(later - HOUR) }), later);
  assert.equal(filed.result, "offer_drafted");
});

test("step 10: picking an offered slot makes a booking that waits for a coordinator", async () => {
  const db = await sampled();
  const sentAt = await offered(db);
  assert.equal(db.table("threads", "id = ?", ALEX)[0].state, "offer_sent");
  const now = sentAt + HOUR;
  const picked = await file(db, reply({ messageId: "msg-2@mail.example.com", receivedAt: at(now - MINUTE), class: "accepts_offer", acceptsOfferIndex: 2, timeZone: null, windows: [] }), now);
  assert.equal(picked.result, "awaiting_confirmation");
  const booking = db.table("bookings", "id = ?", picked.bookingId ?? "")[0];
  assert.equal(booking.status, "awaiting_confirmation");
  // The offer was the best slot of each day: 1 is Tuesday and 2 is Wednesday, both at 2:30 PM.
  assert.equal(booking.start, "2026-12-09T20:30:00Z");
  assert.equal(booking.event_id, null);
  // Nothing is sent or put on a calendar by this.
  assert.equal(db.table("outbox", "kind = 'calendar_event'").length, 0);
  assert.deepEqual(db.table("offer_slots", "outcome = 'picked'").map((slot) => slot.idx), [2]);
  // A number that was not offered is not accepted.
  const other = await sampled();
  const otherSent = await offered(other);
  const wrong = await file(other, reply({ messageId: "msg-2@mail.example.com", receivedAt: at(otherSent), class: "accepts_offer", acceptsOfferIndex: 7, timeZone: null, windows: [] }), otherSent + HOUR);
  assert.deepEqual(wrong, { result: "invalid", fields: ["acceptsOfferIndex"] });
});

test("step 10: if the slot is no longer free, a new offer is drafted and nothing is booked", async () => {
  const db = await sampled();
  const sentAt = await offered(db);
  const now = sentAt + HOUR;
  const helper = await as(db, PEOPLE.helper, now);
  // Morgan accepted another meeting over the first slot in the meantime.
  await busyFile(helper, { interviewerId: "samplemorgan", from: at(now), to: at(now + 15 * DAY), blocks: [{ start: "2026-12-08T20:00:00Z", end: "2026-12-08T22:00:00Z" }] });
  await busyFile(helper, { interviewerId: "sampledevon", from: at(now), to: at(now + 15 * DAY), blocks: [] });
  const picked = await file(db, reply({ messageId: "msg-2@mail.example.com", receivedAt: at(now - MINUTE), class: "accepts_offer", acceptsOfferIndex: 1, timeZone: null, windows: [] }), now);
  assert.equal(picked.result, "new_offer_drafted");
  assert.equal(db.table("bookings").length, 0);
  const fresh = db.table("offer_slots", "outcome = 'offered'");
  assert.ok(fresh.length > 0);
  // No slot of the new offer runs into Morgan's new meeting, buffers included.
  for (const slot of fresh)
    assert.ok(String(slot.end) <= "2026-12-08T19:45:00Z" || String(slot.start) >= "2026-12-08T22:15:00Z", `offered ${slot.start}`);
  assert.equal(db.table("offer_slots", "outcome = 'withdrawn'").length, 2);
  assert.equal(db.table("outbox", "id = ?", picked.draftId ?? "")[0].status, "waiting");
});

test("step 10: after the hold has run out, a pick gets a new offer instead of a booking", async () => {
  const db = await sampled();
  const sentAt = await offered(db, [said({ weekdays: ["thu"], phrase: "Thursday afternoon" }), said({ weekdays: ["fri"], phrase: "or Friday afternoon" })]);
  const now = sentAt + 25 * HOUR;
  const helper = await as(db, PEOPLE.helper, now);
  for (const id of ["samplemorgan", "sampledevon"]) await busyFile(helper, { interviewerId: id, from: at(now), to: at(now + 15 * DAY), blocks: [] });
  const picked = await file(db, reply({ messageId: "msg-2@mail.example.com", receivedAt: at(now - MINUTE), class: "accepts_offer", acceptsOfferIndex: 1, timeZone: null, windows: [] }), now);
  assert.equal(picked.result, "new_offer_drafted");
  assert.equal(db.table("bookings").length, 0);
});

test("step 10: \"Thursday works\" with two Thursday slots offered is for a person to decide", async () => {
  const db = await sampled();
  const sentAt = await offered(db, [said({ weekdays: ["thu"], part: "all_day", phrase: "Thursday, any time" })]);
  const thursday = db.table("offer_slots", "outcome = 'offered'");
  assert.ok(thursday.length >= 2 && thursday.every((slot) => String(slot.start).startsWith("2026-12-10")));
  const now = sentAt + HOUR;
  const picked = await file(db, reply({ messageId: "msg-2@mail.example.com", receivedAt: at(now - MINUTE), class: "accepts_offer", acceptsDay: "thu", timeZone: null, windows: [] }), now);
  assert.equal(picked.result, "needs_review");
  assert.match(picked.reasons?.[0] ?? "", /^Two offered slots match/);
  assert.equal(db.table("bookings").length, 0);
});

test("a reply withdraws a follow-up drafted while the candidate was quiet, approved or not", async () => {
  for (const approve of [false, true]) {
    const db = await sampled();
    // Jordan has been quiet for three days, so the helper's run drafts a follow-up.
    await schedulingDue(await as(db, PEOPLE.helper), {});
    const coordinator = await as(db, PEOPLE.coordinator);
    const draft = (await queue(coordinator)).items.find((item) => item.type === "draft" && item.kind === "follow_up");
    assert.ok(draft);
    if (approve) await decide(coordinator, draft.id, { decision: "approved", version: draft.version });
    // Then Jordan's reply turns up before anything was sent.
    const filed = await file(db, reply({ threadId: JORDAN, fromAddress: "jordan.kim@example.com" }));
    assert.equal(filed.result, "offer_drafted");
    assert.deepEqual(db.table("outbox", `thread_id = '${JORDAN}' AND kind = 'follow_up'`).map((row) => row.status), ["withdrawn"]);
    assert.equal((await outboxDue(await as(db, PEOPLE.helper), {})).items.length, 0);
    // A coordinator who still has the follow-up open is told it changed.
    if (!approve) await assert.rejects(decide(coordinator, draft.id, { decision: "approved", version: draft.version }), { status: 409 });
  }
});

test("filing a reply stays far inside Slice OS's limit of 50 requests to the database", async () => {
  const db = await sampled();
  const sentAt = await offered(db);
  const now = sentAt + HOUR;
  const ctx = await as(db, PEOPLE.helper, now);
  db.calls = 0;
  await fileReply(ctx, reply({ messageId: "msg-2@mail.example.com", receivedAt: at(now - MINUTE), class: "accepts_offer", acceptsOfferIndex: 1, timeZone: null, windows: [] }));
  // Opening the store adds two more on a real request.
  assert.ok(db.calls <= 20, `made ${db.calls} requests`);
});
