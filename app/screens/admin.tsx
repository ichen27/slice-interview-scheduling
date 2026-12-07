// Admin (PRD C2-09 and C1-13): the email templates, the settings, possible duplicates, deleting
// a candidate, sample data and the log. Who holds which permission is managed on Slice OS, in
// this app's own Settings there, not on this screen.
import { useState } from "react";
import { Button, Dialog, Empty, Field, Link, Notice, Page, Section, Select, Tabs, TextArea } from "@slice/kit";
import { call, useAction, useLoad } from "../parts/api.ts";
import { Waiting, threadAt } from "../parts/bits.tsx";
import { ACTIONS, count, plain, when } from "../parts/format.ts";

interface Template {
  kind: string;
  label: string;
  subject: string;
  body: string;
  changed: boolean;
  needs: string | null;
}
interface Setting {
  name: string;
  label: string;
  value: number;
  usual: number;
  least: number;
  most: number;
  whole: boolean;
}
interface Duplicate {
  id: string;
  reason: string;
  held: { name: string; email: string; role: string };
  existing: { id: string; name: string; email: string } | null;
  createdAt: string;
}
interface Admin {
  templates: Template[];
  templateFields: string[];
  settings: Setting[];
  duplicates: Duplicate[];
  counts: { candidates: number; interviewers: number; threads: number };
  samples: number;
}
type Does = (work: () => Promise<string>) => Promise<void>;

const TABS = [
  { id: "templates", label: "Email templates" },
  { id: "settings", label: "Settings" },
  { id: "duplicates", label: "Possible duplicates" },
  { id: "data", label: "Data and access" },
  { id: "log", label: "Log" },
];

export default function AdminScreen() {
  const admin = useLoad<Admin>("/api/admin");
  const [tab, setTab] = useState("templates");
  const [said, setSaid] = useState<string | null>(null);
  const action = useAction();
  const data = admin.data;
  const does: Does = async (work) => {
    setSaid(null);
    const answer = await action.run(work);
    if (answer !== null) setSaid(answer);
    await admin.reload();
  };
  return (
    <Page title="Admin" fill>
      <Waiting of={admin} what="the admin settings" />
      {data && (
        <>
          <Tabs
            label="Part of admin"
            tabs={TABS.map((each) => (each.id === "duplicates" && data.duplicates.length > 0 ? { ...each, label: `${each.label} (${data.duplicates.length})` } : each))}
            value={tab}
            onChange={(next) => {
              setTab(next);
              setSaid(null);
              action.clear();
            }}
          />
          {said && <Notice>{said}</Notice>}
          {action.error && <Notice kind="error">{action.error}</Notice>}
          {tab === "templates" && <Templates data={data} busy={action.busy} does={does} />}
          {tab === "settings" && <Settings key={data.settings.map((each) => each.value).join()} settings={data.settings} busy={action.busy} does={does} />}
          {tab === "duplicates" && <Duplicates duplicates={data.duplicates} busy={action.busy} does={does} />}
          {tab === "data" && <Data data={data} busy={action.busy} does={does} />}
          {tab === "log" && <Log />}
        </>
      )}
    </Page>
  );
}

function Templates({ data, busy, does }: { data: Admin; busy: boolean; does: Does }) {
  const [kind, setKind] = useState(data.templates[0].kind);
  const template = data.templates.find((each) => each.kind === kind)!;
  return <TemplateForm key={`${kind}:${template.subject}:${template.body.length}`} template={template} data={data} busy={busy} does={does} onKind={setKind} />;
}
function TemplateForm({ template, data, busy, does, onKind }: { template: Template; data: Admin; busy: boolean; does: Does; onKind: (kind: string) => void }) {
  const [subject, setSubject] = useState(template.subject);
  const [body, setBody] = useState(template.body);
  const at = `/api/admin/templates/${template.kind}`;
  return (
    <Section>
      <Select label="Template" value={template.kind} onChange={onKind} options={data.templates.map((each) => ({ value: each.kind, label: each.changed ? `${each.label} (changed)` : each.label }))} />
      <div className="wide-fields">
        <Field label="Subject" value={subject} onChange={setSubject} maxLength={200} />
        <TextArea label="Email" value={body} onChange={setBody} rows={14} maxLength={4000} />
      </div>
      <p className="quiet">
        Fields the app fills in: {data.templateFields.map((name) => `{{${name}}}`).join(", ")}.
        {template.needs ? ` This template must keep {{${template.needs}}}.` : ""} The thread's reference code is added to every email; it is how a reply is matched to its thread.
      </p>
      <div className="actions">
        <Button disabled={busy} onClick={() => does(async () => (await call("PUT", at, { subject, body }), `The ${template.label.toLowerCase()} template was saved. Emails drafted from now on use it.`))}>
          Save
        </Button>
        {template.changed && (
          <Button kind="secondary" disabled={busy} onClick={() => does(async () => (await call("PUT", at, { reset: true }), "The original template was put back."))}>
            Put back the original
          </Button>
        )}
      </div>
    </Section>
  );
}

function Settings({ settings, busy, does }: { settings: Setting[]; busy: boolean; does: Does }) {
  const [values, setValues] = useState<Record<string, string>>(() => Object.fromEntries(settings.map((each) => [each.name, String(each.value)])));
  const changed = settings.filter((each) => values[each.name] !== String(each.value));
  return (
    <Section>
      <div className="settings">
        {settings.map((each) => (
          <Field
            key={each.name}
            label={each.label}
            type="number"
            inputMode={each.whole ? "numeric" : "decimal"}
            min={each.least}
            max={each.most}
            step={each.whole ? 1 : 0.05}
            value={values[each.name]}
            onChange={(value) => setValues({ ...values, [each.name]: value })}
            note={`${each.least} to ${each.most}. Usually ${each.usual}.`}
          />
        ))}
      </div>
      <div className="actions">
        <Button
          disabled={busy || changed.length === 0}
          onClick={() =>
            does(async () => {
              await call("PUT", "/api/admin/settings", Object.fromEntries(changed.map((each) => [each.name, Number(values[each.name])])));
              return `${count(changed.length, "setting")} saved.`;
            })
          }
        >
          Save
        </Button>
        {settings.some((each) => each.value !== each.usual) && (
          <Button
            kind="secondary"
            disabled={busy}
            onClick={() => does(async () => (await call("PUT", "/api/admin/settings", Object.fromEntries(settings.filter((each) => each.value !== each.usual).map((each) => [each.name, null]))), "The usual settings were put back."))}
          >
            Put back the usual values
          </Button>
        )}
      </div>
    </Section>
  );
}

function Duplicates({ duplicates, busy, does }: { duplicates: Duplicate[]; busy: boolean; does: Does }) {
  if (duplicates.length === 0)
    return (
      <Empty title="No possible duplicates">
        <p>When a candidate is added with an address, or a name and role, that is already on record, nobody is added and the case is held here for you to decide.</p>
      </Empty>
    );
  return (
    <Section>
      <ul className="people">
        {duplicates.map((each) => (
          <li key={each.id}>
            <div>
              <strong>{each.held.name}</strong>
              <small>
                {each.held.email} · {each.held.role}
              </small>
            </div>
            <div className="people-note">
              {each.reason === "same_email" ? "Same address as" : "Same name and role as"} {each.existing ? `${each.existing.name} (${each.existing.email})` : "a candidate since deleted"}
              <br />
              <span className="quiet">Held {when(each.createdAt)}</span>
            </div>
            <div className="actions">
              <Button disabled={busy} onClick={() => does(async () => (await call("POST", `/api/admin/duplicates/${each.id}`, { decision: "same" }), "Kept as one person. A new address was added to the record already there."))}>
                Same person
              </Button>
              <Button kind="secondary" disabled={busy} onClick={() => does(async () => (await call("POST", `/api/admin/duplicates/${each.id}`, { decision: "different" }), `${each.held.name} was added as a separate candidate.`))}>
                Different people
              </Button>
            </div>
          </li>
        ))}
      </ul>
    </Section>
  );
}

function Data({ data, busy, does }: { data: Admin; busy: boolean; does: Does }) {
  const people = useLoad<{ candidates: { id: string; name: string; email: string }[] }>("/api/candidates");
  const [candidate, setCandidate] = useState("");
  const [asking, setAsking] = useState(false);
  const chosen = people.data?.candidates.find((each) => each.id === candidate);
  const empty = data.counts.candidates + data.counts.interviewers === 0;
  return (
    <>
      <Section title="Who can do what">
        <p>
          Permissions are given on Slice OS, in this app's Settings there: seeing the pipeline, reviewing and approving, running the scheduling helper from an AI, and managing this
          screen. The app's owners and editors hold all four. Removing a permission there takes effect on the person's next request.
        </p>
      </Section>
      <Section title="Sample data">
        <p>
          Three invented candidates and two invented interviewers at example.com, for trying the whole flow. {data.samples > 0 ? "Sample people are loaded now." : "They can be loaded only while the app holds nobody."}
        </p>
        <div className="actions">
          {data.samples > 0 ? (
            <Button kind="secondary" disabled={busy} onClick={() => does(async () => (await call("DELETE", "/api/admin/samples"), "The sample people and everything linked to them were removed."))}>
              Remove the sample people
            </Button>
          ) : (
            <Button kind="secondary" disabled={busy || !empty} onClick={() => does(async () => (await call("POST", "/api/admin/samples"), "Sample people loaded. Open the pipeline to see them."))}>
              Load sample people
            </Button>
          )}
        </div>
      </Section>
      <Section title="Delete a candidate">
        <p>
          Deletes the candidate and everything linked to them: threads, what was understood from their replies, the phrases kept, offers, bookings and drafts. The log keeps its lines,
          which hold no names. This cannot be undone. The app holds {count(data.counts.candidates, "candidate")} and {count(data.counts.threads, "thread")}.
        </p>
        <Select
          label="Candidate"
          value={candidate}
          onChange={setCandidate}
          options={[{ value: "", label: "Choose a candidate" }, ...(people.data?.candidates ?? []).map((each) => ({ value: each.id, label: `${each.name} (${each.email})` }))]}
        />
        <div className="actions">
          <Button kind="secondary" disabled={!chosen} onClick={() => setAsking(true)}>
            Delete this candidate
          </Button>
        </div>
      </Section>
      <Dialog open={asking && Boolean(chosen)} title={`Delete ${chosen?.name ?? ""}?`} onClose={() => setAsking(false)}>
        <p>Everything the app holds about {chosen?.name} is deleted and cannot be brought back. Emails already in an inbox are not touched.</p>
        <div className="actions">
          <Button
            disabled={busy}
            onClick={() => {
              const name = chosen!.name;
              setAsking(false);
              setCandidate("");
              return does(async () => {
                await call("DELETE", `/api/candidates/${candidate}`);
                void people.reload();
                return `${name} and everything linked to them was deleted.`;
              });
            }}
          >
            Delete everything
          </Button>
          <Button kind="secondary" onClick={() => setAsking(false)}>
            Keep them
          </Button>
        </div>
      </Dialog>
    </>
  );
}

interface Line {
  at: string;
  by: string;
  action: string;
  threadId: string | null;
}
function Log() {
  const [lines, setLines] = useState<Line[] | null>(null);
  const [more, setMore] = useState(false);
  const first = useLoad<{ lines: Line[]; more: boolean }>("/api/admin/log");
  const action = useAction();
  const shown = lines ?? first.data?.lines ?? [];
  const hasMore = lines ? more : (first.data?.more ?? false);
  return (
    <Section>
      <Waiting of={first} what="the log" />
      <p className="quiet">Every change, newest first. The log is permanent and holds who did what and when, never a candidate's name or words.</p>
      {first.data && shown.length === 0 && <p className="quiet">Nothing has happened yet.</p>}
      <ol className="log">
        {shown.map((line, index) => (
          <li key={index}>
            <span>{ACTIONS[line.action] ?? plain(line.action)}</span>
            <small>
              {line.by} · {when(line.at)}
              {line.threadId && (
                <>
                  {" · "}
                  <Link to={threadAt(line.threadId)}>thread</Link>
                </>
              )}
            </small>
          </li>
        ))}
      </ol>
      {action.error && <Notice kind="error">{action.error}</Notice>}
      {hasMore && (
        <Button
          kind="secondary"
          disabled={action.busy}
          onClick={() =>
            action.run(async () => {
              const next = await call<{ lines: Line[]; more: boolean }>("GET", `/api/admin/log?before=${encodeURIComponent(shown[shown.length - 1].at)}`);
              setLines([...shown, ...next.lines]);
              setMore(next.more);
            })
          }
        >
          Show earlier entries
        </Button>
      )}
    </Section>
  );
}
