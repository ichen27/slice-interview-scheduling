// What the store tests share: a local SQLite database that behaves like the one Slice OS gives
// an app (Cloudflare D1), invented people, and a fixed clock. Nothing here touches a network.
import { LocalDatabase } from "../scripts/local-db.ts";
import { loadSamples } from "../server/admin.ts";
import { type Ctx, type Database, type Me, at, open } from "../server/db.ts";
import { DAY, HOUR, MINUTE } from "../server/settings.ts";

export { DAY, HOUR, LocalDatabase, MINUTE, at };

/** Monday, December 7, 2026, 9:00 in Chicago: the message date the PRD's examples use. */
export const NOW = Date.parse("2026-12-07T15:00:00Z");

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
