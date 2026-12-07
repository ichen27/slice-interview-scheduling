// Follow-ups (PRD C2-08): who has gone quiet, who has had every follow-up allowed, and who is
// paused. Follow-up emails are drafted by the helper and approved on the Review page.
import { type ReactNode, useState } from "react";
import { Badge, Button, Empty, Link, Notice, Page, Section } from "@slice/kit";
import { call, useAction, useCan, useLoad } from "../parts/api.ts";
import { Waiting, threadAt } from "../parts/bits.tsx";
import { count, day } from "../parts/format.ts";

interface Row {
  threadId: string;
  threadRef: string;
  candidateName: string;
  role: string;
  stage: string;
  state: string;
  daysWaiting: number;
  followups: number;
  pausedUntil: string | null;
  draft: string | null;
}
interface FollowUps {
  maxFollowups: number;
  followupAfterHours: number;
  due: Row[];
  waiting: Row[];
  stalled: Row[];
  paused: Row[];
}

export default function FollowUpsScreen() {
  const list = useLoad<FollowUps>("/api/follow-ups");
  const can = useCan();
  const action = useAction();
  const [said, setSaid] = useState<string | null>(null);
  const data = list.data;
  const nothing = data && data.due.length + data.waiting.length + data.stalled.length + data.paused.length === 0;

  const does = async (path: string, done: string) => {
    setSaid(null);
    if ((await action.run(() => call("POST", path))) !== null) setSaid(done);
    await list.reload();
  };
  const people = (rows: Row[], note: (row: Row) => ReactNode, buttons?: (row: Row) => ReactNode) => (
    <ul className="people">
      {rows.map((row) => (
        <li key={row.threadId}>
          <div>
            <Link to={threadAt(row.threadId)}>{row.candidateName}</Link>
            <small>
              {row.role} · {row.stage} · {row.threadRef}
            </small>
          </div>
          <div className="people-note">{note(row)}</div>
          {buttons && can?.review && <div className="actions">{buttons(row)}</div>}
        </li>
      ))}
    </ul>
  );
  const quiet = (row: Row) => `${row.daysWaiting === 0 ? "Less than a day" : count(row.daysWaiting, "day")} without a reply · ${count(row.followups, "follow-up")} sent`;

  return (
    <Page title="Follow-ups" fill>
      <Waiting of={list} what="follow-ups" />
      {said && <Notice>{said}</Notice>}
      {action.error && <Notice kind="error">{action.error}</Notice>}
      {data && (
        <p className="quiet">
          A follow-up is drafted after {count(data.followupAfterHours, "hour")} without a reply, up to {count(data.maxFollowups, "time")}. After that the thread is marked stalled and a
          person takes it from there.
        </p>
      )}
      {nothing && (
        <Empty title="Nobody is waiting on a reply">
          <p>Threads appear here once their outreach or an offer has been sent.</p>
        </Empty>
      )}
      {data && data.due.length > 0 && (
        <Section title={`Due a follow-up (${data.due.length})`}>
          {people(data.due, (row) => (
            <>
              {quiet(row)}
              <br />
              {row.draft === "waiting" ? (
                <Link to="/review">A follow-up waits for your approval</Link>
              ) : row.draft === "approved" ? (
                <Badge>Approved, sent when the helper next runs</Badge>
              ) : (
                <span className="quiet">Drafted the next time the scheduling helper runs</span>
              )}
            </>
          ))}
        </Section>
      )}
      {data && data.stalled.length > 0 && (
        <Section title={`Stalled (${data.stalled.length})`}>
          {people(
            data.stalled,
            (row) => `${count(row.followups, "follow-up")} sent with no reply, or every offer allowed went unpicked. Nothing more is drafted until it is resumed.`,
            (row) => (
              <>
                <Button disabled={action.busy} onClick={() => does(`/api/threads/${row.threadId}/resume`, `${row.candidateName}'s thread was resumed; its counts start again.`)}>
                  Resume
                </Button>
                <Button kind="secondary" disabled={action.busy} onClick={() => does(`/api/threads/${row.threadId}/close`, `${row.candidateName}'s thread was closed.`)}>
                  Close
                </Button>
              </>
            ),
          )}
        </Section>
      )}
      {data && data.waiting.length > 0 && <Section title={`Waiting, not due yet (${data.waiting.length})`}>{people(data.waiting, quiet)}</Section>}
      {data && data.paused.length > 0 && (
        <Section title={`Paused (${data.paused.length})`}>
          {people(
            data.paused,
            (row) => (row.pausedUntil?.startsWith("9999") ? "The candidate declined; it stays paused until closed or resumed." : `Resumes by itself on ${day(row.pausedUntil)}.`),
            (row) => (
              <Button kind="secondary" disabled={action.busy} onClick={() => does(`/api/threads/${row.threadId}/resume`, `${row.candidateName}'s thread was resumed.`)}>
                Resume now
              </Button>
            ),
          )}
        </Section>
      )}
    </Page>
  );
}
