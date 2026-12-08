// The review page (PRD C5 and C2-04 to C2-06): the one place anything is approved, rejected or
// corrected. Every outgoing email and every booking waits here for a person; so does every
// reply the app was not sure about. The list is on the left and the chosen item beside it; on a
// phone the list comes first and the item replaces it.
import { useEffect, useRef, useState } from "react";
import { Badge, Button, Dialog, Empty, Field, Link, Notice, Page, Select, TextArea } from "@slice/kit";
import { Refusal, call, useLoad } from "../parts/api.ts";
import { type ShownWindow, Waiting, Windows, ZoneField, threadAt } from "../parts/bits.tsx";
import { CLASSES, KINDS, ZONE_SOURCES, ago, dateField, percent } from "../parts/format.ts";

interface Common {
  id: string;
  version: number;
  createdAt: string;
  threadId: string;
  threadRef: string;
  candidateName: string;
  role: string;
  stage: string;
  zone: string | null;
  zoneSource: string | null;
  windows: (ShownWindow & { startUtc: string; endUtc: string })[];
  summary: string;
}
interface Slot {
  index: number;
  startUtc: string;
  label: string;
  reason: string;
}
interface DraftItem extends Common {
  type: "draft";
  kind: string;
  email: { recipient: string; subject: string; body: string };
  slots: Slot[];
}
interface BookingItem extends Common {
  type: "booking";
  slot: { startUtc: string; endUtc: string; label: string };
  panel: string[];
  invites: string[];
}
interface ReplyItem extends Common {
  type: "reply";
  reasons: string[];
  class: string | null;
  confidence: number | null;
  canCorrect: boolean;
}
type Item = DraftItem | BookingItem | ReplyItem;

/** What an action answers: what to tell the person, and which item to show next. */
interface Outcome {
  text: string;
  select?: string | null;
}
type Run = (work: () => Promise<Outcome>) => Promise<void>;

const TYPES: Record<Item["type"], string> = { draft: "Email", booking: "Booking", reply: "Reply" };
/** The most outreach emails approved in one go; the server refuses more. */
const MOST_TOGETHER = 50;

export default function Review() {
  const queue = useLoad<{ items: Item[] }>("/api/queue");
  const [selected, setSelected] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [said, setSaid] = useState<{ kind: "note" | "error"; text: string } | null>(null);
  const [together, setTogether] = useState(false);
  const detail = useRef<HTMLDivElement>(null);
  const items = queue.data?.items ?? [];
  // First outreach emails come from one template, so several can be approved after reading one.
  const outreach = items.filter((item): item is DraftItem => item.type === "draft" && item.kind === "outreach").slice(0, MOST_TOGETHER);
  const chosen = items.find((item) => item.id === selected) ?? null;
  // On a wide window the first item is shown until another is chosen.
  const shown = chosen ?? items[0] ?? null;

  useEffect(() => {
    if (chosen) detail.current?.focus();
  }, [chosen?.id]);

  const run: Run = async (work) => {
    setBusy(true);
    setSaid(null);
    try {
      const outcome = await work();
      setSaid({ kind: "note", text: outcome.text });
      setSelected(outcome.select ?? null);
      await queue.reload();
    } catch (problem) {
      setSaid({ kind: "error", text: problem instanceof Error ? problem.message : "Something went wrong. Try again." });
      // Somebody else got there first, or the item changed: show what is true now.
      if (problem instanceof Refusal && problem.status === 409) await queue.reload();
    } finally {
      setBusy(false);
    }
  };

  return (
    <Page
      title="Review"
      fill
      actions={
        outreach.length > 1 ? (
          <Button kind="secondary" disabled={busy} onClick={() => setTogether(true)}>
            Approve {outreach.length} outreach emails
          </Button>
        ) : undefined
      }
    >
      {together && (
        <Dialog open title={`Approve ${outreach.length} outreach emails?`} onClose={() => setTogether(false)}>
          <p>Each person below gets their first outreach email as it stands now. Your assistant sends them the next time it runs.</p>
          <ul className="together">
            {outreach.map((item) => (
              <li key={item.id}>
                <strong>{item.candidateName}</strong>
                <span className="quiet">
                  {item.email.recipient} · {item.role} · {item.stage}
                </span>
              </li>
            ))}
          </ul>
          <p className="quiet">To read or change one first, cancel and open it from the list. Offers, follow-ups and bookings are always approved one at a time.</p>
          <div className="actions">
            <Button
              disabled={busy}
              onClick={() => {
                setTogether(false);
                void run(async () => {
                  const done = await call<{ message: string }>("POST", "/api/queue/approve-outreach", {
                    items: outreach.map((item) => ({ id: item.id, version: item.version })),
                  });
                  return { text: done.message };
                });
              }}
            >
              Approve {outreach.length}
            </Button>
            <Button kind="secondary" onClick={() => setTogether(false)}>
              Cancel
            </Button>
          </div>
        </Dialog>
      )}
      <Waiting of={queue} what="the review list" />
      {said && <Notice kind={said.kind}>{said.text}</Notice>}
      {queue.data && items.length === 0 && (
        <Empty title="Nothing is waiting for you">
          <p>Drafted emails, bookings to confirm and replies the app was unsure about appear here. Nothing is sent or booked until it is approved on this page.</p>
        </Empty>
      )}
      {shown && (
        <div className={chosen ? "review review-chosen" : "review"}>
          <nav className="review-list" aria-label="Waiting for review">
            <p className="quiet">{items.length === 1 ? "1 item, oldest first" : `${items.length} items, oldest first`}</p>
            <ul>
              {items.map((item) => (
                <li key={item.id}>
                  <button type="button" aria-current={item.id === shown.id ? "true" : undefined} onClick={() => setSelected(item.id)}>
                    <span className="review-line">
                      <Badge kind={item.type === "reply" ? "pending" : "neutral"}>{item.type === "draft" ? (KINDS[item.kind] ?? TYPES.draft) : TYPES[item.type]}</Badge>
                      <small>{ago(item.createdAt)}</small>
                    </span>
                    <strong>{item.candidateName}</strong>
                    <small>
                      {item.role} · {item.stage}
                    </small>
                  </button>
                </li>
              ))}
            </ul>
          </nav>
          <div className="review-detail" ref={detail} tabIndex={-1} aria-label={shown.summary}>
            <p className="review-back">
              <Button kind="secondary" onClick={() => setSelected(null)}>
                Back to the list
              </Button>
            </p>
            <header className="detail-head">
              <h2>{shown.summary}</h2>
              <p className="quiet">
                {shown.role} · {shown.stage} · <Link to={threadAt(shown.threadId)}>Open thread {shown.threadRef}</Link>
              </p>
            </header>
            {shown.type === "draft" && <Draft key={`${shown.id}:${shown.version}`} item={shown} busy={busy} run={run} />}
            {shown.type === "booking" && <Booking key={`${shown.id}:${shown.version}`} item={shown} busy={busy} run={run} />}
            {shown.type === "reply" && <Reply key={`${shown.id}:${shown.version}`} item={shown} busy={busy} run={run} />}
          </div>
        </div>
      )}
    </Page>
  );
}

function Understood({ item }: { item: Common }) {
  if (item.windows.length === 0) return null;
  return (
    <section className="block">
      <h3>What the candidate said</h3>
      <p className="quiet">
        Times are in the candidate's time zone{item.zone ? `, ${item.zone} (${ZONE_SOURCES[item.zoneSource ?? ""] ?? "source not recorded"})` : ", which is not known yet"}.
      </p>
      <Windows windows={item.windows} />
    </section>
  );
}

function Draft({ item, busy, run }: { item: DraftItem; busy: boolean; run: Run }) {
  const [subject, setSubject] = useState(item.email.subject);
  const [body, setBody] = useState(item.email.body);
  const [picking, setPicking] = useState(false);
  const at = `/api/queue/${item.id}`;
  const followUp = item.kind === "follow_up";
  return (
    <>
      <section className="block">
        <p className="quiet">To {item.email.recipient}. You can change the words before approving; the reference code {item.threadRef} stays in the email.</p>
        <Field label="Subject" value={subject} onChange={setSubject} maxLength={200} />
        <TextArea label="Email" value={body} onChange={setBody} rows={14} maxLength={8000} />
      </section>
      {item.kind === "offer" && (
        <section className="block">
          <h3>Slots offered</h3>
          <ol className="slots">
            {item.slots.map((slot) => (
              <li key={slot.startUtc}>
                <strong>{slot.label}</strong>
                <small>{slot.reason}</small>
              </li>
            ))}
          </ol>
          {picking ? (
            <SlotPicker item={item} busy={busy} run={run} onCancel={() => setPicking(false)} />
          ) : (
            <Button kind="secondary" onClick={() => setPicking(true)}>
              Change the slots
            </Button>
          )}
        </section>
      )}
      <Understood item={item} />
      <div className="actions actions-end">
        <Button
          disabled={busy}
          onClick={() =>
            run(async () => {
              await call("POST", `${at}/review`, { decision: "approved", version: item.version, subject, body });
              return { text: `Approved. The email to ${item.candidateName} is sent the next time the scheduling helper runs.` };
            })
          }
        >
          Approve to send
        </Button>
        <Button
          kind="secondary"
          disabled={busy}
          onClick={() =>
            run(async () => {
              await call("POST", `${at}/review`, { decision: "rejected", version: item.version });
              return { text: followUp ? "Not sent. The wait for a reply starts again from now." : "Rejected. Nothing will be sent." };
            })
          }
        >
          {followUp ? "Not now" : "Reject"}
        </Button>
      </div>
    </>
  );
}

interface Found {
  slots: { id: string; label: string; reason: string; preferred: boolean }[];
  reasons: string[];
  availability: { interviewer: string; filedAt: string | null; old: boolean }[];
}

/** Choosing other slots for an offer: only slots the matching finds right now can be chosen. */
function SlotPicker({ item, busy, run, onCancel }: { item: DraftItem; busy: boolean; run: Run; onCancel: () => void }) {
  const found = useLoad<Found>(`/api/threads/${item.threadId}/slots`);
  const [picked, setPicked] = useState<string[]>(item.slots.map((slot) => slot.startUtc));
  const old = found.data?.availability.filter((each) => each.old) ?? [];
  return (
    <div className="picker">
      <Waiting of={found} what="the slots that fit" />
      {found.data && (
        <>
          {old.length > 0 && (
            <Notice>
              Busy times for {old.map((each) => each.interviewer).join(", ")} are out of date. Run the scheduling helper to refresh them before relying on these slots.
            </Notice>
          )}
          {found.data.slots.length === 0 ? (
            <p className="quiet">No slot fits just now. {found.data.reasons.join(" ")}</p>
          ) : (
            <fieldset className="checks">
              <legend>Slots that fit the candidate and the whole panel</legend>
              {found.data.slots.map((slot) => (
                <label key={slot.id}>
                  <input
                    type="checkbox"
                    checked={picked.includes(slot.id)}
                    onChange={(event) => setPicked(event.target.checked ? [...picked, slot.id] : picked.filter((id) => id !== slot.id))}
                  />
                  <span>
                    {slot.label}
                    {slot.preferred ? " · preferred" : ""}
                    <small>{slot.reason}</small>
                  </span>
                </label>
              ))}
            </fieldset>
          )}
          <p className="quiet">Saving writes the email again from the template, so changes made to its words above are replaced.</p>
          <div className="actions">
            <Button
              disabled={busy || picked.length === 0}
              onClick={() =>
                run(async () => {
                  const answer = await call<{ draftId: string }>("POST", `/api/queue/${item.id}/slots`, { version: item.version, slots: picked });
                  return { text: "The offer now holds the slots you chose. Read it again, then approve.", select: `d_${answer.draftId}` };
                })
              }
            >
              Use these slots
            </Button>
            <Button kind="secondary" onClick={onCancel}>
              Keep the slots as they are
            </Button>
          </div>
        </>
      )}
    </div>
  );
}

function Booking({ item, busy, run }: { item: BookingItem; busy: boolean; run: Run }) {
  const at = `/api/queue/${item.id}/review`;
  return (
    <>
      <section className="block">
        <p>The candidate picked this slot from the offer. Invited: {item.invites.join(", ")}.</p>
        <p className="quiet">
          Confirming checks once more that the whole panel is free, then hands the calendar event and the confirmation email to the scheduling helper. If the slot has gone, nothing is
          booked and a new offer is drafted instead.
        </p>
      </section>
      <Understood item={item} />
      <div className="actions actions-end">
        <Button
          disabled={busy}
          onClick={() =>
            run(async () => {
              const answer = await call<{ result: string; message?: string }>("POST", at, { decision: "approved", version: item.version });
              return {
                text: answer.result === "approved" ? `Booked. The calendar event and the confirmation to ${item.candidateName} go out the next time the scheduling helper runs.` : (answer.message ?? "Nothing was booked."),
              };
            })
          }
        >
          Confirm the booking
        </Button>
        <Button
          kind="secondary"
          disabled={busy}
          onClick={() =>
            run(async () => {
              await call("POST", at, { decision: "rejected", version: item.version });
              return { text: "Rejected. Nothing was booked; the thread now waits here for what to do next." };
            })
          }
        >
          Reject
        </Button>
      </div>
    </>
  );
}

interface Edited {
  kind: string;
  strength: string;
  date: string;
  from: string;
  to: string;
}

/** A moment as a form holds it, in a time zone: the date and the time of day. */
function inZone(iso: string, zone: string): { date: string; time: string } {
  try {
    const parts = new Intl.DateTimeFormat("en-CA", { timeZone: zone, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).formatToParts(new Date(iso));
    const part = (type: string) => parts.find((each) => each.type === type)?.value ?? "";
    return { date: `${part("year")}-${part("month")}-${part("day")}`, time: `${part("hour")}:${part("minute")}` };
  } catch {
    return { date: "", time: "" };
  }
}
const blank = (): Edited => ({ kind: "can", strength: "hard", date: dateField(1), from: "09:00", to: "17:00" });

function Reply({ item, busy, run }: { item: ReplyItem; busy: boolean; run: Run }) {
  const [correcting, setCorrecting] = useState(false);
  const [zone, setZone] = useState(item.zone ?? "");
  const [rows, setRows] = useState<Edited[]>(() =>
    item.zone && item.windows.length > 0
      ? item.windows.map((window) => {
          const start = inZone(window.startUtc, item.zone!);
          const end = inZone(window.endUtc, item.zone!);
          return { kind: window.kind, strength: window.strength, date: start.date, from: start.time, to: end.date === start.date ? end.time : "23:59" };
        })
      : [blank()],
  );
  const change = (at: number, next: Partial<Edited>) => setRows(rows.map((row, index) => (index === at ? { ...row, ...next } : row)));
  return (
    <>
      <section className="block">
        <h3>Why a person is needed</h3>
        <ul className="reasons">
          {item.reasons.map((reason) => (
            <li key={reason}>{reason}</li>
          ))}
        </ul>
        {item.class && (
          <p className="quiet">
            Read as: {CLASSES[item.class] ?? item.class}
            {item.confidence ? ` · ${percent(item.confidence)} sure` : ""}
          </p>
        )}
        <p className="quiet">
          The reply itself is in your inbox, in the conversation that carries the reference code {item.threadRef}.{" "}
          {item.windows.length > 0 ? "The app keeps only the phrases below." : "No times from it are on file: without a time zone, a time cannot be placed."}
        </p>
      </section>
      <Understood item={item} />
      {correcting && (
        <section className="block">
          <h3>Correct the windows</h3>
          <p className="quiet">Enter the times as the candidate means them, in their own time zone. These replace every window on the thread, and slots are matched again.</p>
          <ZoneField label="The candidate's time zone" value={zone} onChange={setZone} />
          <ul className="edits">
            {rows.map((row, at) => (
              <li key={at}>
                <Select
                  label="The candidate"
                  value={row.kind}
                  onChange={(kind) => change(at, { kind })}
                  options={[
                    { value: "can", label: "Can do" },
                    { value: "cannot", label: "Cannot do" },
                  ]}
                />
                <Select
                  label="How firm"
                  value={row.strength}
                  onChange={(strength) => change(at, { strength })}
                  options={[
                    { value: "hard", label: "Firm" },
                    { value: "soft", label: "A preference" },
                  ]}
                />
                <Field label="Date" type="date" value={row.date} onChange={(date) => change(at, { date })} required />
                <Field label="From" type="time" value={row.from} onChange={(from) => change(at, { from })} required />
                <Field label="To" type="time" value={row.to} onChange={(to) => change(at, { to })} required />
                <Button kind="secondary" disabled={rows.length === 1} onClick={() => setRows(rows.filter((_, index) => index !== at))} aria-label={`Remove window ${at + 1}`}>
                  Remove
                </Button>
              </li>
            ))}
          </ul>
          <div className="actions">
            <Button kind="secondary" disabled={rows.length >= 20} onClick={() => setRows([...rows, blank()])}>
              Add a window
            </Button>
          </div>
        </section>
      )}
      <div className="actions actions-end">
        {correcting ? (
          <>
            <Button
              disabled={busy}
              onClick={() =>
                run(async () => {
                  const answer = await call<{ result: string; draftId?: string; reasons?: string[] }>("POST", `/api/queue/${item.id}/correct`, {
                    version: item.version,
                    timeZone: zone,
                    windows: rows,
                  });
                  if (answer.result === "offer_drafted") return { text: "Corrected. A slot offer was drafted from the corrected windows; read it, then approve.", select: `d_${answer.draftId}` };
                  return { text: `Corrected, but no offer could be drafted. ${(answer.reasons ?? []).join(" ")}` };
                })
              }
            >
              Save the correction
            </Button>
            <Button kind="secondary" onClick={() => setCorrecting(false)}>
              Cancel
            </Button>
          </>
        ) : (
          <>
            {item.canCorrect && <Button onClick={() => setCorrecting(true)}>Correct the windows</Button>}
            <Button
              kind={item.canCorrect ? "secondary" : "primary"}
              disabled={busy}
              onClick={() =>
                run(async () => {
                  await call("POST", `/api/queue/${item.id}/handled`, { version: item.version });
                  return { text: "Marked handled. The thread carries on from where it stands." };
                })
              }
            >
              Mark handled
            </Button>
          </>
        )}
      </div>
      {!item.canCorrect && (
        <p className="quiet">
          To offer other times, close the thread or pause it, <Link to={threadAt(item.threadId)}>open the thread</Link>.
        </p>
      )}
    </>
  );
}
