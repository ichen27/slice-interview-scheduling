// The tools a member's AI uses in place of the screens' forms: setting up interviews for a list
// of people, choosing a panel from the interviewers on record, and reading the pipeline. They
// create drafts and read records; nothing here sends, approves or books.
import assert from "node:assert/strict";
import { test } from "node:test";
import { outboxDue } from "../server/helper.ts";
import { candidates, pipelineRead, setUpInterviews, threadView } from "../server/records.ts";
import { queue } from "../server/review.ts";
import { ALEX, LocalDatabase, PEOPLE, as, refusal, sampled } from "./support.ts";

const coordinator = (db: LocalDatabase) => as(db, PEOPLE.coordinator);
/** A first round with the sample panel, for whoever is listed. */
const setup = (people: unknown, changes: Record<string, unknown> = {}): Record<string, unknown> => ({
  role: "Analyst",
  stage: "First round",
  minutes: 45,
  format: "video",
  panel: ["samplemorgan", "sampledevon"],
  people,
  ...changes,
});
const TAYLOR = { name: "Taylor Test", email: "taylor@example.com" };
const PRIYA = { name: "Priya Example", email: "Priya@Example.com", zone: "America/New_York" };

test("a list of two people becomes two candidates, two threads and two outreach drafts waiting for approval", async () => {
  const db = await sampled();
  const ctx = await coordinator(db);
  const waitingBefore = (await queue(ctx)).items.length;
  const answer = await setUpInterviews(ctx, setup([TAYLOR, PRIYA]));
  assert.equal(answer.created, 2);
  assert.equal(answer.skipped, 0);
  assert.deepEqual(answer.results.map((each) => [each.name, each.email, each.result]), [
    ["Taylor Test", "taylor@example.com", "created"],
    ["Priya Example", "priya@example.com", "created"],
  ]);
  assert.match(answer.next, /Review/);
  const names = (await candidates(ctx)).candidates.map((each) => each.name);
  assert.ok(names.includes("Taylor Test") && names.includes("Priya Example"));
  const thread = await threadView(ctx, answer.results[1].threadId as string, true);
  assert.equal(thread.plan.stage, "First round");
  assert.equal(thread.plan.minutes, 45);
  assert.equal(thread.candidate.zone, "America/New_York");
  assert.equal(thread.thread.coordinatorName, PEOPLE.coordinator.name);
  assert.equal(thread.thread.state, "needs_outreach");
  assert.equal((await queue(ctx)).items.length, waitingBefore + 2, "each outreach email waits on the review page");
});

test("setting up interviews hands the helper nothing to send: a person approves first", async () => {
  const db = await sampled();
  const before = (await outboxDue(await as(db, PEOPLE.helper), {})).items.length;
  await setUpInterviews(await coordinator(db), setup([TAYLOR, PRIYA]));
  assert.equal((await outboxDue(await as(db, PEOPLE.helper), {})).items.length, before);
});

test("someone already on record under that address is used, not added again or held as a duplicate", async () => {
  const db = await sampled();
  const ctx = await coordinator(db);
  const before = (await candidates(ctx)).candidates.length;
  const answer = await setUpInterviews(ctx, setup([{ name: "Alex Example", email: "alex@example.com" }], { stage: "Final" }));
  assert.equal(answer.results[0].result, "created");
  assert.equal(answer.results[0].candidateId, "samplealex");
  assert.equal((await candidates(ctx)).candidates.length, before);
  assert.equal(db.table("duplicates").length, 0);
});

test("each person gets their own answer: one with an open interview at that stage is skipped, the rest go ahead", async () => {
  const db = await sampled();
  const ctx = await coordinator(db);
  const open = (await threadView(ctx, ALEX, true)).plan;
  const answer = await setUpInterviews(ctx, setup([{ name: "Alex Example", email: "alex@example.com" }, TAYLOR], { stage: open.stage, role: open.role }));
  assert.deepEqual(answer.results.map((each) => each.result), ["already_open", "created"]);
  assert.match(answer.results[0].message ?? "", /already has an open/);
  assert.equal(answer.created, 1);
  assert.equal(answer.skipped, 1);
});

test("the same name and role under another address is held for an admin, and no interview is set up for it", async () => {
  const db = await sampled();
  const ctx = await coordinator(db);
  await setUpInterviews(ctx, setup([TAYLOR]));
  const answer = await setUpInterviews(ctx, setup([{ name: "Taylor Test", email: "taylor.other@example.com" }]));
  assert.equal(answer.results[0].result, "possible_duplicate");
  assert.equal(answer.results[0].threadId, undefined);
  assert.equal(answer.created, 0);
});

test("a list with a mistake in it is refused whole, naming the person, and nothing is written", async () => {
  const db = await sampled();
  const ctx = await coordinator(db);
  const before = db.written();
  const wrong: [Record<string, unknown>, RegExp][] = [
    [setup([TAYLOR, { name: "No Address", email: "not an address" }]), /Person 2.*email/],
    [setup([{ ...TAYLOR, zone: "Mars/Olympus" }]), /Person 1.*time zone/],
    [setup([{ ...TAYLOR, notes: "prefers mornings" }]), /Person 1.*"notes"/],
    [setup([]), /1 to 25 people/],
    [setup(Array.from({ length: 26 }, (_, index) => ({ name: `Person ${index}`, email: `p${index}@example.com` }))), /1 to 25 people/],
    [setup([TAYLOR, { name: "Taylor Again", email: "TAYLOR@example.com" }]), /Person 2.*twice/],
    [setup([TAYLOR], { panel: ["nobody"] }), /interviewers/],
    [setup([TAYLOR], { minutes: 7 }), /length/],
    [setup([TAYLOR], { stage: undefined }), /stage/],
    [setup([TAYLOR], { approve: true }), /"approve"/],
  ];
  for (const [input, message] of wrong) {
    const refused = await refusal(() => setUpInterviews(ctx, input));
    assert.equal(refused?.status, 400, JSON.stringify(input).slice(0, 80));
    assert.match(refused?.message ?? "", message);
  }
  assert.deepEqual(db.written(), before);
});

test("the pipeline as the assistant reads it: where each thread stands, filtered and limited", async () => {
  const db = await sampled();
  const ctx = await as(db, PEOPLE.reader);
  const everything = await pipelineRead(ctx, {});
  assert.equal(everything.total, 3);
  assert.equal(everything.remaining, 0);
  const alex = everything.threads.find((each) => each.threadId === ALEX);
  assert.deepEqual(Object.keys(alex ?? {}).sort(), ["candidateId", "candidateName", "coordinatorName", "daysWaiting", "followups", "next", "pausedUntil", "role", "since", "stage", "state", "stateLabel", "threadId", "threadRef"]);
  const one = await pipelineRead(ctx, { limit: 1 });
  assert.equal(one.threads.length, 1);
  assert.equal(one.remaining, 2);
  const waiting = await pipelineRead(ctx, { status: "needs_outreach" });
  assert.deepEqual(waiting.threads.map((each) => each.candidateName), ["Sam Rivera"]);
  assert.equal(waiting.counts.needs_outreach, 1);
  for (const input of [{ status: "sideways" }, { limit: 0 }, { limit: 51 }, { everyone: true }])
    assert.equal((await refusal(() => pipelineRead(ctx, input)))?.status, 400, JSON.stringify(input));
});
