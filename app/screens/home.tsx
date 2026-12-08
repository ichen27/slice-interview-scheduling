// The pipeline (PRD C2-01): every interview being scheduled, where it stands and how long it
// has waited, filtered by status, role and coordinator. Setting up an interview starts here.
import { useState } from "react";
import { Button, Empty, Link, Notice, Page, Person, Select, go } from "@slice/kit";
import { useCan, useLoad } from "../parts/api.ts";
import { Status, Waiting, threadAt } from "../parts/bits.tsx";
import { count } from "../parts/format.ts";
import { NewInterview } from "../parts/new-interview.tsx";

interface Row {
  threadId: string;
  threadRef: string;
  candidateName: string;
  role: string;
  stage: string;
  state: string;
  stateLabel: string;
  next: string;
  coordinatorName: string;
  daysWaiting: number;
}
interface Pipeline {
  threads: Row[];
  total: number;
  counts: Record<string, number>;
  roles: string[];
  coordinators: { id: string; name: string }[];
  states: { id: string; label: string }[];
}

export default function Home() {
  const [status, setStatus] = useState("");
  const [role, setRole] = useState("");
  const [coordinator, setCoordinator] = useState("");
  const [adding, setAdding] = useState(false);
  const query = new URLSearchParams({ ...(status && { status }), ...(role && { role }), ...(coordinator && { coordinator }) });
  const pipeline = useLoad<Pipeline>(`/api/pipeline?${query}`);
  const can = useCan();
  const data = pipeline.data;
  const filtered = Boolean(status || role || coordinator);

  return (
    <Page
      title="Pipeline"
      fill
      actions={
        <>
          <Button kind="secondary" onClick={() => go("/demo")}>
            See a demo
          </Button>
          {can?.review && <Button onClick={() => setAdding(true)}>Set up an interview</Button>}
        </>
      }
    >
      <Waiting of={pipeline} what="the pipeline" />
      {data && (
        <>
          <div className="filters">
            <div className="chips" role="group" aria-label="Status">
              <button type="button" aria-pressed={status === ""} onClick={() => setStatus("")}>
                All open{status === "closed" ? "" : ` · ${status === "" ? data.threads.length : data.total}`}
              </button>
              {/* A status nobody is in is left out, so the row shows where the work is. */}
              {data.states
                .filter((each) => each.id !== "closed" && (data.counts[each.id] || status === each.id))
                .map((each) => (
                  <button key={each.id} type="button" aria-pressed={status === each.id} onClick={() => setStatus(each.id)}>
                    {each.label} · {data.counts[each.id] ?? 0}
                  </button>
                ))}
              <button type="button" aria-pressed={status === "closed"} onClick={() => setStatus("closed")}>
                Closed
              </button>
            </div>
            <div className="filter-menus">
              <Select label="Role" value={role} onChange={setRole} options={[{ value: "", label: "Every role" }, ...data.roles]} />
              <Select
                label="Coordinator"
                value={coordinator}
                onChange={setCoordinator}
                options={[{ value: "", label: "Everyone" }, ...data.coordinators.map((each) => ({ value: each.id, label: each.name }))]}
              />
            </div>
          </div>

          {data.threads.length === 0 ? (
            filtered ? (
              <Empty title="Nothing matches these filters">
                <p>
                  <Button
                    kind="secondary"
                    onClick={() => {
                      setStatus("");
                      setRole("");
                      setCoordinator("");
                    }}
                  >
                    Show everything
                  </Button>
                </p>
              </Empty>
            ) : (
              <Empty title="No interviews are being scheduled yet">
                <p>
                  Add the people who interview under <Link to="/panel">Interviewers</Link>, then set up an interview for a candidate. The outreach email is drafted for you to
                  approve; nothing is sent before that.
                </p>
                <p>
                  New here? <Link to="/demo">See a demo</Link> that takes a made-up candidate from the first email to a booked interview.
                </p>
                {can?.admin && (
                  <p>
                    To try the app first, load invented sample people under <Link to="/admin">Admin</Link>.
                  </p>
                )}
              </Empty>
            )
          ) : (
            <div className="table" role="table" aria-label="Interviews being scheduled">
              <div className="table-head" role="row">
                <span role="columnheader">Candidate</span>
                <span role="columnheader">Interview</span>
                <span role="columnheader">Status</span>
                <span role="columnheader">Waiting</span>
                <span role="columnheader">Next step</span>
                <span role="columnheader">Coordinator</span>
              </div>
              {data.threads.map((row) => (
                <a
                  key={row.threadId}
                  className="table-row"
                  role="row"
                  href={threadAt(row.threadId)}
                  onClick={(event) => {
                    if (event.metaKey || event.ctrlKey || event.shiftKey) return;
                    event.preventDefault();
                    go(threadAt(row.threadId));
                  }}
                >
                  <span role="cell" className="cell-person">
                    <Person name={row.candidateName} size={32} />
                    <span>
                      <strong>{row.candidateName}</strong>
                      <small>{row.threadRef}</small>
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
                    {row.state === "booked" || row.state === "closed" ? "" : row.daysWaiting === 0 ? "Today" : count(row.daysWaiting, "day")}
                  </span>
                  <span role="cell" data-label="Next step" className="cell-next">
                    {row.next}
                  </span>
                  <span role="cell" data-label="Coordinator">
                    {row.coordinatorName}
                  </span>
                </a>
              ))}
            </div>
          )}
          {can && !can.review && !can.read && <Notice>You can see this because you manage the app.</Notice>}
        </>
      )}
      {adding && (
        <NewInterview
          onClose={() => setAdding(false)}
          onMade={(threadId) => {
            setAdding(false);
            go(threadAt(threadId));
          }}
        />
      )}
    </Page>
  );
}
