// The confidence rules (PRD C3, "Confidence rules"). The assistant reports a confidence for each
// window; fixed rules then lower it, and the reply's own confidence is the lowest of its
// windows. No database, no network: the same windows always get the same numbers.
import { type Settings, MINUTE } from "./settings.ts";
import type { Window } from "./normalize.ts";

export type ZoneSource = "stated" | "inferred" | "coordinator";

export interface Scored {
  windows: Window[];
  /** The lowest confidence of any window, or 0 when there are none. */
  confidence: number;
  /** What was flagged, in plain words. Any one of these sends the reply to a person. */
  reasons: string[];
  /** Why confidence was lowered. Said to a person when the reply falls below the line. */
  notes: string[];
}

// Kept in hundredths, so 0.9 less 0.2 is exactly 0.7.
const hundredths = (value: number) => Math.round(value * 100);

/**
 * Lowers each window's confidence by the rules: zone inferred rather than stated, by 0.15; no am
 * or pm, by 0.20; a relative phrase with two plausible readings, by 0.20; a window shorter than
 * the interview, to 0. A window that works for the candidate is never raised.
 */
export function applyConfidence(
  windows: readonly Window[],
  context: { zoneSource: ZoneSource; minutes: number; settings: Settings },
): Scored {
  const { settings } = context;
  const reasons: string[] = [];
  const notes: string[] = [];
  const add = (to: string[]) => (reason: string) => {
    if (!to.includes(reason)) to.push(reason);
  };
  const note = add(notes);
  const flag = add(reasons);
  const scored = windows.map((window) => {
    let value = hundredths(window.confidence);
    const flags = [...window.flags];
    if (context.zoneSource === "inferred") {
      value -= hundredths(settings.PENALTY_ZONE_INFERRED);
      note("The time zone was inferred, not stated.");
    }
    if (flags.includes("no_meridiem")) {
      value -= hundredths(settings.PENALTY_NO_MERIDIEM);
      note("A time was written with no am or pm.");
    }
    if (flags.includes("two_readings")) {
      value -= hundredths(settings.PENALTY_TWO_READINGS);
      note("A phrase has two plausible readings.");
    }
    if (flags.includes("unclear_time")) {
      value = 0;
      flag("A time could not be read as a time the app proposes.");
    }
    const length = (Date.parse(window.end) - Date.parse(window.start)) / MINUTE;
    if (flags.includes("empty") || length < 0) {
      value = 0;
      flag("A window ends before it starts.");
    } else if (window.kind === "can" && !window.openEnd && length < context.minutes) {
      value = 0;
      flags.push("shorter_than_interview");
      flag("A window is shorter than the interview.");
    }
    return { ...window, flags, confidence: Math.max(0, value) / 100 };
  });
  const confidence = scored.length ? Math.min(...scored.map((window) => window.confidence)) : 0;
  return { windows: scored, confidence, reasons, notes };
}

/**
 * Whether a reply's windows and an earlier reply's cannot both be true: the candidate now says
 * a time works that they earlier ruled out entirely, or rules out a time they said was the one
 * that works. The latest statement is the one used; a contradiction also goes to a person.
 */
export function contradicts(latest: readonly Window[], earlier: readonly Window[]): boolean {
  const covers = (outer: Window, inner: Window) => outer.start <= inner.start && outer.end >= inner.end;
  for (const now of latest)
    for (const then of earlier) {
      if (now.kind === "can" && then.kind === "cannot" && covers(then, now)) return true;
      if (now.kind === "cannot" && then.kind === "can" && then.strength === "hard" && covers(now, then))
        return true;
    }
  return false;
}

export type Route = "draft" | "review" | "low_confidence";

/** Where a reply's confidence sends it (PRD C3-10). Anything flagged also sends it to review. */
export function routeFor(confidence: number, reasons: readonly string[], settings: Settings): Route {
  if (confidence < settings.CONFIDENCE_REVIEW) return "low_confidence";
  if (confidence < settings.CONFIDENCE_OK || reasons.length > 0) return "review";
  return "draft";
}
