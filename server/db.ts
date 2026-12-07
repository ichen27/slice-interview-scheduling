// The app's one shared record (PRD C1): candidates, interview plans, threads, the analysis of
// each reply, slot offers, bookings, what is waiting to be sent, and a permanent log. Slice OS
// gives each app a database of its own (SQLite, through Cloudflare D1); these are its tables.
// Nothing here decides who may do what: the tools and routes check that first (access.ts).
//
// What is never kept: the text of an email (only the message's ID, when it arrived, and short
// evidence phrases), and the details of a panelist's meetings (only when they are busy).
import { type Settings, withSaved } from "./settings.ts";

export interface Statement {
  bind(...values: unknown[]): Statement;
  first<T>(): Promise<T | null>;
  all<T>(): Promise<{ results: T[] }>;
  run(): Promise<unknown>;
}
/** The app's database, as Slice OS hands it to server code. Tests pass one of their own. */
export interface Database {
  prepare(sql: string): Statement;
  batch(statements: Statement[]): Promise<unknown>;
}
/** Who is asking, as Slice OS says. Never an email address. */
export interface Me {
  id: string;
  name: string;
  manager: boolean;
  powers: string[];
}
/** What every piece of logic is given: the store, who is asking, the time and the settings. */
export interface Ctx {
  db: Database;
  me: Me;
  now: number;
  settings: Settings;
  /** A new ID for a row. Tests pass a counter so results can be compared. */
  newId: () => string;
}

/** A refusal in words the person, or their assistant, is shown. */
export class Refused extends Error {
  readonly status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

const SCHEMA = [
  // One record per candidate (C1-01, C1-03). A second record with the same address is refused
  // here and held in `duplicates` for an admin.
  `CREATE TABLE IF NOT EXISTS candidates (
    id TEXT PRIMARY KEY, name TEXT NOT NULL, email TEXT NOT NULL, aliases TEXT NOT NULL DEFAULT '[]',
    role TEXT NOT NULL DEFAULT '', zone TEXT, zone_source TEXT, created_at TEXT NOT NULL, created_by TEXT NOT NULL)`,
  `CREATE UNIQUE INDEX IF NOT EXISTS candidates_email ON candidates (email)`,
  `CREATE TABLE IF NOT EXISTS duplicates (
    id TEXT PRIMARY KEY, candidate_id TEXT NOT NULL, name TEXT NOT NULL, email TEXT NOT NULL, role TEXT NOT NULL,
    reason TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'open', created_at TEXT NOT NULL, created_by TEXT NOT NULL)`,
  // Interviewers: working hours and where their calendar is (C1-06). `busy` holds only when
  // they are busy, as the coordinator's assistant last filed it; never a title or an attendee.
  `CREATE TABLE IF NOT EXISTS interviewers (
    id TEXT PRIMARY KEY, name TEXT NOT NULL, email TEXT NOT NULL, zone TEXT NOT NULL,
    work_start INTEGER NOT NULL, work_end INTEGER NOT NULL, work_days TEXT NOT NULL, calendar TEXT NOT NULL DEFAULT '',
    busy_at TEXT, busy_from TEXT, busy_to TEXT, active INTEGER NOT NULL DEFAULT 1, created_at TEXT NOT NULL)`,
  `CREATE UNIQUE INDEX IF NOT EXISTS interviewers_email ON interviewers (email)`,
  `CREATE TABLE IF NOT EXISTS busy (interviewer_id TEXT NOT NULL, start TEXT NOT NULL, end TEXT NOT NULL)`,
  `CREATE INDEX IF NOT EXISTS busy_who ON busy (interviewer_id, start)`,
  // An interview plan per candidate and stage (C1-02). One open plan per stage.
  `CREATE TABLE IF NOT EXISTS plans (
    id TEXT PRIMARY KEY, candidate_id TEXT NOT NULL, role TEXT NOT NULL, stage TEXT NOT NULL, minutes INTEGER NOT NULL,
    format TEXT NOT NULL, panel TEXT NOT NULL, earliest TEXT, latest TEXT, video TEXT NOT NULL DEFAULT '',
    status TEXT NOT NULL DEFAULT 'open', created_at TEXT NOT NULL, created_by TEXT NOT NULL)`,
  `CREATE UNIQUE INDEX IF NOT EXISTS plans_one_open ON plans (candidate_id, stage) WHERE status = 'open'`,
  // One thread per plan: where scheduling stands, and what it is waiting for.
  `CREATE TABLE IF NOT EXISTS threads (
    id TEXT PRIMARY KEY, ref TEXT NOT NULL UNIQUE, plan_id TEXT NOT NULL, candidate_id TEXT NOT NULL,
    coordinator_id TEXT NOT NULL, coordinator_name TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'open',
    state TEXT NOT NULL DEFAULT 'needs_outreach', paused_until TEXT, waiting_since TEXT,
    followups INTEGER NOT NULL DEFAULT 0, rounds INTEGER NOT NULL DEFAULT 0, last_action_at TEXT, created_at TEXT NOT NULL)`,
  // Each message in a thread: its ID, direction and time (C1-04). No body.
  `CREATE TABLE IF NOT EXISTS messages (
    id TEXT PRIMARY KEY, thread_id TEXT NOT NULL, message_id TEXT NOT NULL UNIQUE, direction TEXT NOT NULL,
    kind TEXT NOT NULL, at TEXT NOT NULL)`,
  // One analysis per received message (C1-05), and the windows it became.
  `CREATE TABLE IF NOT EXISTS analyses (
    id TEXT PRIMARY KEY, thread_id TEXT NOT NULL, message_id TEXT NOT NULL UNIQUE, class TEXT NOT NULL,
    zone TEXT, zone_source TEXT, confidence REAL NOT NULL, needs_human INTEGER NOT NULL, reasons TEXT NOT NULL,
    accepts_index INTEGER, return_date TEXT, result TEXT NOT NULL, corrected_by TEXT, corrected_at TEXT, at TEXT NOT NULL)`,
  `CREATE TABLE IF NOT EXISTS windows (
    id TEXT PRIMARY KEY, analysis_id TEXT NOT NULL, thread_id TEXT NOT NULL, kind TEXT NOT NULL, strength TEXT NOT NULL,
    start TEXT NOT NULL, end TEXT NOT NULL, open_end INTEGER NOT NULL DEFAULT 0, evidence TEXT, confidence REAL NOT NULL,
    flags TEXT NOT NULL DEFAULT '[]', current INTEGER NOT NULL DEFAULT 1, source TEXT NOT NULL DEFAULT 'analysis')`,
  `CREATE INDEX IF NOT EXISTS windows_thread ON windows (thread_id, current)`,
  // A corrected analysis is kept as a labeled example for later checks (C3-14).
  `CREATE TABLE IF NOT EXISTS labels (
    id TEXT PRIMARY KEY, analysis_id TEXT NOT NULL, before TEXT NOT NULL, after TEXT NOT NULL, by_id TEXT NOT NULL, at TEXT NOT NULL)`,
  // Slot offers (C1-07): up to three slots, their hold time and how each ended.
  `CREATE TABLE IF NOT EXISTS offers (
    id TEXT PRIMARY KEY, thread_id TEXT NOT NULL, plan_id TEXT NOT NULL, analysis_id TEXT, round INTEGER NOT NULL,
    hold_until TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'drafted', created_at TEXT NOT NULL)`,
  `CREATE TABLE IF NOT EXISTS offer_slots (
    id TEXT PRIMARY KEY, offer_id TEXT NOT NULL, idx INTEGER NOT NULL, start TEXT NOT NULL, end TEXT NOT NULL,
    reason TEXT NOT NULL, outcome TEXT NOT NULL DEFAULT 'offered')`,
  `CREATE INDEX IF NOT EXISTS offer_slots_offer ON offer_slots (offer_id, idx)`,
  // Bookings (C1-08). A second booking for the same plan is refused unless the first is cancelled.
  `CREATE TABLE IF NOT EXISTS bookings (
    id TEXT PRIMARY KEY, plan_id TEXT NOT NULL, thread_id TEXT NOT NULL, offer_id TEXT, start TEXT NOT NULL, end TEXT NOT NULL,
    panel TEXT NOT NULL, event_id TEXT, status TEXT NOT NULL DEFAULT 'awaiting_confirmation', version INTEGER NOT NULL DEFAULT 1,
    approved_by TEXT, approved_name TEXT, approved_at TEXT, created_at TEXT NOT NULL)`,
  `CREATE UNIQUE INDEX IF NOT EXISTS bookings_one ON bookings (plan_id) WHERE status != 'cancelled'`,
  // Everything outgoing: a draft until a coordinator approves it, then handed to the assistant.
  `CREATE TABLE IF NOT EXISTS outbox (
    id TEXT PRIMARY KEY, thread_id TEXT NOT NULL, kind TEXT NOT NULL, recipient TEXT NOT NULL DEFAULT '',
    subject TEXT NOT NULL DEFAULT '', body TEXT NOT NULL DEFAULT '', event TEXT, offer_id TEXT, booking_id TEXT,
    status TEXT NOT NULL DEFAULT 'waiting', version INTEGER NOT NULL DEFAULT 1, decided_by TEXT, decided_name TEXT,
    decided_at TEXT, tries INTEGER NOT NULL DEFAULT 0, tried_at TEXT, fail_detail TEXT, sent_ref TEXT, sent_at TEXT,
    created_at TEXT NOT NULL)`,
  `CREATE INDEX IF NOT EXISTS outbox_status ON outbox (status, created_at)`,
  // Replies a person must look at, each with its reasons.
  `CREATE TABLE IF NOT EXISTS reviews (
    id TEXT PRIMARY KEY, thread_id TEXT NOT NULL, analysis_id TEXT, reasons TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'open',
    version INTEGER NOT NULL DEFAULT 1, handled_by TEXT, handled_name TEXT, handled_at TEXT, created_at TEXT NOT NULL)`,
  // The permanent log (C1-09). Rows are only ever added. It holds IDs and counts, never a
  // name, an address or a candidate's words.
  `CREATE TABLE IF NOT EXISTS log (
    id TEXT PRIMARY KEY, at TEXT NOT NULL, actor_id TEXT NOT NULL, actor_name TEXT NOT NULL, action TEXT NOT NULL,
    thread_id TEXT, detail TEXT NOT NULL DEFAULT '{}')`,
  `CREATE INDEX IF NOT EXISTS log_thread ON log (thread_id, at)`,
  `CREATE TABLE IF NOT EXISTS templates (kind TEXT PRIMARY KEY, subject TEXT NOT NULL, body TEXT NOT NULL, changed_by TEXT, changed_at TEXT)`,
  `CREATE TABLE IF NOT EXISTS settings (name TEXT PRIMARY KEY, value TEXT NOT NULL, changed_by TEXT, changed_at TEXT)`,
];

// The tables are made the first time the code runs against a database, in one request.
const made = new WeakSet<object>();
export async function ready(db: Database): Promise<void> {
  if (made.has(db)) return;
  await db.batch(SCHEMA.map((sql) => db.prepare(sql)));
  made.add(db);
}

export const all = <T>(db: Database, sql: string, ...values: unknown[]): Promise<T[]> =>
  db
    .prepare(sql)
    .bind(...values)
    .all<T>()
    .then((answer) => answer.results);
export const first = <T>(db: Database, sql: string, ...values: unknown[]): Promise<T | null> =>
  db
    .prepare(sql)
    .bind(...values)
    .first<T>();
export const statement = (db: Database, sql: string, ...values: unknown[]): Statement =>
  db.prepare(sql).bind(...values);

const ALPHABET = "23456789abcdefghjkmnpqrstuvwxyz";
/** A new row ID: 16 characters nobody could guess. */
export function randomId(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  return [...bytes].map((byte) => ALPHABET[byte % ALPHABET.length]).join("");
}
/** A thread's reference code, as it is written at the end of every email: "SCH-7K3Q". */
export function referenceFrom(id: string): string {
  let hash = 2166136261;
  for (const letter of id) hash = Math.imul(hash ^ letter.charCodeAt(0), 16777619) >>> 0;
  const letters = "23456789ABCDEFGHJKMNPQRSTUVWXYZ";
  let code = "";
  for (let at = 0; at < 4; at++) {
    code += letters[hash % letters.length];
    hash = Math.floor(hash / letters.length);
  }
  return `SCH-${code}`;
}

/** Opens the store for one request: the tables are there and the settings are read. */
export async function open(db: Database, me: Me, now = Date.now(), newId: () => string = randomId): Promise<Ctx> {
  await ready(db);
  const rows = await all<{ name: string; value: string }>(db, "SELECT name, value FROM settings");
  const saved: Record<string, unknown> = {};
  for (const row of rows) {
    try {
      saved[row.name] = JSON.parse(row.value);
    } catch {
      // Not something this code wrote. The default stands.
    }
  }
  return { db, me, now, settings: withSaved(saved), newId };
}

/** A time as it is stored and compared everywhere: UTC to the second, "2026-12-08T20:30:00Z". */
export const at = (time: number): string => `${new Date(time).toISOString().slice(0, 19)}Z`;

/**
 * One line of the permanent log, as a statement to run with the change it records. With a
 * thread, it also marks the thread as just acted on, so the helper does not hand it out again
 * within RECHECK_AFTER_MINUTES.
 */
export function logged(
  ctx: Ctx,
  action: string,
  threadId: string | null,
  detail: Record<string, unknown> = {},
): Statement[] {
  const when = at(ctx.now);
  const statements = [
    statement(
      ctx.db,
      "INSERT INTO log (id, at, actor_id, actor_name, action, thread_id, detail) VALUES (?, ?, ?, ?, ?, ?, ?)",
      ctx.newId(),
      when,
      ctx.me.id,
      ctx.me.name,
      action,
      threadId,
      JSON.stringify(detail),
    ),
  ];
  if (threadId)
    statements.push(statement(ctx.db, "UPDATE threads SET last_action_at = ? WHERE id = ?", when, threadId));
  return statements;
}

/** Text someone sent, trimmed and held to a length, or a refusal that names the field. */
export function text(value: unknown, field: string, most: number, least = 1): string {
  if (typeof value !== "string") throw new Refused(400, `"${field}" is text.`);
  const read = value.trim();
  if (read.length < least) throw new Refused(400, `Fill in "${field}".`);
  if (read.length > most) throw new Refused(400, `"${field}" can be up to ${most} characters.`);
  return read;
}

export const parse = <T>(json: string | null | undefined, otherwise: T): T => {
  if (!json) return otherwise;
  try {
    return JSON.parse(json) as T;
  } catch {
    return otherwise;
  }
};
