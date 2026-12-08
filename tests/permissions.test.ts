// Permissions (PRD C1-11 and C5 section 4): every tool and every route is refused without its
// power, and for someone who is not signed in, which is how a suspended member arrives.
import assert from "node:assert/strict";
import { test } from "node:test";
import { adminView, deleteCandidate, loadSamples, readLog, removeSamples, resolveDuplicate, saveSettings, saveTemplate } from "../server/admin.ts";
import type { Ctx } from "../server/db.ts";
import { busyDue, busyFile, outboxDue, outboxFile, schedulingDue } from "../server/helper.ts";
import {
  addCandidate,
  addPlan,
  cancelBooking,
  candidateHistory,
  candidates,
  changeCandidate,
  closeThread,
  findAgain,
  followUps,
  interviewers,
  pauseThread,
  pipeline,
  pipelineRead,
  resumeThread,
  saveInterviewer,
  setUpInterviews,
  threadView,
} from "../server/records.ts";
import { fileReply } from "../server/reply.ts";
import { approveOutreach, changeOffer, correct, decide, markHandled, queue, slotSearch } from "../server/review.ts";
import { TOOLS } from "../server/tools.ts";
import { ALEX, PEOPLE, as, refusal, reply, sampled } from "./support.ts";

type Power = "read" | "review" | "run" | "admin";
const none = new URLSearchParams();
/** Everything a tool or a route can be asked to do, with the powers that allow it. */
const ACTIONS: [string, Power[], (ctx: Ctx) => Promise<unknown>][] = [
  ["tool scheduling_due", ["run"], (ctx) => schedulingDue(ctx, {})],
  ["tool reply_file", ["run"], (ctx) => fileReply(ctx, reply())],
  ["tool outbox_due", ["run"], (ctx) => outboxDue(ctx, {})],
  ["tool outbox_file", ["run"], (ctx) => outboxFile(ctx, { outboxId: "sampleoutsam", sentMessageId: "x", sentAt: "2026-12-07T15:00:00Z" })],
  ["tool busy_due", ["run"], (ctx) => busyDue(ctx, {})],
  ["tool busy_file", ["run"], (ctx) => busyFile(ctx, { interviewerId: "samplemorgan", from: "2026-12-07T15:00:00Z", to: "2026-12-22T15:00:00Z", blocks: [] })],
  ["tool thread_read", ["read", "review", "admin"], (ctx) => threadView(ctx, ALEX, true)],
  ["tool slots_search", ["read", "review", "admin"], (ctx) => slotSearch(ctx, ALEX)],
  ["tool candidate_history", ["read", "review", "admin"], (ctx) => candidateHistory(ctx, { candidateId: "samplealex" })],
  ["tool interviews_setup", ["review"], (ctx) => setUpInterviews(ctx, { people: [{ name: "Taylor Test", email: "taylor@example.com" }], role: "Engineer", stage: "First round", minutes: 45, format: "video", panel: ["samplemorgan"] })],
  ["tool interviewers_list", ["read", "review", "admin"], (ctx) => interviewers(ctx)],
  ["tool pipeline_read", ["read", "review", "admin"], (ctx) => pipelineRead(ctx, {})],
  ["GET /api/pipeline", ["read", "review", "admin"], (ctx) => pipeline(ctx, none)],
  ["GET /api/follow-ups", ["read", "review", "admin"], (ctx) => followUps(ctx)],
  ["GET /api/threads/:id", ["read", "review", "admin"], (ctx) => threadView(ctx, ALEX)],
  ["GET /api/candidates", ["read", "review", "admin"], (ctx) => candidates(ctx)],
  ["GET /api/interviewers", ["read", "review", "admin"], (ctx) => interviewers(ctx)],
  ["POST /api/threads/:id/close", ["review"], (ctx) => closeThread(ctx, ALEX)],
  ["POST /api/threads/:id/pause", ["review"], (ctx) => pauseThread(ctx, ALEX, { until: "2026-12-20" })],
  ["POST /api/threads/:id/resume", ["review"], (ctx) => resumeThread(ctx, ALEX)],
  ["POST /api/threads/:id/find-slots", ["review"], (ctx) => findAgain(ctx, ALEX)],
  ["POST /api/threads/:id/cancel-booking", ["review"], (ctx) => cancelBooking(ctx, ALEX, {})],
  ["POST /api/candidates", ["review"], (ctx) => addCandidate(ctx, { name: "Taylor Test", email: "taylor@example.com", role: "Engineer" })],
  ["PATCH /api/candidates/:id", ["review"], (ctx) => changeCandidate(ctx, "samplealex", { zone: "America/Chicago" })],
  ["POST /api/plans", ["review"], (ctx) => addPlan(ctx, { candidateId: "samplealex", stage: "Final", minutes: 45, format: "video", panel: ["samplemorgan"] })],
  ["POST /api/interviewers", ["review"], (ctx) => saveInterviewer(ctx, null, { name: "Pat Panel", email: "pat@example.com", zone: "UTC", workStart: "09:00", workEnd: "17:00", workDays: ["mon"] })],
  ["GET /api/queue", ["review"], (ctx) => queue(ctx)],
  ["POST /api/queue/:id/review", ["review"], (ctx) => decide(ctx, "d_sampleoutsam", { decision: "approved", version: 1 })],
  ["POST /api/queue/approve-outreach", ["review"], (ctx) => approveOutreach(ctx, { items: [{ id: "d_sampleoutsam", version: 1 }] })],
  ["POST /api/queue/:id/handled", ["review"], (ctx) => markHandled(ctx, "r_none", { version: 1 })],
  ["POST /api/queue/:id/correct", ["review"], (ctx) => correct(ctx, "r_none", { version: 1, windows: [] })],
  ["POST /api/queue/:id/slots", ["review"], (ctx) => changeOffer(ctx, "d_sampleoutsam", { version: 1, slots: [] })],
  ["GET /api/admin", ["admin"], (ctx) => adminView(ctx)],
  ["GET /api/admin/log", ["admin"], (ctx) => readLog(ctx, none)],
  ["PUT /api/admin/templates/:kind", ["admin"], (ctx) => saveTemplate(ctx, "outreach", { subject: "Hello", body: "Hi {{candidateFirstName}}" })],
  ["PUT /api/admin/settings", ["admin"], (ctx) => saveSettings(ctx, { MAX_FOLLOWUPS: 3 })],
  ["POST /api/admin/duplicates/:id", ["admin"], (ctx) => resolveDuplicate(ctx, "none", { decision: "same" })],
  ["DELETE /api/candidates/:id", ["admin"], (ctx) => deleteCandidate(ctx, "samplejordan")],
  ["POST /api/admin/samples", ["admin"], (ctx) => loadSamples(ctx)],
  ["DELETE /api/admin/samples", ["admin"], (ctx) => removeSamples(ctx)],
];

test("every tool the app declares is covered here", () => {
  const covered = ACTIONS.filter(([name]) => name.startsWith("tool ")).map(([name]) => name.slice(5));
  assert.deepEqual(covered.sort(), TOOLS.map((tool) => tool.name).sort());
});

for (const [name, powers, run] of ACTIONS) {
  test(`${name}: refused without ${powers.join(" or ")}, and for nobody signed in`, async () => {
    const db = await sampled();
    const before = db.written();
    const without = await refusal(async () => run(await as(db, PEOPLE.nobody)));
    assert.equal(without?.status, 403);
    assert.match(without?.message ?? "", /^You have not been given permission to /);
    const signedOut = await refusal(async () => run(await as(db, PEOPLE.signedOut)));
    assert.deepEqual(signedOut, { status: 401, message: "Nobody is signed in." });
    // Each of the other powers alone is not enough either.
    for (const [who, member] of Object.entries(PEOPLE)) {
      if (member.manager || member.powers.length !== 1 || powers.includes(member.powers[0] as Power)) continue;
      const other = await refusal(async () => run(await as(db, member)));
      assert.equal(other?.status, 403, `${who} was let through`);
    }
    assert.deepEqual(db.written(), before, "a refusal writes nothing");
  });
}

test("the power is enough: nobody holding it is refused for lack of permission", async () => {
  for (const [name, powers, run] of ACTIONS) {
    const db = await sampled();
    const member = { id: "m_with", name: "Wren With", manager: false, powers: [powers[0]] };
    const refused = await refusal(async () => run(await as(db, member)));
    assert.ok(refused === null || ![401, 403].includes(refused.status), `${name}: ${refused?.message}`);
  }
});

test("an owner or editor of the app holds every power", async () => {
  for (const [name, , run] of ACTIONS) {
    const db = await sampled();
    const refused = await refusal(async () => run(await as(db, PEOPLE.owner)));
    assert.ok(refused === null || ![401, 403].includes(refused.status), `${name}: ${refused?.message}`);
  }
});
