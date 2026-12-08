// The app as Slice OS takes it: its files pass Slice OS's rules, app.json declares exactly the
// powers and tools the server code has, the server builds to one file that answers every tool
// and route, and every address a screen calls is one the server answers.
import assert from "node:assert/strict";
import { mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { pathToFileURL } from "node:url";
import { APP_DIR, SERVER_FILE, buildApp, compileServer, findProblems, readAppFiles } from "../scripts/app-files.mjs";
import { LocalDatabase } from "../scripts/local-db.ts";
import { withDeclarations } from "../scripts/write-about.mjs";
import { TOOLS } from "../server/tools.ts";

const files = await readAppFiles();

// A stand-in for the server side of Slice OS's kit: `serve` hands back what it was given, so the
// tools and routes can be called directly, and `refuse` makes the error Slice OS turns into an answer.
const KIT = `var __slice = {
  serve: (app) => app,
  refuse: (status, message) => Object.assign(new Error(message), { status }),
};
`;
/** The app's server code, built the way Slice OS builds it, as what it gave to serve(). */
async function served() {
  const folder = await mkdtemp(join(tmpdir(), "scheduling-"));
  try {
    const at = join(folder, "worker.mjs");
    await writeFile(at, compileServer(files.find((file) => file.path === SERVER_FILE).body.toString("utf8"), KIT));
    return (await import(pathToFileURL(at).href)).default;
  } finally {
    await rm(folder, { recursive: true, force: true });
  }
}
const OWNER = { id: "m_owner", name: "Riley Owner", manager: true, powers: [] };

test("Slice OS would accept the app's files, and every screen builds", () => {
  assert.deepEqual(findProblems(files), []);
  const built = buildApp(files).map((file) => file.path);
  for (const screen of ["home", "review", "thread", "follow-ups", "panel", "admin", "demo"]) assert.ok(built.includes(`screens/${screen}.tsx`), screen);
  assert.ok(!built.includes(SERVER_FILE), "the server code is never served to a browser");
});

test("app.json declares the powers and tools the server code has (npm run about writes them)", async () => {
  const about = JSON.parse(await readFile(join(APP_DIR, "app.json"), "utf8"));
  assert.deepEqual(about, JSON.parse(JSON.stringify(withDeclarations(about))));
  for (const section of about.sections) assert.ok(files.some((file) => file.path === `screens/${section.screen}.tsx`), section.screen);
});

test("the one-file server answers every declared tool, and no others", async () => {
  const app = await served();
  assert.deepEqual(Object.keys(app.tools).sort(), TOOLS.map((tool) => tool.name).sort());
  for (const [address, run] of Object.entries(app.api)) {
    assert.match(address, /^(GET|POST|PUT|PATCH|DELETE) \/api\/[a-z:/-]+$/);
    assert.equal(typeof run, "function");
  }
});

test("built as Slice OS builds it, the server answers a member and refuses a stranger in plain words", async () => {
  const app = await served();
  const db = new LocalDatabase();
  const asked = { db, url: new URL("https://scheduling.example.com/api/pipeline"), params: {}, body: null };
  assert.deepEqual((await app.api["GET /api/me"]({ ...asked, me: OWNER })).can, { read: true, review: true, run: true, admin: true });
  assert.equal((await app.api["GET /api/pipeline"]({ ...asked, me: OWNER })).total, 0);
  const due = await app.tools.scheduling_due({}, { me: OWNER, db });
  assert.deepEqual(due.threads, []);
  // Somebody with none of the app's powers, and nobody at all.
  const stranger = { id: "m_nobody", name: "Noel Nobody", manager: false, powers: [] };
  await assert.rejects(app.tools.scheduling_due({}, { me: stranger, db }), (error) => error.status === 403 && /permission/.test(error.message));
  await assert.rejects(app.api["GET /api/queue"]({ ...asked, me: { ...stranger, id: "" } }), (error) => error.status === 401);
});

test("every address a screen calls is one the server answers", async () => {
  const app = await served();
  const routes = Object.keys(app.api).map((address) => address.split(" ")[1].split("/"));
  const sources = (await readdir(APP_DIR, { recursive: true })).filter((path) => /\.tsx?$/.test(path));
  let found = 0;
  for (const path of sources) {
    const text = await readFile(join(APP_DIR, path), "utf8");
    // Each "/api/…" written in a screen, whole or as the start of a longer address.
    for (const [, written] of text.matchAll(/["`](\/api\/[^"`?]*)/g)) {
      found++;
      const parts = written
        .replace(/\$\{[^}]*\}/g, ":x")
        .replace(/\/$/, "")
        .split("/");
      const answered = routes.some((route) => route.length >= parts.length && parts.every((part, at) => part === route[at] || route[at].startsWith(":")));
      assert.ok(answered, `${path} calls ${written}, which the server does not answer`);
    }
  }
  assert.ok(found >= 20, `only ${found} addresses were found, so the check is not reading the screens`);
});
