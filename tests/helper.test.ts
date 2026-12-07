// scheduling_due (PRD C5, section 6): which threads need attention, in what order, and the one
// write it makes.
import assert from "node:assert/strict";
import { test } from "node:test";
import { schedulingDue } from "../server/helper.ts";
import { decide, queue } from "../server/review.ts";
import { ALEX, HOUR, JORDAN, MINUTE, NOW, PEOPLE, SAM, as, at, refusal, sampled } from "./support.ts";

test("lists the threads waiting for a reply, oldest waiting first", async () => {
  const db = await sampled();
  const due = await schedulingDue(await as(db, PEOPLE.helper), {});
  assert.deepEqual(
    due.threads.map((thread) => [thread.threadId, thread.waitingFor]),
    [
      [JORDAN, "reply"],
      [ALEX, "reply"],
    ],
  );
  assert.equal(due.remaining, 0);
  assert.equal(due.threads[1].waitingSince, at(NOW - 20 * HOUR));
  assert.match(due.threads[0].threadRef, /^SCH-[2-9A-Z]{4}$/);
});

test("returns the candidate's name and address and no other profile detail", async () => {
  const db = await sampled();
  const due = await schedulingDue(await as(db, PEOPLE.helper), {});
  for (const thread of due.threads)
    assert.deepEqual(Object.keys(thread).sort(), ["candidateEmail", "candidateName", "threadId", "threadRef", "waitingFor", "waitingSince"]);
  assert.equal(due.threads[1].candidateEmail, "alex@example.com");
});

test("a thread with a logged action newer than RECHECK_AFTER_MINUTES is not handed out again", async () => {
  const db = await sampled();
  db.raw.prepare("UPDATE threads SET last_action_at = ? WHERE id = ?").run(at(NOW - 10 * MINUTE), ALEX);
  const soon = await schedulingDue(await as(db, PEOPLE.helper), {});
  assert.deepEqual(soon.threads.map((thread) => thread.threadId), [JORDAN]);
  db.raw.prepare("UPDATE threads SET last_action_at = ? WHERE id = ?").run(at(NOW - 31 * MINUTE), ALEX);
  db.raw.prepare("UPDATE threads SET last_action_at = NULL WHERE id = ?").run(JORDAN);
  const later = await schedulingDue(await as(db, PEOPLE.helper), {});
  assert.deepEqual(later.threads.map((thread) => thread.threadId), [JORDAN, ALEX]);
});

test("drafts one follow-up for a thread past FOLLOWUP_AFTER_HOURS, and no second one", async () => {
  const db = await sampled();
  await schedulingDue(await as(db, PEOPLE.helper), {});
  const drafts = () => db.table("outbox", "kind = 'follow_up'");
  assert.equal(drafts().length, 1);
  assert.equal(drafts()[0].thread_id, JORDAN);
  // It waits for a coordinator: nothing about it is approved.
  assert.equal(drafts()[0].status, "waiting");
  assert.match(String(drafts()[0].body), /Hi Jordan,[\s\S]*Ref SCH-/);
  await schedulingDue(await as(db, PEOPLE.helper, NOW + 45 * MINUTE), {});
  await schedulingDue(await as(db, PEOPLE.helper, NOW + 2 * HOUR), {});
  assert.equal(drafts().length, 1);
  // Alex has waited 20 hours, which is not long enough.
  assert.equal(db.table("outbox", "kind = 'follow_up' AND thread_id = ?", ALEX).length, 0);
});

test("limit and remaining", async () => {
  const db = await sampled();
  const one = await schedulingDue(await as(db, PEOPLE.helper), { limit: 1 });
  assert.deepEqual(one.threads.map((thread) => thread.threadId), [JORDAN]);
  assert.equal(one.remaining, 1);
  for (const limit of [0, 51, 2.5, "3"]) {
    const refused = await refusal(async () => schedulingDue(await as(db, PEOPLE.helper), { limit }));
    assert.equal(refused?.status, 400, `limit ${limit}`);
  }
  const extra = await refusal(async () => schedulingDue(await as(db, PEOPLE.helper), { limit: 5, role: "Designer" }));
  assert.match(extra?.message ?? "", /"role" is not an input/);
});

test("a thread with an approved draft is waiting to be sent; a draft nobody approved is not listed", async () => {
  const db = await sampled();
  const before = await schedulingDue(await as(db, PEOPLE.helper), {});
  assert.ok(!before.threads.some((thread) => thread.threadId === SAM));
  const coordinator = await as(db, PEOPLE.coordinator);
  const outreach = (await queue(coordinator)).items.find((item) => item.threadId === SAM);
  assert.ok(outreach);
  await decide(coordinator, outreach.id, { decision: "approved", version: outreach.version });
  // The approval is a logged action, so the thread is handed out once the recheck time passes.
  const due = await schedulingDue(await as(db, PEOPLE.helper, NOW + 31 * MINUTE), {});
  assert.deepEqual(
    due.threads.filter((thread) => thread.threadId === SAM).map((thread) => thread.waitingFor),
    ["send"],
  );
});

test("a paused thread and a closed thread are not listed", async () => {
  const db = await sampled();
  db.raw.prepare("UPDATE threads SET paused_until = ? WHERE id = ?").run(at(NOW + 5 * 24 * HOUR), ALEX);
  db.raw.prepare("UPDATE threads SET status = 'closed' WHERE id = ?").run(JORDAN);
  const due = await schedulingDue(await as(db, PEOPLE.helper), {});
  assert.deepEqual(due.threads, []);
});

test("after MAX_FOLLOWUPS with no reply the thread is stalled for a person", async () => {
  const db = await sampled();
  db.raw.prepare("UPDATE threads SET followups = 2 WHERE id = ?").run(JORDAN);
  const due = await schedulingDue(await as(db, PEOPLE.helper), {});
  assert.deepEqual(due.threads.map((thread) => thread.threadId), [ALEX]);
  assert.equal(db.table("threads", "id = ?", JORDAN)[0].state, "stalled");
  assert.equal(db.table("outbox", "kind = 'follow_up'").length, 0);
});
