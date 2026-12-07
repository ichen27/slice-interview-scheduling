// What the store tests share: a local SQLite database that behaves like the one Slice OS gives
// an app (Cloudflare D1), invented people, and a fixed clock. Nothing here touches a network.
import { DatabaseSync } from "node:sqlite";
import { loadSamples } from "../server/admin.ts";
import { type Ctx, type Database, type Me, type Statement, at, open } from "../server/db.ts";
import { DAY, HOUR, MINUTE } from "../server/settings.ts";

export { DAY, HOUR, MINUTE, at };

/** Monday, December 7, 2026, 9:00 in Chicago: the message date the PRD's examples use. */
export const NOW = Date.parse("2026-12-07T15:00:00Z");

type Value = string | number | null;

class LocalStatement implements Statement {
  private readonly db: LocalDatabase;
  readonly sql: string;
  readonly values: Value[];
  constructor(db: LocalDatabase, sql: string, values: Value[] = []) {
    this.db = db;
    this.sql = sql;
    this.values = values;
  }
  bind(...values: unknown[]): Statement {
    // Like D1, a value that is not text, a number or null is a mistake in the code.
    for (const value of values)
      if (value !== null && typeof value !== "string" && typeof value !== "number")
        throw new Error(`A statement was given ${typeof value} as a value: ${this.sql.slice(0, 80)}`);
    return new LocalStatement(this.db, this.sql, values as Value[]);
  }
  rows<T>(): T[] {
    return this.db.raw.prepare(this.sql).all(...this.values).map((row) => ({ ...row }) as T);
  }
  async first<T>(): Promise<T | null> {
    this.db.calls++;
    return this.rows<T>()[0] ?? null;
  }
  async all<T>(): Promise<{ results: T[] }> {
    this.db.calls++;
    return { results: this.rows<T>() };
  }
  async run(): Promise<unknown> {
    this.db.calls++;
    return this.db.raw.prepare(this.sql).run(...this.values);
  }
}

/** A database in memory. `calls` counts requests to it, as Slice OS's limit of 50 counts them. */
export class LocalDatabase implements Database {
  readonly raw = new DatabaseSync(":memory:");
  calls = 0;
  prepare(sql: string): Statement {
    return new LocalStatement(this, sql);
  }
  /** All of the statements or none, as D1 runs a batch. */
  async batch(statements: Statement[]): Promise<unknown> {
    this.calls++;
    this.raw.exec("BEGIN");
    try {
      for (const each of statements as LocalStatement[]) this.raw.prepare(each.sql).run(...each.values);
      this.raw.exec("COMMIT");
    } catch (error) {
      this.raw.exec("ROLLBACK");
      throw error;
    }
    return [];
  }
  /** Every row of a table, for a test to look at. */
  table<T = Record<string, Value>>(name: string, where = "1 = 1", ...values: Value[]): T[] {
    return this.raw.prepare(`SELECT * FROM ${name} WHERE ${where}`).all(...values).map((row) => ({ ...row }) as T);
  }
  /** How many rows each table holds: two of these are equal when nothing was written between. */
  written(): Record<string, number> {
    const names = this.raw.prepare("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name").all() as { name: string }[];
    const counts: Record<string, number> = {};
    for (const { name } of names) counts[name] = (this.raw.prepare(`SELECT COUNT(*) AS rows FROM ${name}`).get() as { rows: number }).rows;
    // A change to a thread that adds no row still shows here.
    counts.threadStates = this.table<{ state: string; paused_until: string | null }>("threads")
      .map((thread) => `${thread.state}/${thread.paused_until}`)
      .join(",").length;
    return counts;
  }
}

/** Invented members. Nobody here is a real person. */
export const PEOPLE = {
  /** An owner of the app: holds every power. */
  owner: { id: "m_owner", name: "Riley Owner", manager: true, powers: [] },
  coordinator: { id: "m_coordinator", name: "Casey Coordinator", manager: false, powers: ["read", "review"] },
  /** The member whose AI runs the helper. */
  helper: { id: "m_helper", name: "Harper Helper", manager: false, powers: ["run"] },
  reader: { id: "m_reader", name: "Robin Reader", manager: false, powers: ["read"] },
  admin: { id: "m_admin", name: "Avery Admin", manager: false, powers: ["admin"] },
  /** A member of Slice with none of the app's powers. */
  nobody: { id: "m_nobody", name: "Noel Nobody", manager: false, powers: [] },
  /** What a request with no signed-in member looks like; a suspended member has no session. */
  signedOut: { id: "", name: "", manager: false, powers: [] },
} satisfies Record<string, Me>;

let made = 0;
/** IDs in order, so two runs of a test make the same rows. */
export const nextId = (): string => `x${(++made).toString(36)}`;

/** The store as one member sees it at one moment. */
export const as = (db: Database, me: Me, now = NOW): Promise<Ctx> => open(db, me, now, nextId);

export const ALEX = "samplethreadalex";
export const JORDAN = "samplethreadjordan";
export const SAM = "samplethreadsam";

/**
 * A database holding the sample data: Alex Example has waited 20 hours for a reply, Jordan Kim
 * three days, and Sam Rivera's outreach waits for approval. Morgan Lee (New York) and Devon
 * Park (Chicago) are the panel, each busy 13:00 to 14:00 their own time on the next three days.
 */
export async function sampled(now = NOW): Promise<LocalDatabase> {
  const db = new LocalDatabase();
  await loadSamples(await as(db, PEOPLE.owner, now));
  return db;
}

/** A reply as the assistant files it. "Tuesday afternoon works. I'm in Chicago." unless changed. */
export const reply = (changes: Record<string, unknown> = {}): Record<string, unknown> => ({
  threadId: ALEX,
  messageId: "msg-1@mail.example.com",
  fromAddress: "alex@example.com",
  receivedAt: at(NOW - HOUR),
  class: "offers_times",
  timeZone: { iana: "America/Chicago", source: "stated" },
  windows: [said()],
  ...changes,
});
/** One time statement. Tuesday afternoon, firmly, unless changed. */
export const said = (changes: Record<string, unknown> = {}): Record<string, unknown> => ({
  kind: "can",
  strength: "hard",
  days: "weekdays",
  weekdays: ["tue"],
  part: "afternoon",
  phrase: "Tuesday afternoon works",
  confidence: 0.95,
  ...changes,
});

/** The status and message of a refusal, or null when the call went through. */
export async function refusal(run: () => Promise<unknown>): Promise<{ status: number; message: string } | null> {
  try {
    await run();
    return null;
  } catch (error) {
    const refused = error as { status?: number; message: string };
    if (typeof refused.status !== "number") throw error;
    return { status: refused.status, message: refused.message };
  }
}
