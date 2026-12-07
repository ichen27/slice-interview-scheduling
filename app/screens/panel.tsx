// The people who interview (PRD C1-06): their working hours and time zone, which calendar is
// theirs, and how fresh their busy times are. The app holds only when each person is busy, as
// start and end times filed by the helper; it never holds what a meeting is.
import { useState } from "react";
import { Badge, Button, Dialog, Empty, Field, Notice, Page } from "@slice/kit";
import { call, useAction, useCan, useLoad } from "../parts/api.ts";
import { Waiting, ZoneField } from "../parts/bits.tsx";
import { ago } from "../parts/format.ts";

interface Interviewer {
  id: string;
  name: string;
  email: string;
  zone: string;
  workStart: string;
  workEnd: string;
  workDays: string[];
  calendar: string;
  active: boolean;
  busyFiledAt: string | null;
  busyOld: boolean;
}
const DAYS: [string, string][] = [
  ["mon", "Mon"],
  ["tue", "Tue"],
  ["wed", "Wed"],
  ["thu", "Thu"],
  ["fri", "Fri"],
  ["sat", "Sat"],
  ["sun", "Sun"],
];
const NEW: Interviewer = {
  id: "",
  name: "",
  email: "",
  zone: "America/New_York",
  workStart: "09:00",
  workEnd: "17:00",
  workDays: ["mon", "tue", "wed", "thu", "fri"],
  calendar: "",
  active: true,
  busyFiledAt: null,
  busyOld: true,
};
/** "09:00" as "9:00 AM". */
const clock = (time: string): string => {
  const [hour, minute] = time.split(":").map(Number);
  return `${hour % 12 === 0 ? 12 : hour % 12}:${String(minute).padStart(2, "0")} ${hour < 12 ? "AM" : "PM"}`;
};

export default function Panel() {
  const list = useLoad<{ interviewers: Interviewer[]; busyMaxAgeMinutes: number }>("/api/interviewers");
  const can = useCan();
  const [editing, setEditing] = useState<Interviewer | null>(null);
  const people = list.data?.interviewers ?? [];
  return (
    <Page title="Interviewers" fill actions={can?.review ? <Button onClick={() => setEditing(NEW)}>Add an interviewer</Button> : undefined}>
      <Waiting of={list} what="the interviewers" />
      {list.data && people.length === 0 && (
        <Empty title="Nobody interviews yet">
          <p>Add each person who sits on a panel, with their working hours and time zone. Slots are only offered when the whole panel is free.</p>
        </Empty>
      )}
      {people.length > 0 && (
        <>
          <p className="quiet">
            Busy times are filed by the scheduling helper from each person's calendar, as start and end times only. They are used for {list.data!.busyMaxAgeMinutes} minutes, then
            the helper is asked for them again before any slot is offered.
          </p>
          <div className="table table-panel" role="table" aria-label="Interviewers">
            <div className="table-head" role="row">
              <span role="columnheader">Interviewer</span>
              <span role="columnheader">Working hours</span>
              <span role="columnheader">Time zone</span>
              <span role="columnheader">Busy times</span>
              <span role="columnheader"></span>
            </div>
            {people.map((person) => (
              <div key={person.id} className="table-row" role="row">
                <span role="cell">
                  <strong>{person.name}</strong>
                  <small>{person.email}</small>
                </span>
                <span role="cell" data-label="Working hours">
                  {clock(person.workStart)} to {clock(person.workEnd)}
                  <small>{DAYS.filter(([id]) => person.workDays.includes(id)).map(([, label]) => label).join(", ")}</small>
                </span>
                <span role="cell" data-label="Time zone">
                  {person.zone}
                </span>
                <span role="cell" data-label="Busy times">
                  {!person.active ? (
                    <Badge>No longer interviewing</Badge>
                  ) : !person.busyFiledAt ? (
                    <Badge kind="pending">Never filed</Badge>
                  ) : person.busyOld ? (
                    <Badge kind="pending">Out of date</Badge>
                  ) : (
                    <Badge kind="active">Up to date</Badge>
                  )}
                  {person.busyFiledAt && <small>Filed {ago(person.busyFiledAt)}</small>}
                </span>
                <span role="cell">
                  {can?.review && (
                    <Button kind="secondary" onClick={() => setEditing(person)} aria-label={`Change ${person.name}`}>
                      Change
                    </Button>
                  )}
                </span>
              </div>
            ))}
          </div>
        </>
      )}
      {editing && (
        <Edit
          key={editing.id}
          person={editing}
          onClose={() => setEditing(null)}
          onSaved={() => {
            setEditing(null);
            void list.reload();
          }}
        />
      )}
    </Page>
  );
}

function Edit({ person, onClose, onSaved }: { person: Interviewer; onClose: () => void; onSaved: () => void }) {
  const [name, setName] = useState(person.name);
  const [email, setEmail] = useState(person.email);
  const [zone, setZone] = useState(person.zone);
  const [workStart, setWorkStart] = useState(person.workStart);
  const [workEnd, setWorkEnd] = useState(person.workEnd);
  const [workDays, setWorkDays] = useState(person.workDays);
  const [calendar, setCalendar] = useState(person.calendar);
  const [active, setActive] = useState(person.active);
  const action = useAction();
  const save = async () => {
    const body = { name, email, zone, workStart, workEnd, workDays, calendar, active };
    const saved = await action.run(() => (person.id ? call("PATCH", `/api/interviewers/${person.id}`, body) : call("POST", "/api/interviewers", body)));
    if (saved !== null) onSaved();
  };
  return (
    <Dialog open title={person.id ? `Change ${person.name}` : "Add an interviewer"} onClose={onClose}>
      <form
        className="form"
        onSubmit={(event) => {
          event.preventDefault();
          void save();
        }}
      >
        <div className="form-pair">
          <Field label="Name" value={name} onChange={setName} required maxLength={120} autoComplete="off" />
          <Field label="Email" type="email" value={email} onChange={setEmail} required maxLength={320} autoComplete="off" />
        </div>
        <ZoneField label="Time zone" note="Their working hours are in this time zone." value={zone} onChange={setZone} />
        <div className="form-pair">
          <Field label="Works from" type="time" value={workStart} onChange={setWorkStart} required />
          <Field label="Until" type="time" value={workEnd} onChange={setWorkEnd} required />
        </div>
        <fieldset className="checks checks-row">
          <legend>Working days</legend>
          {DAYS.map(([id, label]) => (
            <label key={id}>
              <input type="checkbox" checked={workDays.includes(id)} onChange={(event) => setWorkDays(event.target.checked ? [...workDays, id] : workDays.filter((day) => day !== id))} />
              {label}
            </label>
          ))}
        </fieldset>
        <Field
          label="Calendar"
          note="The calendar the helper reads their busy times from, usually their email address. Leave empty to use the address above."
          value={calendar}
          onChange={setCalendar}
          maxLength={200}
        />
        {person.id && (
          <fieldset className="checks">
            <legend>Status</legend>
            <label>
              <input type="checkbox" checked={active} onChange={(event) => setActive(event.target.checked)} />
              Still interviewing
            </label>
          </fieldset>
        )}
        {action.error && <Notice kind="error">{action.error}</Notice>}
        <div className="actions">
          <Button type="submit" disabled={action.busy}>
            {action.busy ? "Saving…" : "Save"}
          </Button>
          <Button kind="secondary" onClick={onClose}>
            Cancel
          </Button>
        </div>
      </form>
    </Dialog>
  );
}
