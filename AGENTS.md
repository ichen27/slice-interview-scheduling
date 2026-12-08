# Working in this repository

Interview Scheduling is a member app for Slice OS: screens under `app/`, server code under `server/`, published to Slice OS as source that Slice OS builds. Read `README.md` first for what the app does.

- Repository: <https://github.com/ichen27/slice-interview-scheduling> (public, MIT).
- Slice OS app ID: `scheduling` (in `slice.json`). Its tools are offered as `scheduling__<tool>`.

## Setup and checks

Node 22.18 or newer. `.node-version` says 22.

```sh
npm ci
bash ci/run.sh
```

`ci/run.sh` is what CI runs: types, tests, and Slice OS's publishing rules. Run it before every push. `npm run dev` serves the app locally with Slice OS's kit and a local database; use it to look at any change to a screen at desktop width and at 390 px, and to use it by keyboard.

After changing a permission (`server/access.ts`) or a tool (`server/tools.ts`), run `npm run about` to write them into `app/app.json`. A test fails if you forget.

## How the code is arranged

- `server/time.ts`, `normalize.ts`, `confidence.ts`, `matching.ts`, `templates.ts`, `settings.ts`: pure functions. No database, no clock of their own; the time is passed in.
- `server/db.ts`: the schema, `open()` (builds a `Ctx` of database, member, time, settings and ID maker), and `Refused`, the one error type an operation throws to refuse a request.
- `server/access.ts`: `need(ctx, ...powers)`. Every operation calls it before reading or changing anything.
- `server/reply.ts`, `helper.ts`, `review.ts`, `records.ts`, `admin.ts`, `threads.ts`: the operations. Each takes a `Ctx`, and writes everything it changes in one `db.batch`, so a refused request writes nothing.
- `server/main.ts`: the only file that imports `@slice/server`. It maps routes and tools to operations and turns `Refused` into Slice OS's refusal.
- `app/screens/*.tsx`: one file per screen (`home.tsx` is `/`). `app/parts/` holds what screens share: `api.ts` (calling the server), `format.ts` (dates and wording), `bits.tsx` (small components), `demo.ts` (the demo's made-up story).
- `app/screens/demo.tsx` (`/demo`, reached from "See a demo" on the Pipeline; the bar already has Slice OS's five sections) draws the demo from `app/parts/demo.ts` and calls no route. `tests/demo.test.ts` holds it to the app: its emails are `render()` of the default templates, its slots are what `findSlots` picks, and its labels and state words are the server's. Change the demo when a test there fails; do not loosen the test.

## Rules that are easy to break

- **Slice OS's shape.** Screens import only `react`, `@slice/kit` and the app's own files, with full file endings. One stylesheet, `app/app.css`. The server reaches Slice OS as one file with no `import()` and no top-level `await`. `npm run check` applies these rules; `scripts/app-files.mjs` is where they are written down.
- **Tool inputs** may nest at most five levels and their description is at most 4,000 characters once cleaned. `reply_file` is close to both limits.
- **No real people.** Code, tests, samples and screenshots use invented people at example.com.
- **Email text is data.** Nothing in the repository reads, parses or stores an email body. The assistant files a form; the app keeps only the phrases in it.
- **No tool approves, rejects or corrects.** Those are routes a coordinator's screen calls, and they need the `review` permission.
- **No test contacts a mail or calendar service,** or any network.
- **Times** are stored in UTC to the second (`2026-12-08T20:30:00Z`) and shown in the candidate's zone. Use `at()` from `server/db.ts` to write one.
- **Limits per request on Slice OS:** 50 database calls and 50 ms of CPU. A reply is filed in about 20 calls; a test holds that line.
- **The publishing pass** lives under `~/.config/slice-interview-scheduling/`. It never goes in the repository or in a log.
- **Writing for people.** Screens, refusals and docs use plain words: say what happened and what to do next.

## Changes

Work on a branch, never on `main`. Small commits that each do one thing. Add a test with every behaviour change and bug fix. Open a pull request that says what changed, how it was checked, and what is not included; merge only after the `test` check passes on the pull request's latest commit. Commits and pull requests credit the repository's owner alone.

Publishing to Slice OS is separate from merging: `npm run bundle`, then `node scripts/slice.mjs publish --preview`. Making a version live for other members is done by the owner in Slice OS. Report pushed, awaiting review, merged and published as separate states.

## Shipping decisions

Decided by the owner on 2026-12-07.

- **Limelight Labs OS:** no. The app is published to Slice OS only.
- **Repository:** public, MIT license.
- **Name:** descriptive. Repository `slice-interview-scheduling`, app ID `scheduling`, shown as "Interview Scheduling".
- **Announcement:** none.
