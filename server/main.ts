// The app's server code as Slice OS runs it: every route the screens call and every tool a
// member's AI calls. Slice OS says who is asking; each function checks what they may do before
// it reads or changes anything. This file and the ones it imports are bundled into the single
// server.ts that Slice OS takes (scripts/bundle.mjs); it is the only one that imports the kit.
import { refuse, serve } from "@slice/server";
import { POWERS, holds } from "./access.ts";
import { adminView, deleteCandidate, loadSamples, readLog, removeSamples, resolveDuplicate, saveSettings, saveTemplate } from "./admin.ts";
import { type Ctx, type Database, type Me, Refused, open } from "./db.ts";
import { busyDue, busyFile, outboxDue, outboxFile, schedulingDue } from "./helper.ts";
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
} from "./records.ts";
import { fileReply } from "./reply.ts";
import { approveOutreach, changeOffer, correct, decide, markHandled, queue, slotSearch } from "./review.ts";

interface Asked {
  me: Me;
  db: Database;
  url: URL;
  params: Record<string, string>;
  body: unknown;
}

/** Runs one request against the store, and says a refusal the way Slice OS shows it. */
async function answer<T>(asked: { me: Me; db: Database }, run: (ctx: Ctx) => Promise<T>): Promise<T> {
  try {
    return await run(await open(asked.db, asked.me));
  } catch (error) {
    if (error instanceof Refused) throw refuse(error.status, error.message);
    throw error;
  }
}
const route =
  <T>(run: (ctx: Ctx, asked: Asked) => Promise<T>) =>
  (asked: Asked) =>
    answer(asked, (ctx) => run(ctx, asked));
const tool =
  <T>(run: (ctx: Ctx, input: Record<string, unknown>) => Promise<T>) =>
  (input: Record<string, unknown>, asked: { me: Me; db: Database }) =>
    answer(asked, (ctx) => run(ctx, input));
const threadId = (input: Record<string, unknown>): string => {
  if (typeof input.threadId !== "string" || !input.threadId) throw new Refused(400, 'Give "threadId".');
  return input.threadId;
};

export default serve({
  tools: {
    scheduling_due: tool(schedulingDue),
    reply_file: tool(fileReply),
    outbox_due: tool(outboxDue),
    outbox_file: tool(outboxFile),
    busy_due: tool(busyDue),
    busy_file: tool(busyFile),
    thread_read: tool((ctx, input) => threadView(ctx, threadId(input), true)),
    slots_search: tool((ctx, input) => slotSearch(ctx, threadId(input))),
    candidate_history: tool(candidateHistory),
    interviews_setup: tool(setUpInterviews),
    interviewers_list: tool((ctx) => interviewers(ctx)),
    pipeline_read: tool(pipelineRead),
  },
  api: {
    // What the person looking may do, so a screen shows only the actions that will work.
    "GET /api/me": route(async (ctx) => ({
      name: ctx.me.name,
      can: Object.fromEntries(Object.keys(POWERS).map((power) => [power, holds(ctx.me, power as keyof typeof POWERS)])),
    })),

    "GET /api/pipeline": route((ctx, { url }) => pipeline(ctx, url.searchParams)),
    "GET /api/follow-ups": route((ctx) => followUps(ctx)),
    "GET /api/threads/:id": route((ctx, { params }) => threadView(ctx, params.id)),
    "GET /api/threads/:id/slots": route((ctx, { params }) => slotSearch(ctx, params.id)),
    "POST /api/threads/:id/close": route((ctx, { params }) => closeThread(ctx, params.id)),
    "POST /api/threads/:id/pause": route((ctx, { params, body }) => pauseThread(ctx, params.id, body)),
    "POST /api/threads/:id/resume": route((ctx, { params }) => resumeThread(ctx, params.id)),
    "POST /api/threads/:id/find-slots": route((ctx, { params }) => findAgain(ctx, params.id)),
    "POST /api/threads/:id/cancel-booking": route((ctx, { params, body }) => cancelBooking(ctx, params.id, body)),

    "GET /api/candidates": route((ctx) => candidates(ctx)),
    "POST /api/candidates": route((ctx, { body }) => addCandidate(ctx, body)),
    "GET /api/candidates/:id": route((ctx, { params }) => candidateHistory(ctx, { candidateId: params.id })),
    "PATCH /api/candidates/:id": route((ctx, { params, body }) => changeCandidate(ctx, params.id, body)),
    "DELETE /api/candidates/:id": route((ctx, { params }) => deleteCandidate(ctx, params.id)),
    "POST /api/plans": route((ctx, { body }) => addPlan(ctx, body)),

    "GET /api/interviewers": route((ctx) => interviewers(ctx)),
    "POST /api/interviewers": route((ctx, { body }) => saveInterviewer(ctx, null, body)),
    "PATCH /api/interviewers/:id": route((ctx, { params, body }) => saveInterviewer(ctx, params.id, body)),

    // The review queue: the only place anything is approved, rejected or corrected.
    "GET /api/queue": route((ctx) => queue(ctx)),
    "POST /api/queue/approve-outreach": route((ctx, { body }) => approveOutreach(ctx, body)),
    "POST /api/queue/:id/review": route((ctx, { params, body }) => decide(ctx, params.id, body)),
    "POST /api/queue/:id/handled": route((ctx, { params, body }) => markHandled(ctx, params.id, body)),
    "POST /api/queue/:id/correct": route((ctx, { params, body }) => correct(ctx, params.id, body)),
    "POST /api/queue/:id/slots": route((ctx, { params, body }) => changeOffer(ctx, params.id, body)),

    "GET /api/admin": route((ctx) => adminView(ctx)),
    "GET /api/admin/log": route((ctx, { url }) => readLog(ctx, url.searchParams)),
    "PUT /api/admin/templates/:kind": route((ctx, { params, body }) => saveTemplate(ctx, params.kind, body)),
    "PUT /api/admin/settings": route((ctx, { body }) => saveSettings(ctx, body)),
    "POST /api/admin/duplicates/:id": route((ctx, { params, body }) => resolveDuplicate(ctx, params.id, body)),
    "POST /api/admin/samples": route((ctx) => loadSamples(ctx)),
    "DELETE /api/admin/samples": route((ctx) => removeSamples(ctx)),
  },
});
