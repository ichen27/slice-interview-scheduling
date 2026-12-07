// Small pieces several screens share: where a thread stands, a list of time windows beside the
// candidate's own words, a time zone field, and what to show while loading or when refused.
import { useId } from "react";
import { Badge, Notice } from "@slice/kit";
import type { Loaded } from "./api.ts";
import { ZONES, percent } from "./format.ts";

/** The states in which a person has something to do. */
const WAITING_ON_SOMEONE = ["needs_outreach", "needs_review", "reply_drafted", "offer_drafted", "awaiting_confirmation", "stalled"];

/** Where a thread stands, as a word. The word carries the meaning; the tint only groups. */
export function Status({ state, label }: { state: string; label: string }) {
  const kind = state === "booked" ? "active" : WAITING_ON_SOMEONE.includes(state) ? "pending" : "neutral";
  return <Badge kind={kind}>{label}</Badge>;
}

/** What a screen shows before it has anything, or when the server refused. Null once it has data. */
export function Waiting({ of, what }: { of: Loaded<unknown>; what: string }) {
  if (of.error)
    return (
      <Notice kind="error">
        {of.error.message}
        {of.error.status === 403 ? "" : " "}
      </Notice>
    );
  if (of.data === null) return <p className="quiet">Loading {what}…</p>;
  return null;
}

export interface ShownWindow {
  id?: string;
  kind: "can" | "cannot";
  strength: "hard" | "soft";
  label: string;
  evidence: string | null;
  confidence: number;
  flags: string[];
  current?: boolean;
  source?: string;
}

const FLAGS: Record<string, string> = {
  no_meridiem: "no am or pm",
  two_readings: "two possible readings",
  unclear_time: "unclear time",
  shorter_than_interview: "shorter than the interview",
  empty: "no time left in it",
};

/**
 * Time windows, each beside the words it came from. With `onSelect`, a window is a button:
 * choosing it marks the phrase it came from wherever that phrase is shown.
 */
export function Windows({
  windows,
  selected,
  onSelect,
}: {
  windows: readonly ShownWindow[];
  selected?: string | null;
  onSelect?: (id: string | null) => void;
}) {
  if (windows.length === 0) return <p className="quiet">No time windows.</p>;
  return (
    <ul className="windows">
      {windows.map((window, at) => {
        const id = window.id ?? String(at);
        const chosen = selected === id;
        const body = (
          <>
            <span className="window-line">
              <span className={`window-kind window-${window.kind}`}>{window.kind === "can" ? "Can" : "Cannot"}</span>
              <span className="window-when">{window.label}</span>
            </span>
            <span className="window-notes">
              {window.strength === "soft" ? "A preference" : "Firm"}
              {window.source === "coordinator" ? " · corrected by a coordinator" : ` · ${percent(window.confidence)} sure`}
              {window.flags.map((flag) => ` · ${FLAGS[flag] ?? flag}`).join("")}
            </span>
            <span className="window-said">
              {window.evidence ? <q>{window.evidence}</q> : window.source === "coordinator" ? "Entered by a coordinator" : "The candidate's words were not kept"}
            </span>
          </>
        );
        return (
          <li key={id} className={chosen ? "window window-chosen" : "window"}>
            {onSelect ? (
              <button type="button" aria-pressed={chosen} onClick={() => onSelect(chosen ? null : id)}>
                {body}
              </button>
            ) : (
              <div>{body}</div>
            )}
          </li>
        );
      })}
    </ul>
  );
}

/** A time zone, chosen from the usual ones or typed as any IANA name. */
export function ZoneField({ label, note, value, onChange }: { label: string; note?: string; value: string; onChange: (value: string) => void }) {
  const list = useId();
  return (
    <label className="kit-field">
      <span>{label}</span>
      <input value={value} onChange={(event) => onChange(event.target.value)} list={list} placeholder="America/Chicago" autoComplete="off" spellCheck={false} />
      <datalist id={list}>
        {ZONES.map((zone) => (
          <option key={zone} value={zone} />
        ))}
      </datalist>
      {note && <small>{note}</small>}
    </label>
  );
}

/** The address of a thread's screen. */
export const threadAt = (id: string): string => `/thread?id=${encodeURIComponent(id)}`;
