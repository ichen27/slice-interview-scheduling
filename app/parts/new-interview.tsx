// Setting up an interview (PRD C2-02): who the candidate is, what kind of interview, and who is
// on the panel. Saving drafts the outreach email; nothing is sent until it is approved.
import { useState } from "react";
import { Button, Dialog, Field, Link, Notice, Select } from "@slice/kit";
import { call, useAction, useLoad } from "./api.ts";
import { ZoneField } from "./bits.tsx";

interface Candidate {
  id: string;
  name: string;
  email: string;
  role: string;
}
interface Interviewer {
  id: string;
  name: string;
  active: boolean;
}
type Added = { result: "added"; candidateId: string } | { result: "possible_duplicate"; candidateId: string; message: string };

const NEW = "";

export function NewInterview({ onClose, onMade }: { onClose: () => void; onMade: (threadId: string) => void }) {
  const people = useLoad<{ candidates: Candidate[] }>("/api/candidates");
  const panelists = useLoad<{ interviewers: Interviewer[] }>("/api/interviewers");
  const [candidateId, setCandidateId] = useState(NEW);
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [zone, setZone] = useState("");
  const [role, setRole] = useState("");
  const [stage, setStage] = useState("First round");
  const [minutes, setMinutes] = useState("45");
  const [format, setFormat] = useState("video");
  const [video, setVideo] = useState("");
  const [panel, setPanel] = useState<string[]>([]);
  const [earliest, setEarliest] = useState("");
  const [latest, setLatest] = useState("");
  const [duplicate, setDuplicate] = useState<{ candidateId: string; message: string } | null>(null);
  const action = useAction();

  const candidates = people.data?.candidates ?? [];
  const active = (panelists.data?.interviewers ?? []).filter((person) => person.active);
  const choose = (id: string) => {
    setCandidateId(id);
    setDuplicate(null);
    const chosen = candidates.find((each) => each.id === id);
    if (chosen) setRole(chosen.role);
  };

  const save = (useId?: string) =>
    action.run(async () => {
      let id = useId ?? candidateId;
      if (id === NEW) {
        const added = await call<Added>("POST", "/api/candidates", { name, email, role, ...(zone && { zone }) });
        if (added.result === "possible_duplicate") {
          setDuplicate({ candidateId: added.candidateId, message: added.message });
          return;
        }
        id = added.candidateId;
        // If the plan is refused next, the candidate is already on record: choose them, not add again.
        setCandidateId(id);
        void people.reload();
      }
      const made = await call<{ threadId: string }>("POST", "/api/plans", {
        candidateId: id,
        role,
        stage,
        minutes: Number(minutes),
        format,
        panel,
        ...(earliest && { earliest }),
        ...(latest && { latest }),
        ...(format === "video" && video && { video }),
      });
      onMade(made.threadId);
    });

  return (
    <Dialog open title="Set up an interview" onClose={onClose}>
      <form
        className="form"
        onSubmit={(event) => {
          event.preventDefault();
          void save();
        }}
      >
        <Select
          label="Candidate"
          value={candidateId}
          onChange={choose}
          options={[{ value: NEW, label: "Someone new" }, ...candidates.map((each) => ({ value: each.id, label: `${each.name} (${each.email})` }))]}
        />
        {candidateId === NEW && (
          <>
            <div className="form-pair">
              <Field label="Name" value={name} onChange={setName} required maxLength={120} autoComplete="off" />
              <Field label="Email" type="email" value={email} onChange={setEmail} required maxLength={320} autoComplete="off" />
            </div>
            <ZoneField label="Time zone, if you know it" note="If left empty, it is read from the candidate's reply." value={zone} onChange={setZone} />
          </>
        )}
        <div className="form-pair">
          <Field label="Role" value={role} onChange={setRole} required maxLength={120} />
          <Field label="Stage" note="Such as First round, Technical or Final." value={stage} onChange={setStage} required maxLength={80} />
        </div>
        <div className="form-pair">
          <Select
            label="Length"
            value={minutes}
            onChange={setMinutes}
            options={["30", "45", "60", "90", "120"].map((value) => ({ value, label: `${value} minutes` }))}
          />
          <Select
            label="Format"
            value={format}
            onChange={setFormat}
            options={[
              { value: "video", label: "Video call" },
              { value: "phone", label: "Phone call" },
            ]}
          />
        </div>
        {format === "video" && (
          <Field label="Video link, if there is a fixed one" note="Put on the calendar event. Leave empty to add it to the event later." value={video} onChange={setVideo} maxLength={300} />
        )}
        <fieldset className="checks">
          <legend>Panel</legend>
          {panelists.data && active.length === 0 && (
            <p className="quiet">
              Nobody interviews yet. Add the panel under <Link to="/panel">Interviewers</Link> first.
            </p>
          )}
          {active.map((person) => (
            <label key={person.id}>
              <input
                type="checkbox"
                checked={panel.includes(person.id)}
                onChange={(event) => setPanel(event.target.checked ? [...panel, person.id] : panel.filter((id) => id !== person.id))}
              />
              {person.name}
            </label>
          ))}
        </fieldset>
        <div className="form-pair">
          <Field label="Not before" type="date" value={earliest} onChange={setEarliest} note="Optional." />
          <Field label="Not after" type="date" value={latest} onChange={setLatest} note="Optional." />
        </div>

        {duplicate && (
          <Notice>
            {duplicate.message}{" "}
            <button
              type="button"
              className="text-button"
              onClick={() => {
                const id = duplicate.candidateId;
                choose(id);
                void save(id);
              }}
            >
              Set up the interview for the record already there
            </button>
          </Notice>
        )}
        {action.error && <Notice kind="error">{action.error}</Notice>}
        {(people.error ?? panelists.error) && <Notice kind="error">{(people.error ?? panelists.error)!.message}</Notice>}
        <p className="quiet">Saving drafts the outreach email. It waits on the Review page and is sent only after you approve it there.</p>
        <div className="actions">
          <Button type="submit" disabled={action.busy || panel.length === 0}>
            {action.busy ? "Saving…" : "Draft the outreach"}
          </Button>
          <Button kind="secondary" onClick={onClose}>
            Cancel
          </Button>
        </div>
      </form>
    </Dialog>
  );
}
