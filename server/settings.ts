// Every number the app decides by, in one place (PRD C3, C4 and C5 "Settings"). The analysis,
// the matching and the helper read them from here and nowhere else. A Slice member with the
// "admin" power can change the ones listed in ADJUSTABLE from the Admin screen; what they save
// is kept in the app's database and laid over these defaults.

export const DEFAULTS = {
  // C3. Email response analysis.
  /** At or above this, windows may drive a slot draft without review. */
  CONFIDENCE_OK: 0.85,
  /** Below this, the reply always goes to the review queue. */
  CONFIDENCE_REVIEW: 0.6,
  /** What "morning", "afternoon" and "evening" mean in the candidate's zone. */
  MORNING: ["09:00", "12:00"],
  AFTERNOON: ["12:00", "17:00"],
  EVENING: ["17:00", "20:00"],
  /** Earliest and latest start the app will propose, in the candidate's zone. */
  EARLIEST_START: "08:00",
  LATEST_START: "18:00",
  /** How far ahead windows and slots are considered. */
  SEARCH_HORIZON_DAYS: 14,
  /** Slots sooner than this are not offered. */
  MIN_NOTICE_HOURS: 24,
  /** Longest evidence phrase stored. */
  MAX_EVIDENCE_CHARS: 200,
  /** Longest new reply text the assistant reads; quoted earlier messages are cut off first. */
  MAX_ANALYZED_CHARS: 8000,
  /** Most windows one reply may carry. */
  MAX_WINDOWS: 10,
  /** What the app takes off a window's confidence (PRD "Confidence rules"). */
  PENALTY_ZONE_INFERRED: 0.15,
  PENALTY_NO_MERIDIEM: 0.2,
  PENALTY_TWO_READINGS: 0.2,

  // C4. Slot matching and booking.
  SLOT_OPTIONS_PER_OFFER: 3,
  /** How long offered slots are held for the panel. */
  SLOT_HOLD_HOURS: 24,
  /** Slots start on the hour or half hour. */
  SLOT_GRID_MINUTES: 30,
  /** Gap kept before and after another meeting for each panelist. */
  BUFFER_MINUTES: 15,
  /** Most interviews one panelist is given in a day. */
  DAILY_INTERVIEW_LIMIT: 3,
  MAX_PANEL: 5,
  /** Offers sent before the thread is marked stalled and sent to a person. */
  MAX_OFFER_ROUNDS: 3,

  // C5. Outreach and inbox runner.
  /** Hours with no reply before a follow-up draft is made. */
  FOLLOWUP_AFTER_HOURS: 48,
  /** Follow-ups per candidate and stage before the thread is stalled. */
  MAX_FOLLOWUPS: 2,
  RUN_LIMIT_DEFAULT: 25,
  RUN_LIMIT_MAX: 50,
  /** A thread with any logged action newer than this is not handed out again. */
  RECHECK_AFTER_MINUTES: 30,
  /** Oldest accepted received time. */
  REPLY_MAX_AGE_DAYS: 14,
  /** Unapproved drafts are marked expired after this. */
  DRAFT_EXPIRE_HOURS: 48,
  /** How far in the future a received or sent time may be before it is refused. */
  CLOCK_SLACK_MINUTES: 5,
  /** Tries at sending one approved item before it is marked failed for a coordinator. */
  SEND_MAX_TRIES: 3,
  /**
   * How old a panelist's filed busy times may be and still be matched against. The app cannot
   * read a calendar itself, so the coordinator's assistant files them (PRD C5, decision 7).
   */
  BUSY_MAX_AGE_MINUTES: 120,
};

export type Settings = typeof DEFAULTS;
export type SettingName = keyof Settings;

/** The settings an admin may change from the Admin screen, with the range each must stay in. */
export const ADJUSTABLE: Partial<Record<SettingName, { least: number; most: number; label: string }>> = {
  CONFIDENCE_OK: { least: 0.5, most: 1, label: "Confidence needed to draft slots without review" },
  CONFIDENCE_REVIEW: { least: 0, most: 1, label: "Confidence below which a reply is low confidence" },
  SEARCH_HORIZON_DAYS: { least: 3, most: 28, label: "Days ahead that windows and slots are considered" },
  MIN_NOTICE_HOURS: { least: 0, most: 168, label: "Hours of notice before the earliest slot offered" },
  SLOT_HOLD_HOURS: { least: 1, most: 168, label: "Hours an offered slot is held" },
  BUFFER_MINUTES: { least: 0, most: 60, label: "Minutes kept free around a panelist's other meetings" },
  DAILY_INTERVIEW_LIMIT: { least: 1, most: 10, label: "Most interviews a panelist is given in a day" },
  MAX_OFFER_ROUNDS: { least: 1, most: 10, label: "Offers sent before a thread is marked stalled" },
  FOLLOWUP_AFTER_HOURS: { least: 1, most: 336, label: "Hours with no reply before a follow-up is drafted" },
  MAX_FOLLOWUPS: { least: 0, most: 10, label: "Follow-ups before a thread is marked stalled" },
  DRAFT_EXPIRE_HOURS: { least: 1, most: 336, label: "Hours before an unapproved draft expires" },
  BUSY_MAX_AGE_MINUTES: { least: 5, most: 1440, label: "Minutes a panelist's filed busy times stay usable" },
};

/** Why a saved value cannot be used for a setting, or null when it can. */
export function settingProblem(name: string, value: unknown): string | null {
  const range = ADJUSTABLE[name as SettingName];
  if (!range) return `"${name.slice(0, 40)}" is not a setting that can be changed here.`;
  if (typeof value !== "number" || !Number.isFinite(value)) return `${range.label}: write a number.`;
  if (value < range.least || value > range.most)
    return `${range.label}: must be between ${range.least} and ${range.most}.`;
  if (!name.startsWith("CONFIDENCE") && !Number.isInteger(value)) return `${range.label}: write a whole number.`;
  return null;
}

/** The defaults with what an admin saved laid over them. A saved value that no longer fits is ignored. */
export function withSaved(saved: Readonly<Record<string, unknown>>): Settings {
  const settings: Record<string, unknown> = { ...DEFAULTS };
  for (const [name, value] of Object.entries(saved))
    if (settingProblem(name, value) === null) settings[name] = value;
  const result = settings as Settings;
  // The low-confidence line can never sit above the line for drafting without review.
  if (result.CONFIDENCE_REVIEW > result.CONFIDENCE_OK) result.CONFIDENCE_REVIEW = DEFAULTS.CONFIDENCE_REVIEW;
  return result;
}

/** "14:30" as minutes after midnight, or null when it is not a time. "24:00" is the end of a day. */
export function minutesOf(time: unknown): number | null {
  if (typeof time !== "string") return null;
  const read = /^(\d{2}):(\d{2})$/.exec(time);
  if (!read) return null;
  const minutes = Number(read[1]) * 60 + Number(read[2]);
  return Number(read[2]) < 60 && minutes <= 1440 ? minutes : null;
}

export const MINUTE = 60_000;
export const HOUR = 60 * MINUTE;
export const DAY = 24 * HOUR;
