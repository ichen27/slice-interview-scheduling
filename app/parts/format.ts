// Dates and counts as a person reads them.

const DAY = 86_400_000;

/** A moment as "Dec 8, 2:30 PM" in the reader's own time zone. */
export function when(iso: string | null | undefined): string {
  if (!iso) return "";
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "";
  return date.toLocaleString("en-US", { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
}

/** A day as "Dec 8". */
export function day(iso: string | null | undefined): string {
  if (!iso) return "";
  const date = new Date(iso);
  return Number.isNaN(date.getTime()) ? "" : date.toLocaleDateString("en-US", { month: "short", day: "numeric" });
}

/** How long ago: "just now", "3 hours ago", "2 days ago". */
export function ago(iso: string | null | undefined, now = Date.now()): string {
  if (!iso) return "";
  const passed = now - new Date(iso).getTime();
  if (passed < 90_000) return "just now";
  if (passed < 3_600_000) return `${Math.round(passed / 60_000)} minutes ago`;
  if (passed < DAY) return count(Math.round(passed / 3_600_000), "hour") + " ago";
  return count(Math.round(passed / DAY), "day") + " ago";
}

/** "1 day", "3 days". */
export const count = (number: number, word: string): string => `${number} ${word}${number === 1 ? "" : "s"}`;

/** A share as a whole percentage: 0.85 is "85%". */
export const percent = (share: number | null | undefined): string => (share === null || share === undefined ? "" : `${Math.round(share * 100)}%`);

/** The words for where a time zone came from (C1-03). */
export const ZONE_SOURCES: Record<string, string> = {
  stated: "stated by the candidate",
  inferred: "inferred from their signature",
  coordinator: "set by a coordinator",
};

/** The words for each class of reply. */
export const CLASSES: Record<string, string> = {
  accepts_offer: "Accepts an offered slot",
  offers_times: "Offers times",
  declines: "Declines or withdraws",
  reschedule: "Asks to reschedule",
  question: "Asks a question",
  auto_reply: "Automatic reply",
  no_scheduling_info: "No scheduling information",
  other: "Something else",
};

/** The words for each kind of email, and for what the log records. */
export const KINDS: Record<string, string> = {
  outreach: "Outreach",
  follow_up: "Follow-up",
  offer: "Slot offer",
  confirmation: "Confirmation",
  calendar_event: "Calendar event",
};

/** The time zones offered in a menu. Any IANA name can also be typed. */
export const ZONES = [
  "America/New_York",
  "America/Chicago",
  "America/Denver",
  "America/Phoenix",
  "America/Los_Angeles",
  "America/Anchorage",
  "Pacific/Honolulu",
  "America/Toronto",
  "America/Vancouver",
  "America/Mexico_City",
  "America/Sao_Paulo",
  "Europe/London",
  "Europe/Dublin",
  "Europe/Paris",
  "Europe/Berlin",
  "Europe/Madrid",
  "Europe/Warsaw",
  "Europe/Istanbul",
  "Africa/Lagos",
  "Africa/Johannesburg",
  "Asia/Dubai",
  "Asia/Kolkata",
  "Asia/Singapore",
  "Asia/Shanghai",
  "Asia/Tokyo",
  "Asia/Seoul",
  "Australia/Sydney",
  "Pacific/Auckland",
  "UTC",
];

/** A date as a form's date field holds it, some days from today: "2026-12-31". */
export function dateField(daysFromToday = 0): string {
  const date = new Date(Date.now() + daysFromToday * DAY);
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
}

/** A stored word such as "awaiting_confirmation" as a person reads it. */
export const plain = (word: string | null | undefined): string => (word ?? "").replace(/_/g, " ");

/** Where a draft or an outgoing email stands. */
export const OUTBOX: Record<string, string> = {
  waiting: "Waiting for approval",
  approved: "Approved, not sent yet",
  sent: "Sent",
  rejected: "Rejected",
  withdrawn: "Withdrawn",
  expired: "Expired before it was approved",
  failed: "Could not be sent",
};

/** What each line of the log records. */
export const ACTIONS: Record<string, string> = {
  approved: "Approved an email",
  rejected: "Rejected an email",
  sent: "Email sent",
  send_failed: "Sending failed",
  plan_created: "Interview set up",
  reply_filed: "Reply filed",
  followup_drafted: "Follow-up drafted",
  offer_drafted: "Slot offer drafted",
  offer_changed: "Offered slots changed",
  booking_proposed: "Candidate picked a slot",
  booking_approved: "Booking confirmed",
  booking_rejected: "Booking rejected",
  booking_slot_gone: "Picked slot no longer free",
  booking_cancelled: "Booking cancelled",
  booking_rescheduled: "Booking moved",
  busy_filed: "Busy times filed",
  windows_corrected: "Windows corrected",
  review_handled: "Flagged reply marked handled",
  thread_closed: "Thread closed",
  thread_paused: "Thread paused",
  thread_resumed: "Thread resumed",
  thread_stalled: "Thread stalled",
  candidate_added: "Candidate added",
  candidate_changed: "Candidate changed",
  candidate_deleted: "Candidate deleted",
  possible_duplicate: "Possible duplicate held",
  duplicate_decided: "Possible duplicate decided",
  interviewer_added: "Interviewer added",
  interviewer_changed: "Interviewer changed",
  template_changed: "Template changed",
  template_reset: "Template put back",
  settings_changed: "Settings changed",
  samples_loaded: "Sample data loaded",
  samples_removed: "Sample data removed",
};
