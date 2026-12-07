// The admin operations (PRD C2-09 and C1-13): email templates, settings, possible duplicates,
// the log, deleting a candidate, and sample data. Who holds which power is managed on Slice OS,
// in the app's own Settings there, not here. Every function needs the admin power.
import { need } from "./access.ts";
import { type Ctx, Refused, type Statement, all, at, first, logged, parse, referenceFrom, statement, text } from "./db.ts";
import { ADJUSTABLE, DAY, DEFAULTS, HOUR, type SettingName, settingProblem } from "./settings.ts";
import { DEFAULT_TEMPLATES, TEMPLATE_FIELDS, TEMPLATE_KINDS, TEMPLATE_LABELS, type TemplateKind, render } from "./templates.ts";
import { localOf, utcOf } from "./time.ts";

const NEEDS: Partial<Record<TemplateKind, string>> = { offer: "slots", confirmation: "slot" };

/** Everything the Admin screen shows. */
export async function adminView(ctx: Ctx) {
  need(ctx, "admin");
  const { db } = ctx;
  const saved = await all<{ kind: string; subject: string; body: string; changed_at: string | null }>(db, "SELECT * FROM templates");
  const duplicates = await all<{ id: string; candidate_id: string; name: string; email: string; role: string; reason: string; created_at: string; existing_name: string | null; existing_email: string | null }>(
    db,
    `SELECT d.*, c.name AS existing_name, c.email AS existing_email FROM duplicates d LEFT JOIN candidates c ON c.id = d.candidate_id
     WHERE d.status = 'open' ORDER BY d.created_at, d.id LIMIT 200`,
  );
  const counts = await first<{ candidates: number; interviewers: number; threads: number }>(
    db,
    "SELECT (SELECT COUNT(*) FROM candidates) AS candidates, (SELECT COUNT(*) FROM interviewers) AS interviewers, (SELECT COUNT(*) FROM threads) AS threads",
  );
  const samples = await first<{ count: number }>(db, "SELECT COUNT(*) AS count FROM candidates WHERE created_by = 'sample'");
  return {
    templates: TEMPLATE_KINDS.map((kind) => {
      const own = saved.find((row) => row.kind === kind);
      return {
        kind,
        label: TEMPLATE_LABELS[kind],
        subject: own?.subject ?? DEFAULT_TEMPLATES[kind].subject,
        body: own?.body ?? DEFAULT_TEMPLATES[kind].body,
        changed: Boolean(own),
        changedAt: own?.changed_at ?? null,
        needs: NEEDS[kind] ?? null,
      };
    }),
    templateFields: TEMPLATE_FIELDS,
    settings: Object.entries(ADJUSTABLE).map(([name, range]) => ({
      name,
      label: range.label,
      value: ctx.settings[name as SettingName],
      usual: DEFAULTS[name as SettingName],
      least: range.least,
      most: range.most,
      whole: !name.startsWith("CONFIDENCE"),
    })),
    duplicates: duplicates.map((row) => ({
      id: row.id,
      reason: row.reason,
      held: { name: row.name, email: row.email, role: row.role },
      existing: row.existing_name ? { id: row.candidate_id, name: row.existing_name, email: row.existing_email } : null,
      createdAt: row.created_at,
    })),
    counts: counts ?? { candidates: 0, interviewers: 0, threads: 0 },
    samples: samples?.count ?? 0,
  };
}

/** Saves one email template, or puts back the one the app came with (`reset`). */
export async function saveTemplate(ctx: Ctx, kind: string, body: unknown) {
  need(ctx, "admin");
  if (!TEMPLATE_KINDS.includes(kind as TemplateKind)) throw new Refused(404, "There is no such template.");
  const sent = (body ?? {}) as { subject?: unknown; body?: unknown; reset?: unknown };
  if (sent.reset === true) {
    await ctx.db.batch([statement(ctx.db, "DELETE FROM templates WHERE kind = ?", kind), ...logged(ctx, "template_reset", null, { kind })]);
    return { result: "reset" };
  }
  const subject = text(sent.subject, "subject", 200);
  const words = text(sent.body, "body", 4000);
  const used = [...`${subject} ${words}`.matchAll(/\{\{\s*([^}]*?)\s*\}\}/g)].map((found) => found[1]);
  const unknown = used.find((name) => !TEMPLATE_FIELDS.includes(name));
  if (unknown !== undefined)
    throw new Refused(400, `"{{${unknown.slice(0, 40)}}}" is not a field. The fields are: ${TEMPLATE_FIELDS.map((name) => `{{${name}}}`).join(", ")}.`);
  const needed = NEEDS[kind as TemplateKind];
  if (needed && !words.includes(`{{${needed}}}`)) throw new Refused(400, `This template's body must contain {{${needed}}}, where the time${needed === "slots" ? "s go" : " goes"}.`);
  await ctx.db.batch([
    statement(
      ctx.db,
      "INSERT INTO templates (kind, subject, body, changed_by, changed_at) VALUES (?, ?, ?, ?, ?) ON CONFLICT (kind) DO UPDATE SET subject = excluded.subject, body = excluded.body, changed_by = excluded.changed_by, changed_at = excluded.changed_at",
      kind,
      subject,
      words,
      ctx.me.id,
      at(ctx.now),
    ),
    ...logged(ctx, "template_changed", null, { kind }),
  ]);
  return { result: "saved" };
}

/** Saves settings: `{ "MAX_FOLLOWUPS": 3 }`. A value of null puts the usual one back. */
export async function saveSettings(ctx: Ctx, body: unknown) {
  need(ctx, "admin");
  const sent = body && typeof body === "object" && !Array.isArray(body) ? (body as Record<string, unknown>) : {};
  const names = Object.keys(sent);
  if (names.length === 0 || names.length > 30) throw new Refused(400, "Send the settings to change, by name.");
  const next: Record<string, unknown> = { ...ctx.settings };
  const statements: Statement[] = [];
  for (const name of names) {
    const value = sent[name];
    if (value === null) {
      if (!ADJUSTABLE[name as SettingName]) throw new Refused(400, `"${name.slice(0, 40)}" is not a setting that can be changed here.`);
      next[name] = DEFAULTS[name as SettingName];
      statements.push(statement(ctx.db, "DELETE FROM settings WHERE name = ?", name));
      continue;
    }
    const problem = settingProblem(name, value);
    if (problem) throw new Refused(400, problem);
    next[name] = value;
    statements.push(
      statement(
        ctx.db,
        "INSERT INTO settings (name, value, changed_by, changed_at) VALUES (?, ?, ?, ?) ON CONFLICT (name) DO UPDATE SET value = excluded.value, changed_by = excluded.changed_by, changed_at = excluded.changed_at",
        name,
        JSON.stringify(value),
        ctx.me.id,
        at(ctx.now),
      ),
    );
  }
  if ((next.CONFIDENCE_REVIEW as number) > (next.CONFIDENCE_OK as number))
    throw new Refused(400, "The low-confidence line cannot be above the confidence needed to draft without review.");
  await ctx.db.batch([...statements, ...logged(ctx, "settings_changed", null, { names })]);
  return { result: "saved" };
}

/**
 * Decides a possible duplicate. "same": they are one person; an address that was new is kept
 * as another address of the record already there. "different": they are two people; the held
 * record is added, which is only possible when its address is not already on record.
 */
export async function resolveDuplicate(ctx: Ctx, id: string, body: unknown) {
  need(ctx, "admin");
  const decision = (body as { decision?: unknown } | null)?.decision;
  if (decision !== "same" && decision !== "different") throw new Refused(400, '"decision" is "same" or "different".');
  const { db } = ctx;
  const held = await first<{ id: string; candidate_id: string; name: string; email: string; role: string; reason: string; status: string }>(
    db,
    "SELECT * FROM duplicates WHERE id = ?",
    id,
  );
  if (!held || held.status !== "open") throw new Refused(409, "That possible duplicate was already decided.");
  const existing = await first<{ id: string; email: string; aliases: string }>(db, "SELECT id, email, aliases FROM candidates WHERE id = ?", held.candidate_id);
  const done = statement(db, "UPDATE duplicates SET status = ? WHERE id = ?", decision, id);
  const statements: Statement[] = [done];
  if (decision === "same" && existing && held.email !== existing.email) {
    const aliases = parse<string[]>(existing.aliases, []);
    if (!aliases.includes(held.email) && aliases.length < 5)
      statements.push(statement(db, "UPDATE candidates SET aliases = ? WHERE id = ?", JSON.stringify([...aliases, held.email]), existing.id));
  }
  if (decision === "different") {
    const taken = await first<{ id: string }>(
      db,
      "SELECT id FROM candidates WHERE email = ? OR EXISTS (SELECT 1 FROM json_each(candidates.aliases) WHERE json_each.value = ?) LIMIT 1",
      held.email,
      held.email,
    );
    if (taken) throw new Refused(409, "Two candidates cannot share one address. If they are different people, add the second with their own address.");
    statements.push(
      statement(
        db,
        "INSERT INTO candidates (id, name, email, role, created_at, created_by) VALUES (?, ?, ?, ?, ?, ?)",
        ctx.newId(),
        held.name,
        held.email,
        held.role,
        at(ctx.now),
        ctx.me.id,
      ),
    );
  }
  await db.batch([...statements, ...logged(ctx, "duplicate_decided", null, { duplicateId: id, decision })]);
  return { result: decision };
}

/** The permanent log, newest first. It holds IDs and counts, never a candidate's name or words. */
export async function readLog(ctx: Ctx, query: URLSearchParams) {
  need(ctx, "admin");
  const before = query.get("before");
  const rows = await all<{ id: string; at: string; actor_name: string; action: string; thread_id: string | null; detail: string }>(
    ctx.db,
    `SELECT l.id, l.at, l.actor_name, l.action, l.thread_id, l.detail FROM log l ${before ? "WHERE l.at < ?" : ""} ORDER BY l.at DESC, l.id DESC LIMIT 201`,
    ...(before ? [before] : []),
  );
  return {
    lines: rows.slice(0, 200).map((row) => ({ at: row.at, by: row.actor_name, action: row.action, threadId: row.thread_id, detail: parse<Record<string, unknown>>(row.detail, {}) })),
    more: rows.length > 200,
  };
}

/** The statements that remove everything linked to these candidates. */
function removal(ctx: Ctx, where: string, ...values: unknown[]): Statement[] {
  const { db } = ctx;
  const threads = `SELECT id FROM threads WHERE candidate_id IN (SELECT id FROM candidates WHERE ${where})`;
  const run = (sql: string, times = 1) => statement(db, sql, ...Array.from({ length: times }, () => values).flat());
  return [
    run(`DELETE FROM labels WHERE analysis_id IN (SELECT id FROM analyses WHERE thread_id IN (${threads}))`),
    run(`DELETE FROM windows WHERE thread_id IN (${threads})`),
    run(`DELETE FROM analyses WHERE thread_id IN (${threads})`),
    run(`DELETE FROM messages WHERE thread_id IN (${threads})`),
    run(`DELETE FROM offer_slots WHERE offer_id IN (SELECT id FROM offers WHERE thread_id IN (${threads}))`),
    run(`DELETE FROM offers WHERE thread_id IN (${threads})`),
    run(`DELETE FROM bookings WHERE thread_id IN (${threads})`),
    run(`DELETE FROM outbox WHERE thread_id IN (${threads})`),
    run(`DELETE FROM reviews WHERE thread_id IN (${threads})`),
    // The log is kept, but its lines no longer point at a thread of this person.
    run(`UPDATE log SET thread_id = NULL WHERE thread_id IN (${threads})`),
    run(`DELETE FROM threads WHERE candidate_id IN (SELECT id FROM candidates WHERE ${where})`),
    run(`DELETE FROM plans WHERE candidate_id IN (SELECT id FROM candidates WHERE ${where})`),
    run(`DELETE FROM duplicates WHERE candidate_id IN (SELECT id FROM candidates WHERE ${where})`),
    run(`DELETE FROM candidates WHERE ${where}`),
  ];
}

/**
 * Deletes a candidate and everything linked to them (C1-13): threads, analyses, evidence
 * phrases, windows, offers, bookings and drafts. Refused while an interview is still on a
 * calendar, so the event is cancelled first and nobody turns up to a meeting nobody runs.
 */
export async function deleteCandidate(ctx: Ctx, id: string) {
  need(ctx, "admin");
  const { db } = ctx;
  const candidate = await first<{ id: string }>(db, "SELECT id FROM candidates WHERE id = ?", id);
  if (!candidate) throw new Refused(404, "There is no such candidate.");
  const upcoming = await first<{ id: string }>(
    db,
    "SELECT b.id FROM bookings b JOIN threads t ON t.id = b.thread_id WHERE t.candidate_id = ? AND b.status IN ('approved', 'booked') AND b.end > ?",
    id,
    at(ctx.now),
  );
  if (upcoming) throw new Refused(409, "This candidate has an interview booked. Cancel the booking first, so the calendar event is removed, then delete.");
  const counted = await first<{ threads: number }>(db, "SELECT COUNT(*) AS threads FROM threads WHERE candidate_id = ?", id);
  await db.batch([...removal(ctx, "id = ?", id), ...logged(ctx, "candidate_deleted", null, { threads: counted?.threads ?? 0 })]);
  return { result: "deleted" };
}

// ---- Sample data: invented people at example.com, for trying the app and for its tests ----

const SAMPLE_PANEL = [
  { id: "samplemorgan", name: "Morgan Lee", email: "morgan.lee@example.com", zone: "America/New_York" },
  { id: "sampledevon", name: "Devon Park", email: "devon.park@example.com", zone: "America/Chicago" },
];
const SAMPLE_PEOPLE = [
  { key: "alex", name: "Alex Example", email: "alex@example.com", role: "Product Designer", sent: 20 * HOUR },
  { key: "jordan", name: "Jordan Kim", email: "jordan.kim@example.com", role: "Data Analyst", sent: 3 * DAY },
  { key: "sam", name: "Sam Rivera", email: "sam.rivera@example.com", role: "Product Designer", sent: null },
];

/**
 * Loads three invented candidates and two invented interviewers, so the whole flow can be
 * tried: one thread waiting for a reply, one that has waited long enough for a follow-up, and
 * one whose outreach waits for approval. Only into an app that holds nobody yet.
 */
export async function loadSamples(ctx: Ctx) {
  need(ctx, "admin");
  const { db, now } = ctx;
  const counts = await first<{ people: number }>(db, "SELECT (SELECT COUNT(*) FROM candidates) + (SELECT COUNT(*) FROM interviewers) AS people");
  if ((counts?.people ?? 0) > 0) throw new Refused(409, "Sample data can only be loaded while the app holds no candidates and no interviewers.");
  const time = at(now);
  const statements: Statement[] = [];
  // Each interviewer is busy 13:00 to 14:00 their time on the next three days, and nothing more.
  for (const person of SAMPLE_PANEL) {
    statements.push(
      statement(
        db,
        "INSERT INTO interviewers (id, name, email, zone, work_start, work_end, work_days, calendar, busy_at, busy_from, busy_to, created_at) VALUES (?, ?, ?, ?, 540, 1020, '[0,1,2,3,4]', ?, ?, ?, ?, ?)",
        person.id,
        person.name,
        person.email,
        person.zone,
        person.email,
        time,
        time,
        at(now + 15 * DAY),
        time,
      ),
    );
    const today = localOf(now, person.zone).date;
    for (let day = 1; day <= 3; day++) {
      const date = new Date(Date.parse(`${today}T00:00:00Z`) + day * DAY).toISOString().slice(0, 10);
      statements.push(
        statement(db, "INSERT INTO busy (interviewer_id, start, end) VALUES (?, ?, ?)", person.id, at(utcOf(date, 13 * 60, person.zone)), at(utcOf(date, 14 * 60, person.zone))),
      );
    }
  }
  const panel = JSON.stringify(SAMPLE_PANEL.map((person) => person.id));
  for (const person of SAMPLE_PEOPLE) {
    const candidateId = `sample${person.key}`;
    const planId = `sampleplan${person.key}`;
    const threadId = `samplethread${person.key}`;
    const ref = referenceFrom(threadId);
    const sentAt = person.sent === null ? null : at(now - person.sent);
    const email = render(
      DEFAULT_TEMPLATES.outreach,
      {
        candidateName: person.name,
        candidateFirstName: person.name.split(" ")[0],
        role: person.role,
        stage: "First interview",
        minutes: "45",
        format: "video",
        panel: "Morgan Lee and Devon Park",
        coordinatorName: ctx.me.name,
      },
      ref,
    );
    statements.push(
      statement(db, "INSERT INTO candidates (id, name, email, role, created_at, created_by) VALUES (?, ?, ?, ?, ?, 'sample')", candidateId, person.name, person.email, person.role, time),
      statement(
        db,
        "INSERT INTO plans (id, candidate_id, role, stage, minutes, format, panel, created_at, created_by) VALUES (?, ?, ?, 'First interview', 45, 'video', ?, ?, ?)",
        planId,
        candidateId,
        person.role,
        panel,
        time,
        ctx.me.id,
      ),
      statement(
        db,
        "INSERT INTO threads (id, ref, plan_id, candidate_id, coordinator_id, coordinator_name, state, waiting_since, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
        threadId,
        ref,
        planId,
        candidateId,
        ctx.me.id,
        ctx.me.name,
        sentAt ? "waiting_reply" : "needs_outreach",
        sentAt,
        sentAt ?? time,
      ),
      statement(
        db,
        "INSERT INTO outbox (id, thread_id, kind, recipient, subject, body, status, decided_by, decided_name, decided_at, sent_ref, sent_at, created_at) VALUES (?, ?, 'outreach', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
        `sampleout${person.key}`,
        threadId,
        person.email,
        email.subject,
        email.body,
        sentAt ? "sent" : "waiting",
        sentAt ? ctx.me.id : null,
        sentAt ? ctx.me.name : null,
        sentAt,
        sentAt ? `sample-sent-${person.key}` : null,
        sentAt,
        sentAt ?? time,
      ),
    );
    if (sentAt)
      statements.push(
        statement(db, "INSERT INTO messages (id, thread_id, message_id, direction, kind, at) VALUES (?, ?, ?, 'sent', 'outreach', ?)", `samplemsg${person.key}`, threadId, `sample-sent-${person.key}`, sentAt),
      );
  }
  await db.batch([...statements, ...logged(ctx, "samples_loaded", null, { candidates: SAMPLE_PEOPLE.length, interviewers: SAMPLE_PANEL.length })]);
  return { result: "loaded", candidates: SAMPLE_PEOPLE.length, interviewers: SAMPLE_PANEL.length };
}

/** Removes the sample people and everything linked to them. People added by hand are untouched. */
export async function removeSamples(ctx: Ctx) {
  need(ctx, "admin");
  const { db } = ctx;
  const ids = SAMPLE_PANEL.map((person) => person.id);
  // A sample interviewer on a real candidate's plan is kept, so that plan still has its panel.
  const used = await all<{ panel: string }>(db, "SELECT p.panel FROM plans p JOIN candidates c ON c.id = p.candidate_id WHERE c.created_by != 'sample'");
  const keep = new Set(used.flatMap((plan) => parse<string[]>(plan.panel, [])));
  const gone = ids.filter((id) => !keep.has(id));
  await db.batch([
    ...removal(ctx, "created_by = 'sample'"),
    ...gone.flatMap((id) => [statement(db, "DELETE FROM busy WHERE interviewer_id = ?", id), statement(db, "DELETE FROM interviewers WHERE id = ?", id)]),
    ...logged(ctx, "samples_removed", null, { interviewers: gone.length }),
  ]);
  return { result: "removed" };
}
