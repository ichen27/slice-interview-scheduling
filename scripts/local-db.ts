// A local SQLite database that behaves like the one Slice OS gives an app (Cloudflare D1): the
// same prepare / bind / first / all / run / batch. The tests and the local preview both run the
// app's real server code against it. It is not part of the app.
import { DatabaseSync } from "node:sqlite";
import type { Database, Statement } from "../server/db.ts";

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
  readonly raw: DatabaseSync;
  calls = 0;
  /** In memory unless given a file to keep the data in. */
  constructor(file = ":memory:") {
    this.raw = new DatabaseSync(file);
  }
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
