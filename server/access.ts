// Who may do what (PRD C1-11 and C5 "Permissions"). Slice OS says who is asking and which of
// the app's powers they hold; the app's owners and editors hold them all. Every tool and every
// route calls `need` before it reads or changes anything.
import { type Ctx, type Me, Refused } from "./db.ts";

/** The app's powers, as app.json declares them. An owner gives them to people in Settings. */
export const POWERS = {
  read: "See the pipeline, threads and candidate history (scheduling.read)",
  review: "Approve outgoing emails, bookings and flagged replies (scheduling.review)",
  run: "Run the scheduling helper from an AI: file replies, busy times and sends (scheduling.run)",
  admin: "Manage templates, settings, possible duplicates and deletions (admin)",
} as const;
export type Power = keyof typeof POWERS;

const WORDS: Record<Power, string> = {
  read: "see scheduling",
  review: "review and approve scheduling",
  run: "run the scheduling helper",
  admin: "manage this app",
};

export const holds = (me: Me, power: Power): boolean => me.manager || me.powers.includes(power);

/** Refuses unless the person holds one of these powers. Reviewers and admins may also read. */
export function need(ctx: Ctx | { me: Me }, ...powers: Power[]): void {
  const { me } = ctx;
  if (!me.id) throw new Refused(401, "Nobody is signed in.");
  if (powers.some((power) => holds(me, power))) return;
  throw new Refused(
    403,
    `You have not been given permission to ${WORDS[powers[0]]}. An owner of this app can give it to you in its Settings on Slice OS.`,
  );
}
/** What reading the pipeline needs: any of the powers that work with it. */
export const needRead = (ctx: Ctx | { me: Me }): void => need(ctx, "read", "review", "admin");
