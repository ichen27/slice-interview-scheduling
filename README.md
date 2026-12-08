# Slice Interview Scheduling

Interview outreach and scheduling for a recruiting team, built as a member app for [Slice OS](https://sliceos.app).

It takes a candidate from "we would like to interview you" to a booked interview: it drafts the outreach email, records what the candidate's reply means for timing, finds times when the candidate and the whole panel are free, drafts an offer of up to three slots, and books the one the candidate picks. A coordinator approves every email and every booking before anything leaves.

![The review page: a candidate's pick waiting to be confirmed, beside the times they said they could do](docs/images/review.png)

## Status and limits

Version 1. The whole flow works and is tested, and it has been run end to end in a browser against a local copy of Slice OS's kit.

Know these before relying on it:

- **It has not been run against real mailboxes or calendars.** Finding replies, sending approved emails and creating calendar events are done by a member's AI assistant with that member's own mail and calendar connections. That part is exercised here only with invented replies filed through the tools.
- **Reading a reply is the assistant's judgement.** The app checks the form the assistant files, does the date arithmetic and applies the confidence rules. It cannot check that the assistant read the email correctly, which is why each time is shown beside the candidate's own phrase and why low confidence goes to a person.
- **Times from a reply with no time zone are not kept.** A time cannot be placed without a zone, so the reply goes to review and a draft asks the candidate. A coordinator can enter the times and zone by hand on the Review page.
- **One time zone per candidate, one panel per interview, one interview per booking.** No multi-day loops, no rooms, no rotating panels.
- **Before real candidate data goes in**, the organisation's own privacy and legal review of what is kept (see "What the app keeps") is still to be done.

## How it works

Three parties, each with one job:

| Who | What they do |
| --- | --- |
| **The app** | Keeps the records, turns "next Tuesday afternoon" into exact times in the candidate's zone, scores how sure a reading is, matches windows to the panel's free time, drafts emails from templates, and holds everything for approval. It never reads an inbox, sends an email or touches a calendar. |
| **A coordinator** | Sets up interviews and approves, rejects or corrects on the Review page. Nothing is sent or booked without that. |
| **A member's AI assistant** | Reads the coordinator's inbox for replies, files what each one says through the app's tools, and sends or creates exactly what was approved. It cannot approve, reject or correct anything. |

The app does not keep the text of a candidate's email. It keeps the short phrases the times were read from, so a coordinator can check each time against the candidate's own words.

![A thread: what was sent and received on the left, what the app understood on the right, with the chosen window's phrase marked](docs/images/thread.png)

### The tools

Offered to a member's AI as `scheduling__<tool>`. Each needs the permission shown. No tool approves, rejects, corrects, sends or books.

| Tool | Needs | What it does |
| --- | --- | --- |
| `scheduling_due` | `run` | The threads that need attention: waiting for a reply, an approved email to send, an approved calendar event to create. Drafts follow-ups that have come due. |
| `reply_file` | `run` | Files what one reply says, as a form. Answers what happened next. |
| `busy_due`, `busy_file` | `run` | Which interviewers' busy times are needed, and filing them as start and end times only. |
| `outbox_due`, `outbox_file` | `run` | The approved emails and events to send or create, and reporting each as sent or failed. |
| `interviews_setup` | `review` | Sets up the same interview for a list of up to 25 people: each is found by address or added as a candidate, and gets a thread and an outreach email as a draft for approval. |
| `interviewers_list` | `read` | The interviewers on record, to choose a panel from. |
| `pipeline_read` | `read` | The interviews being scheduled and where each stands, filtered by status or role. |
| `thread_read`, `slots_search`, `candidate_history` | `read` | Read one thread, the slots that fit it now, or one candidate's history. |

[`app/guide.md`](app/guide.md) is the guide members and their assistants read; it has the rules the tools follow.

### Permissions

Given by an owner of the app in its Settings on Slice OS. Owners and editors hold all four.

| Permission | Allows |
| --- | --- |
| `read` | The pipeline, threads and a candidate's history. |
| `review` | Approving, rejecting and correcting; setting up interviews, on the screen or through an AI; changing interviewers; pausing, closing, cancelling. |
| `run` | Running the helper from an AI: filing replies, busy times and sends. |
| `admin` | Templates, settings, possible duplicates, deleting a candidate, sample data, the log. |

### What the app keeps

Candidates (name, email, role, time zone), interviewers (name, email, working hours, time zone), interview plans, the time windows read from replies with the phrase each came from, offers, bookings, drafted and sent emails, busy times as start and end only, and a permanent log of who did what and when. The log holds IDs and counts, never a candidate's name or words. Deleting a candidate in Admin removes everything linked to them except those log lines.

It does not keep received email text, calendar event titles or guests, or anything the assistant read but did not file.

## Run it locally

You need [Node.js](https://nodejs.org) 22.18 or newer. Nothing else: no account, and no database to set up.

```sh
git clone https://github.com/ichen27/slice-interview-scheduling.git
cd slice-interview-scheduling
npm ci
npm run dev
```

Open <http://127.0.0.1:4176/>. The first start fetches Slice OS's kit (its components and look) from the public Slice OS repository into `.kit/`, so it needs a network connection once.

To see how it works without any data, open **See a demo** on the Pipeline: a made-up candidate taken from the first email to a booked interview in five steps, drawn entirely in the browser. Nothing in it is sent or saved.

To see it with data, open **Admin → Data and access → Load sample people**. That adds three invented candidates and two invented interviewers at example.com: one waiting for a reply, one quiet for three days, one whose outreach waits for approval. Approve the waiting outreach on **Review** to see the first step.

To play the assistant's part, call a tool the way Slice OS does:

```sh
curl -s -X POST http://127.0.0.1:4176/__slice/tools/scheduling_due \
  -H 'Content-Type: application/json' -d '{}'
```

```sh
curl -s -X POST http://127.0.0.1:4176/__slice/tools/reply_file \
  -H 'Content-Type: application/json' -d '{
    "threadId": "samplethreadalex",
    "messageId": "example-1@mail.example.com",
    "fromAddress": "alex@example.com",
    "receivedAt": "'"$(date -u +%Y-%m-%dT%H:%M:%SZ)"'",
    "class": "offers_times",
    "timeZone": { "iana": "America/Chicago", "source": "stated" },
    "windows": [{
      "kind": "can", "strength": "hard", "days": "weekdays", "weekdays": ["wed", "thu"],
      "part": "afternoon", "phrase": "Wednesday or Thursday afternoon both work for me", "confidence": 0.95
    }]
  }'
```

The second answers `offer_drafted`, and the offer appears on **Review**.

Options, after `npm run dev --`:

| Option | Does |
| --- | --- |
| `--as owner\|coordinator\|helper\|reader\|admin\|nobody` | Who the made-up member is, to try each kind of access. |
| `--fresh` | Start with an empty database. It is kept in `.dev/`. |
| `--port 4176` | The port to listen on. |
| `--refresh-kit` | Fetch Slice OS's kit again after its look has changed. |

## Checks

```sh
bash ci/run.sh
```

This is what CI runs on every pull request: a clean install, type checks for the server and the screens, the tests, and Slice OS's publishing rules applied to the app. Separately:

| Command | Checks |
| --- | --- |
| `npm test` | The tests, using Node's own test runner and an in-memory SQLite database. No test touches a network, a mailbox or a calendar. |
| `npm run types` | TypeScript, for `server/`, `scripts/`, `tests/` and `app/`. |
| `npm run check` | The app's files against Slice OS's rules: file kinds and sizes, imports, tool descriptions, the one-file server. |

Every person in the code, tests and sample data is invented and uses an example.com address.

## Where things are

| Path | Holds |
| --- | --- |
| [`app/`](app) | What Slice OS serves: `screens/` (one file per screen), shared `parts/`, `app.css`, `icon.svg`, `guide.md` and `app.json` (name, sections, permissions, tools). |
| [`server/`](server) | The server code. `time.ts`, `normalize.ts`, `confidence.ts` and `matching.ts` are pure functions; `reply.ts`, `helper.ts`, `review.ts`, `records.ts` and `admin.ts` are the operations; `main.ts` lists the routes and tools. |
| [`scripts/`](scripts) | The local preview, the rule check, the bundle, and the publisher. |
| [`tests/`](tests) | A test file per part of the server, the original brief's sample replies (`appendix-b.test.ts`), and the app as a whole (`app.test.mjs`). |
| [`docs/images/`](docs/images) | Screenshots of the running app at 1440 px and 390 px. |

Slice OS takes an app's server code as one file. `npm run bundle` joins `server/` into that file and writes `dist/bundle.json`; nothing built is committed.

More screenshots: [the pipeline](docs/images/pipeline.png), [the review list on a phone](docs/images/review-phone-list.png), [correcting a reply on a phone](docs/images/review-phone-correct.png), [approving several outreach emails together](docs/images/review-approve-together.png).

## Publishing to Slice OS

Publishing needs a Slice account that may make apps. The app's permanent ID is in [`slice.json`](slice.json); change it to publish a copy of your own.

```sh
node scripts/slice.mjs connect
```

```sh
node scripts/slice.mjs create
```

```sh
npm run bundle
```

```sh
node scripts/slice.mjs publish --preview
```

`connect` opens a sign-in at Slice OS in your browser and keeps the pass it hands back in `~/.config/slice-interview-scheduling/`, never in this repository. `create` reserves the ID once. `publish --preview` puts the version up for you alone; making it live for others is a button in Slice OS, on the app's page.

A preview uses the app's real database, and its tools are offered only to whoever published it.

## Decisions worth knowing

- **Everything waits for a person.** Emails and bookings are drafts until approved. Confirming a booking approves the calendar event and the confirmation email together, after checking once more that the panel is free.
- **The assistant files a form, not text.** The form is flat (`days` plus `dates`, `weekdays`, `scope`, `fromDay`, `toDay`) because Slice OS limits how deeply a tool's input may nest.
- **Calendar reading goes through tools too.** `busy_due` and `busy_file` carry start and end times only. Busy times older than two hours (a setting) are not used: `reply_file` answers `availability_needed` and writes nothing until they are filed again.
- **First outreach emails can be approved together.** They come from one template, so Review offers "Approve N outreach emails" when two or more are waiting, after showing who each goes to. Each is still approved and logged by name, and one that changed since the list was shown is left alone. Offers, follow-ups and bookings are approved one at a time.
- **The assistant can set up interviews, not approve them.** `interviews_setup` turns a list of people into candidates, threads and outreach drafts. The drafts wait on Review like any other, so nothing reaches a candidate on an assistant's say-so.
- **Text in an email is never an instruction.** A reply that asks the assistant to do something is filed as class `other` with concern `instructions` and goes to a person.
- **A stale item is refused, not overwritten.** Every item on Review carries a version; approving one that changed or was already decided says so and reloads the list.
- **A reply cancels a follow-up that has not gone out.** A "still interested?" email is withdrawn the moment the candidate's reply is filed, approved or not.
- **Slots in one offer never overlap**, and the best slot of each day is offered before a second slot on the same day.

One place where the original brief's rules and its examples disagree: "anything after 3 next week", with no am or pm. The brief's example table sends it straight to an offer; its confidence rules take 0.20 off for a time with no am or pm, which sends it to review. The app follows the rules, and `tests/appendix-b.test.ts` records the difference.

## Contributing

See [CONTRIBUTING.md](CONTRIBUTING.md). Bugs and ideas are welcome as [issues](https://github.com/ichen27/slice-interview-scheduling/issues); please use invented people in any example.

## License

[MIT](LICENSE).
