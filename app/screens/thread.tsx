// One thread (PRD C2-03): what was sent and received on the left, and what the app understood
// on the right. Choosing a window marks the candidate's phrase it was read from. The app never
// keeps a received email's text, so a reply is shown as the phrases its windows came from.
import { type RefObject, useEffect, useRef, useState } from "react";
import { Badge, Button, Dialog, Empty, Field, Link, Notice, Page, Row, Rows } from "@slice/kit";
import { call, useAction, useCan, useLoad, useQuery } from "../parts/api.ts";
import { type ShownWindow, Status, Waiting, Windows, ZoneField } from "../parts/bits.tsx";
import { ACTIONS, CLASSES, KINDS, OUTBOX, ZONE_SOURCES, dateField, day, percent, plain, when } from "../parts/format.ts";

interface Window extends ShownWindow {
  id: string;
}
interface Analysis {
  id: string;
  messageId: string;
  class: string;
  zone: string | null;
  zoneSource: string | null;
  confidence: number;
  needsHuman: boolean;
  acceptsOfferIndex: number | null;
  reasons: string[];
  result: string;
  corrected: boolean;
  at: string;
  windows: Window[];
}
interface Sent {
  id: string;
  kind: string;
  status: string;
  createdAt: string;
  decidedBy: string | null;
  sentAt: string | null;
  failDetail: string | null;
  recipient?: string;
  subject?: string;
  body?: string;
}
interface View {
  thread: {
    id: string;
    ref: string;
    state: string;
    stateLabel: string;
    next: string;
    pausedUntil: string | null;
    followups: number;
    maxFollowups: number;
    offerRounds: number;
    maxOfferRounds: number;
    coordinatorName: string;
    startedAt: string;
  };
  candidate: { id: string; name: string; email: string; otherAddresses: string[]; zone: string | null; zoneSource: string | null };
  plan: { role: string; stage: string; minutes: number; format: string; earliest: string | null; latest: string | null; panel: { id: string; name: string }[] };
  messages: { messageId: string; direction: string; kind: string; at: string }[];
  analyses: Analysis[];
  windows: Window[];
  offers: { id: string; round: number; status: string; holdUntil: string; createdAt: string; slots: { index: number; startUtc: string; label: string; outcome: string }[] }[];
  bookings: { id: string; label: string; status: string; onCalendar: boolean; approvedBy: string | null }[];
  outbox: Sent[];
  reviews: { id: string; reasons: string[] }[];
  log: { at: string; by: string; action: string }[];
}

type Asking = null | "pause" | "close" | "cancel" | "move" | "zone";

export default function Thread() {
  const id = useQuery().get("id");
  const view = useLoad<View>(id ? `/api/threads/${encodeURIComponent(id)}` : null);
  const can = useCan();
  const action = useAction();
  const [said, setSaid] = useState<string | null>(null);
  const [asking, setAsking] = useState<Asking>(null);
  const [until, setUntil] = useState(dateField(7));
  const [zone, setZone] = useState("");
  const [picked, setPicked] = useState<string | null>(null);
  const marked = useRef<HTMLElement>(null);
  const data = view.data;

  useEffect(() => {
    marked.current?.scrollIntoView({ block: "nearest", behavior: "smooth" });
  }, [picked]);

  if (!id)
    return (
      <Page title="Thread" fill>
        <Empty title="No thread was chosen">
          <p>
            Choose one from the <Link to="/">pipeline</Link>.
          </p>
        </Empty>
      </Page>
    );

  const at = `/api/threads/${encodeURIComponent(id)}`;
  const does = async (work: () => Promise<string>) => {
    setSaid(null);
    const answer = await action.run(work);
    if (answer !== null) {
      setSaid(answer);
      setAsking(null);
    }
    await view.reload();
  };
  const state = data?.thread.state ?? "";
  const open = state !== "closed" && state !== "";
  const booking = data?.bookings.find((each) => each.status === "approved" || each.status === "booked") ?? null;
  const review = can?.review ?? false;

  // What was sent and what came back, in the order it happened.
  const emails = (data?.outbox ?? []).filter((item) => item.kind !== "calendar_event");
  const replies = (data?.messages ?? []).filter((message) => message.direction === "received");
  const events = [
    ...emails.map((item) => ({ time: item.sentAt ?? item.createdAt, email: item, reply: null })),
    ...replies.map((reply) => ({ time: reply.at, email: null, reply })),
  ].sort((a, b) => (a.time < b.time ? -1 : a.time > b.time ? 1 : 0));
  const latest = data?.analyses[0] ?? null;

  return (
    <Page title={data ? data.candidate.name : "Thread"} fill>
      <p className="crumb">
        <Link to="/">Pipeline</Link>
      </p>
      <Waiting of={view} what="the thread" />
      {said && <Notice>{said}</Notice>}
      {action.error && !asking && <Notice kind="error">{action.error}</Notice>}
      {data && (
        <>
          <header className="summary">
            <div className="summary-state">
              <Status state={data.thread.state} label={data.thread.stateLabel} />
              <span>
                {data.thread.next}
                {data.thread.pausedUntil ? ` Paused until ${day(data.thread.pausedUntil)}.` : ""}
              </span>
            </div>
            <p className="quiet">
              {data.plan.role} · {data.plan.stage} · {data.plan.minutes}-minute {data.plan.format} interview with {data.plan.panel.map((person) => person.name).join(", ") || "nobody yet"} ·
              reference {data.thread.ref}
            </p>
            {data.reviews.length > 0 && review && (
              <p>
                <Link to="/review">Something on this thread waits on the Review page.</Link>
              </p>
            )}
            {review && (
              <div className="actions">
                {(state === "paused" || state === "stalled") && (
                  <Button disabled={action.busy} onClick={() => does(async () => (await call("POST", `${at}/resume`), "Resumed. The wait for a reply starts again from now."))}>
                    Resume
                  </Button>
                )}
                {open && !booking && data.windows.some((each) => each.kind === "can") && (
                  <Button
                    kind="secondary"
                    disabled={action.busy}
                    onClick={() =>
                      does(async () => {
                        const answer = await call<{ result: string; reasons?: string[] }>("POST", `${at}/find-slots`);
                        return answer.result === "offer_drafted" ? "A new offer was drafted. It waits on the Review page." : `No offer was drafted. ${(answer.reasons ?? []).join(" ")}`;
                      })
                    }
                  >
                    Find slots again
                  </Button>
                )}
                {booking && open && (
                  <Button kind="secondary" onClick={() => setAsking("move")}>
                    Reschedule
                  </Button>
                )}
                {booking && (
                  <Button kind="secondary" onClick={() => setAsking("cancel")}>
                    Cancel the booking
                  </Button>
                )}
                {open && state !== "paused" && (
                  <Button kind="secondary" onClick={() => setAsking("pause")}>
                    Pause
                  </Button>
                )}
                {open && (
                  <Button kind="secondary" onClick={() => setAsking("close")}>
                    Close the thread
                  </Button>
                )}
              </div>
            )}
          </header>

          <div className="thread">
            <section className="pane" aria-labelledby="conversation">
              <h2 id="conversation">Conversation</h2>
              {events.length === 0 && <p className="quiet">Nothing has been drafted or sent yet.</p>}
              <ol className="timeline">
                {events.map(({ email, reply, time }) =>
                  email ? (
                    <li key={email.id} className="event event-sent">
                      <p className="event-head">
                        <strong>{KINDS[email.kind] ?? "Email"}</strong>
                        <Badge kind={email.status === "sent" ? "active" : email.status === "waiting" ? "pending" : "neutral"}>{OUTBOX[email.status] ?? plain(email.status)}</Badge>
                        <small>{when(time)}</small>
                      </p>
                      {email.status === "waiting" && review && (
                        <p className="quiet">
                          <Link to="/review">Read and approve it on the Review page.</Link>
                        </p>
                      )}
                      {email.failDetail && <p className="quiet">Why it could not be sent: {email.failDetail}</p>}
                      <details open={email.status === "waiting" || events.length <= 2}>
                        <summary>{email.subject}</summary>
                        <p className="email-body">{email.body}</p>
                      </details>
                    </li>
                  ) : (
                    <ReplyEvent key={reply!.messageId} at={time} analysis={data.analyses.find((each) => each.messageId === reply!.messageId) ?? null} chosen={picked} marked={marked} />
                  ),
                )}
              </ol>
            </section>

            <section className="pane" aria-labelledby="understood">
              <h2 id="understood">What the app understood</h2>
              <h3>Time zone</h3>
              <p>
                {data.candidate.zone ? (
                  <>
                    {data.candidate.zone} <span className="quiet">· {ZONE_SOURCES[data.candidate.zoneSource ?? ""] ?? "source not recorded"}</span>
                  </>
                ) : (
                  <span className="quiet">Not known yet. It is read from the candidate's reply, or you can set it.</span>
                )}{" "}
                {review && open && (
                  <button
                    type="button"
                    className="text-button"
                    onClick={() => {
                      setZone(data.candidate.zone ?? "");
                      setAsking("zone");
                    }}
                  >
                    {data.candidate.zone ? "Change" : "Set the time zone"}
                  </button>
                )}
              </p>
              <h3>Windows on file</h3>
              {data.windows.length === 0 ? (
                <p className="quiet">None yet. They appear when a reply is filed.</p>
              ) : (
                <>
                  <p className="quiet">Choose a window to see the words it came from. Times are in the candidate's time zone.</p>
                  <Windows windows={data.windows} selected={picked} onSelect={setPicked} />
                </>
              )}
              {latest && (
                <>
                  <h3>Latest reply</h3>
                  <Rows>
                    <Row label="Read as">{CLASSES[latest.class] ?? latest.class}</Row>
                    <Row label="Confidence">{percent(latest.confidence)}</Row>
                    <Row label="Result when filed">{plain(latest.result)}{latest.corrected ? " · corrected by a coordinator" : ""}</Row>
                  </Rows>
                  {latest.reasons.length > 0 && (
                    <ul className="reasons">
                      {latest.reasons.map((reason) => (
                        <li key={reason}>{reason}</li>
                      ))}
                    </ul>
                  )}
                </>
              )}
              {data.offers.length > 0 && <h3>Offers</h3>}
              {data.offers.map((offer) => (
                <div key={offer.id} className="offer">
                  <p className="event-head">
                    <strong>Offer {offer.round}</strong>
                    <Badge kind={offer.status === "sent" ? "active" : "neutral"}>{plain(offer.status)}</Badge>
                    {offer.status === "sent" && <small>held until {when(offer.holdUntil)}</small>}
                  </p>
                  <ol className="slots">
                    {offer.slots.map((slot) => (
                      <li key={slot.startUtc}>
                        <strong>{slot.label}</strong>
                        {slot.outcome !== "offered" && <small>{plain(slot.outcome)}</small>}
                      </li>
                    ))}
                  </ol>
                </div>
              ))}
              {data.bookings.length > 0 && <h3>Booking</h3>}
              {data.bookings.map((each) => (
                <p key={each.id}>
                  <strong>{each.label}</strong>{" "}
                  <Badge kind={each.status === "booked" || each.status === "approved" ? "active" : each.status === "cancelled" ? "neutral" : "pending"}>
                    {each.status === "approved" ? "Confirmed, not on the calendar yet" : each.status === "booked" ? "On the calendar" : plain(each.status)}
                  </Badge>
                  {each.approvedBy && <span className="quiet"> · confirmed by {each.approvedBy}</span>}
                </p>
              ))}
              <h3>Details</h3>
              <Rows>
                <Row label="Candidate's address">{[data.candidate.email, ...data.candidate.otherAddresses].join(", ")}</Row>
                <Row label="Coordinator">{data.thread.coordinatorName}</Row>
                <Row label="Started">{when(data.thread.startedAt)}</Row>
                {(data.plan.earliest || data.plan.latest) && (
                  <Row label="Dates allowed">
                    {data.plan.earliest ?? "any"} to {data.plan.latest ?? "any"}
                  </Row>
                )}
                <Row label="Follow-ups sent">
                  {data.thread.followups} of {data.thread.maxFollowups}
                </Row>
                <Row label="Offers sent">
                  {data.thread.offerRounds} of {data.thread.maxOfferRounds}
                </Row>
              </Rows>
              <details className="history">
                <summary>History ({data.log.length === 1 ? "1 entry" : `${data.log.length} entries`})</summary>
                <ol>
                  {data.log.map((line, index) => (
                    <li key={index}>
                      <span>{ACTIONS[line.action] ?? plain(line.action)}</span>
                      <small>
                        {line.by} · {when(line.at)}
                      </small>
                    </li>
                  ))}
                </ol>
              </details>
            </section>
          </div>
        </>
      )}

      <Dialog open={asking === "pause"} title="Pause this thread" onClose={() => setAsking(null)}>
        <p>While paused, the helper leaves the thread alone and no follow-up is drafted. It resumes by itself on the date you choose.</p>
        <Field label="Pause until" type="date" value={until} onChange={setUntil} min={dateField(1)} />
        {action.error && <Notice kind="error">{action.error}</Notice>}
        <div className="actions">
          <Button disabled={action.busy} onClick={() => does(async () => (await call("POST", `${at}/pause`, { until }), `Paused until ${until}.`))}>
            Pause
          </Button>
          <Button kind="secondary" onClick={() => setAsking(null)}>
            Cancel
          </Button>
        </div>
      </Dialog>
      <Dialog open={asking === "close"} title="Close this thread?" onClose={() => setAsking(null)}>
        <p>Nothing more is drafted or sent for it, and drafts still waiting are withdrawn. A booking already confirmed stays. This cannot be undone.</p>
        {action.error && <Notice kind="error">{action.error}</Notice>}
        <div className="actions">
          <Button disabled={action.busy} onClick={() => does(async () => (await call("POST", `${at}/close`), "Closed."))}>
            Close the thread
          </Button>
          <Button kind="secondary" onClick={() => setAsking(null)}>
            Keep it open
          </Button>
        </div>
      </Dialog>
      <Dialog open={asking === "cancel" || asking === "move"} title={asking === "move" ? "Move this interview?" : "Cancel this booking?"} onClose={() => setAsking(null)}>
        {asking === "move" ? (
          <p>The booking is cancelled, its calendar event is removed by the helper, and a new offer is drafted from the times on file for you to approve.</p>
        ) : (
          <p>The booking is cancelled, its calendar event is removed by the helper, the thread is closed, and a cancellation email is drafted for you to approve.</p>
        )}
        {action.error && <Notice kind="error">{action.error}</Notice>}
        <div className="actions">
          <Button
            disabled={action.busy}
            onClick={() => {
              const move = asking === "move";
              return does(async () => {
                const answer = await call<{ result: string; reasons?: string[] }>("POST", `${at}/cancel-booking`, { reschedule: move });
                if (answer.result === "cancelled") return "Cancelled. The cancellation email waits on the Review page.";
                if (answer.result === "new_offer_drafted") return "The booking was cancelled and a new offer drafted. It waits on the Review page.";
                return `The booking was cancelled, but no new offer could be drafted. ${(answer.reasons ?? []).join(" ")}`;
              });
            }}
          >
            {asking === "move" ? "Cancel it and offer new times" : "Cancel the booking"}
          </Button>
          <Button kind="secondary" onClick={() => setAsking(null)}>
            Keep the booking
          </Button>
        </div>
      </Dialog>
      <Dialog open={asking === "zone"} title="The candidate's time zone" onClose={() => setAsking(null)}>
        <ZoneField label="Time zone" note="Windows already on file keep the times they were filed with." value={zone} onChange={setZone} />
        {action.error && <Notice kind="error">{action.error}</Notice>}
        <div className="actions">
          <Button
            disabled={action.busy || !zone || !data}
            onClick={() => does(async () => (await call("PATCH", `/api/candidates/${data!.candidate.id}`, { zone }), "Time zone saved."))}
          >
            Save
          </Button>
          <Button kind="secondary" onClick={() => setAsking(null)}>
            Cancel
          </Button>
        </div>
      </Dialog>
    </Page>
  );
}

/** A reply from the candidate: when it came, how it was read, and the phrases that were kept. */
function ReplyEvent({ at, analysis, chosen, marked }: { at: string; analysis: Analysis | null; chosen: string | null; marked: RefObject<HTMLElement | null> }) {
  // One phrase can give several windows ("Wednesday or Thursday afternoon"): it is shown once.
  const phrases = [...new Set((analysis?.windows ?? []).flatMap((each) => (each.evidence ? [each.evidence] : [])))];
  const chosenPhrase = analysis?.windows.find((each) => each.id === chosen)?.evidence ?? null;
  return (
    <li className="event event-received">
      <p className="event-head">
        <strong>Reply from the candidate</strong>
        {analysis && <Badge kind={analysis.needsHuman ? "pending" : "neutral"}>{CLASSES[analysis.class] ?? analysis.class}</Badge>}
        <small>{when(at)}</small>
      </p>
      {phrases.length > 0 ? (
        <ul className="said">
          {phrases.map((phrase) => (
            <li key={phrase}>{phrase === chosenPhrase ? <mark ref={marked}>{phrase}</mark> : phrase}</li>
          ))}
        </ul>
      ) : (
        <p className="quiet">
          {!analysis
            ? "This reply has not been filed."
            : analysis.class === "accepts_offer"
              ? analysis.acceptsOfferIndex
                ? `Picked slot ${analysis.acceptsOfferIndex} of the offer.`
                : "Picked one of the offered slots."
              : "No phrase about times was kept from this reply."}
        </p>
      )}
      <p className="quiet">The full email stays in your inbox{phrases.length > 0 ? "; the app keeps only these phrases" : ""}.</p>
    </li>
  );
}
