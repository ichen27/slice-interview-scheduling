// The demo: a made-up recruiting pipeline, and one candidate's interview played through from the
// outreach email to the booking, with the person looking as the coordinator. It reads and sends
// nothing; everything shown comes from parts/demo.ts.
import { useEffect, useMemo, useRef, useState } from "react";
import { Badge, Button, Link, Notice, Page, Person, Row, Rows, Section, go } from "@slice/kit";
import { Status, Windows } from "../parts/bits.tsx";
import { ALEX_AT_STEP, CANDIDATE, OTHERS, PLAN, REF, demoStory } from "../parts/demo.ts";
import { percent } from "../parts/format.ts";

type Who = "app" | "you" | "ai" | "candidate";
const WHO: Record<Who, string> = { app: "The app", you: "You", ai: "Your AI", candidate: "Alex" };

const STEPS = [
  { title: "Set up the interview", who: ["you", "app"] as Who[] },
  { title: "Alex replies", who: ["ai", "candidate", "app"] as Who[] },
  { title: "The app finds times", who: ["app"] as Who[] },
  { title: "Alex picks one", who: ["candidate", "ai", "app"] as Who[] },
  { title: "Booked", who: ["you", "ai"] as Who[] },
];

function WhoDoes({ who }: { who: Who[] }) {
  return (
    <p className="demo-who">
      {who.map((each) => (
        <span key={each} className={`demo-chip demo-chip-${each}`}>
          {WHO[each]}
        </span>
      ))}
    </p>
  );
}

function Email({ label, status, subject, body, open = true }: { label: string; status: string; subject: string; body: string; open?: boolean }) {
  return (
    <div className="event event-sent">
      <p className="event-head">
        <strong>{label}</strong>
        <Badge kind={status === "Sent" ? "active" : "pending"}>{status}</Badge>
      </p>
      <details open={open}>
        <summary>{subject}</summary>
        <p className="email-body">{body}</p>
      </details>
    </div>
  );
}

function Received({ from, body }: { from: string; body: string }) {
  return (
    <div className="event event-received">
      <p className="event-head">
        <strong>Reply from {from}</strong>
        <small>in your inbox</small>
      </p>
      <p className="email-body">{body}</p>
      <p className="quiet demo-note">The app never keeps this text. Your AI reads it and files only what it means, with the short phrases each time came from.</p>
    </div>
  );
}

export default function Demo() {
  const story = useMemo(() => demoStory(Date.now()), []);
  const [step, setStep] = useState(0);
  const [chosen, setChosen] = useState<string | null>(null);
  // Moving to another step brings its start into view: on a phone the button pressed is far below it.
  const storyAt = useRef<HTMLDivElement>(null);
  const moved = useRef(false);
  useEffect(() => {
    if (moved.current) storyAt.current?.scrollIntoView({ block: "start", behavior: "smooth" });
    moved.current = true;
  }, [step]);
  const alex = ALEX_AT_STEP[step];
  const shown = story.windows.map(({ start, end, ...rest }) => rest);
  const marked = story.windows.find((each) => each.id === chosen)?.evidence ?? null;

  const next = (label: string, note: string) => (
    <div className="actions demo-next">
      <Button onClick={() => setStep(step + 1)}>{label}</Button>
      <span className="quiet">{note}</span>
    </div>
  );

  return (
    <Page
      title="Demo: scheduling an interview"
      fill
      actions={
        <Button kind="secondary" onClick={() => go("/")}>
          Back to the pipeline
        </Button>
      }
    >
      <Notice>Everyone on this page is made up, and nothing you press here is sent, saved or shown to anyone.</Notice>

      <div className="demo-intro">
        <Section title="What you are looking at">
          <p>
            Slice's recruiting team is booking first-round interviews for the Analyst role. You are Maya Chen, the coordinator. Below is your pipeline, then one candidate,
            Alex Rivera, taken from the first email to a booked interview. Press the button at the end of each step to move on.
          </p>
          <p>
            Without the app, this is a long email chain and a lot of calendar checking. With it, you only approve: the app drafts every email and finds the times, and your AI
            assistant reads the replies and sends what you approved.
          </p>
        </Section>
        <Section title="Who does what">
          <ul className="demo-roles">
            <li>
              <span className="demo-chip demo-chip-app">The app</span> Keeps the records, works out exact times, finds slots the whole panel is free for, and drafts every email.
            </li>
            <li>
              <span className="demo-chip demo-chip-you">You</span> Approve, correct or reject. Nothing is sent or booked before that.
            </li>
            <li>
              <span className="demo-chip demo-chip-ai">Your AI</span> Reads your inbox for replies, files what they say, and sends exactly what you approved.
            </li>
          </ul>
        </Section>
      </div>

      <Section title="The pipeline">
        <p className="quiet">Every interview being scheduled, and what it waits for. Alex's row changes as you go through the steps below.</p>
        <div className="table" role="table" aria-label="Sample interviews being scheduled">
          <div className="table-head" role="row">
            <span role="columnheader">Candidate</span>
            <span role="columnheader">Interview</span>
            <span role="columnheader">Status</span>
            <span role="columnheader">Waiting</span>
            <span role="columnheader">Next step</span>
            <span role="columnheader">Coordinator</span>
          </div>
          {[
            { name: CANDIDATE.name, role: PLAN.role, stage: PLAN.stage, waiting: step === 4 ? "" : "Today", ...alex, mine: true },
            ...OTHERS.map((other) => ({ ...other, mine: false })),
          ].map((row) => (
            <div key={row.name} className={row.mine ? "table-row demo-row-mine" : "table-row"} role="row">
              <span role="cell" className="cell-person">
                <Person name={row.name} size={32} />
                <span>
                  <strong>{row.name}</strong>
                  <small>{row.mine ? "followed below" : "sample"}</small>
                </span>
              </span>
              <span role="cell" data-label="Interview">
                {row.role}
                <small>{row.stage}</small>
              </span>
              <span role="cell" data-label="Status">
                <Status state={row.state} label={row.stateLabel} />
              </span>
              <span role="cell" data-label="Waiting">
                {row.waiting}
              </span>
              <span role="cell" data-label="Next step" className="cell-next">
                {row.next}
              </span>
              <span role="cell" data-label="Coordinator">
                {PLAN.coordinatorName}
              </span>
            </div>
          ))}
        </div>
      </Section>

      <div className="demo-story" ref={storyAt}>
        <nav className="demo-steps" aria-label="Steps">
          <ol>
            {STEPS.map((each, index) => (
              <li key={each.title}>
                <button type="button" aria-current={index === step ? "step" : undefined} className={index < step ? "demo-done" : undefined} onClick={() => setStep(index)}>
                  <span className="demo-number">{index + 1}</span>
                  {each.title}
                </button>
              </li>
            ))}
          </ol>
        </nav>

        <Section title={`${step + 1}. ${STEPS[step].title}`}>
          <WhoDoes who={STEPS[step].who} />

          {step === 0 && (
            <>
              <p>
                On <strong>Pipeline</strong> you chose <strong>Set up an interview</strong> for Alex: the role, how long, and who is on the panel. The app drafted the outreach email from
                your template straight away. It waits on the <strong>Review</strong> page until you approve it.
              </p>
              <Rows>
                <Row label="Candidate">
                  {CANDIDATE.name} · {CANDIDATE.email}
                </Row>
                <Row label="Interview">
                  {PLAN.role}, {PLAN.stage}, {PLAN.minutes} minutes, {PLAN.format}
                </Row>
                <Row label="Panel">{story.fields.panel}</Row>
                <Row label="Coordinator">{PLAN.coordinatorName}</Row>
              </Rows>
              <Email label="Outreach" status="Waiting for approval" subject={story.emails.outreach.subject} body={story.emails.outreach.body} />
              <p className="quiet">The reference at the end, {REF}, lets the app match Alex's reply to this interview.</p>
              {next("Approve the outreach", "Your AI sends it from your own mailbox.")}
            </>
          )}

          {step === 1 && (
            <>
              <p>
                Your AI sent the approved email. The next time it checked your inbox, Alex had replied. It filed what the reply means, and the app turned "next Wednesday afternoon" into
                exact times in Alex's time zone.
              </p>
              <div className="thread demo-thread">
                <div className="pane">
                  <h2>Conversation</h2>
                  <Email label="Outreach" status="Sent" subject={story.emails.outreach.subject} body={story.emails.outreach.body} open={false} />
                  <Received from="Alex" body={story.replies.times} />
                </div>
                <div className="pane">
                  <h2>What the app understood</h2>
                  <Rows>
                    <Row label="Read as">Offers times</Row>
                    <Row label="Time zone">America/Chicago · stated by the candidate ("I'm in Chicago")</Row>
                    <Row label="Confidence">{percent(0.9)}, above the 85% the app needs to go ahead without a person</Row>
                  </Rows>
                  <h3>Windows</h3>
                  <p className="quiet">Choose a window to see the words it came from.</p>
                  <Windows windows={shown} selected={chosen} onSelect={setChosen} />
                  {marked && (
                    <p className="said">
                      Alex wrote: <mark>{marked}</mark>
                    </p>
                  )}
                </div>
              </div>
              <Notice>
                Had Alex written "any morning works" with no time zone, the app would not guess. The reply would go to <strong>Review</strong> for a person, like Jamie Park's in
                the pipeline above.
              </Notice>
              {next("See the times it found", "The app does this by itself, in the same moment.")}
            </>
          )}

          {step === 2 && (
            <>
              <p>
                Your AI also filed the panel's busy times from their calendars, as start and end only. The app looked for {PLAN.minutes}-minute slots inside Alex's windows when both
                Jordan and Sam are free, with 15 minutes clear on each side of their other meetings, and drafted an offer of three: the earliest time each day, then the next earliest.
              </p>
              <div className="thread demo-thread">
                <div className="pane">
                  <h2>The panel is busy</h2>
                  <ul className="demo-busy">
                    {story.busy.map((each) => (
                      <li key={each.who + each.start}>
                        <strong>{each.who}</strong> <span className="quiet">{each.label} CT</span>
                      </li>
                    ))}
                  </ul>
                  <h3>Slots that fit everyone</h3>
                  <ol className="slots">
                    {story.slots.map((slot) => (
                      <li key={slot.start}>
                        <strong>{slot.label}</strong>
                        <small>{slot.reason}</small>
                      </li>
                    ))}
                  </ol>
                </div>
                <div className="pane">
                  <h2>The offer it drafted</h2>
                  <Email label="Slot offer" status="Waiting for approval" subject={story.emails.offer.subject} body={story.emails.offer.body} />
                  <p className="quiet">Once sent, the three slots are held for Alex for 24 hours, so nobody else is booked into them.</p>
                </div>
              </div>
              {next("Approve the offer", "On the real Review page you can also change a slot or the wording first.")}
            </>
          )}

          {step === 3 && (
            <>
              <p>Your AI sent the offer. Alex answered with a number, so there is nothing to work out: the app matched it to the second slot and asks you to confirm.</p>
              <div className="thread demo-thread">
                <div className="pane">
                  <h2>Conversation</h2>
                  <Email label="Slot offer" status="Sent" subject={story.emails.offer.subject} body={story.emails.offer.body} open={false} />
                  <Received from="Alex" body={story.replies.pick} />
                </div>
                <div className="pane">
                  <h2>What the app understood</h2>
                  <Rows>
                    <Row label="Read as">Accepts an offered slot</Row>
                    <Row label="Slot">2. {story.picked.label}</Row>
                    <Row label="Confidence">{percent(0.98)}</Row>
                  </Rows>
                  <h3>Booking</h3>
                  <p>
                    <strong>{story.fields.slot}</strong> <Badge kind="pending">Pick to confirm</Badge>
                  </p>
                </div>
              </div>
              {next("Confirm the booking", "Booking always needs a person, however sure the app is.")}
            </>
          )}

          {step === 4 && (
            <>
              <p>
                You confirmed. Your AI sent the confirmation and created the calendar invitation for Alex, Jordan and Sam. Alex's row in the pipeline now says <strong>Booked</strong>.
              </p>
              <div className="thread demo-thread">
                <div className="pane">
                  <h2>Sent</h2>
                  <Email label="Confirmation" status="Sent" subject={story.emails.confirmation.subject} body={story.emails.confirmation.body} />
                </div>
                <div className="pane">
                  <h2>On the calendar</h2>
                  <Rows>
                    <Row label="When">{story.fields.slot}</Row>
                    <Row label="Length">{PLAN.minutes} minutes</Row>
                    <Row label="Guests">
                      {CANDIDATE.name}, {story.fields.panel}
                    </Row>
                  </Rows>
                  <p className="quiet">You pressed three buttons. The app and your AI wrote three emails, read two replies and checked two calendars.</p>
                </div>
              </div>
              <div className="actions demo-next">
                <Button onClick={() => go("/")}>Go to the real pipeline</Button>
                <Button kind="secondary" onClick={() => setStep(0)}>
                  Start the demo again
                </Button>
              </div>
              <p className="quiet">
                To do this for real: add your interviewers under <Link to="/panel">Interviewers</Link>, set up an interview on <Link to="/">Pipeline</Link>, and ask your AI to
                run the scheduling helper. The guide under About this app has the details.
              </p>
            </>
          )}
        </Section>
      </div>
    </Page>
  );
}
