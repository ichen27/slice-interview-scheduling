// A local stand-in for the app's address at Slice OS. It builds app/ the way Slice OS does and
// serves it with the same browser rules; runs the app's real server code, built as Slice OS
// builds it, against a local SQLite database; answers /__slice/me with a made-up member; and
// serves Slice OS's kit (React, the kit's components and its look, and the server side) from a
// copy fetched once from the public Slice OS repository into .kit/.
//
// Usage: npm run dev [-- --port 4176] [--as owner|coordinator|helper|reader|admin|nobody]
//                       [--fresh] [--refresh-kit] [--host 127.0.0.1]
// The database is kept in .dev/scheduling.sqlite; --fresh starts it empty.
import { createHash } from "node:crypto";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";
import { KIT, ROOT, SERVER_FILE, buildApp, compileServer, readAppFiles } from "./app-files.mjs";
import { LocalDatabase } from "./local-db.ts";

const { values } = parseArgs({
  options: {
    port: { type: "string", default: "4176" },
    // Who the made-up member is, to try the app with and without each power.
    as: { type: "string", default: "owner" },
    // Start with an empty database.
    fresh: { type: "boolean", default: false },
    // Fetch the kit again, after Slice OS's look has changed.
    "refresh-kit": { type: "boolean", default: false },
    // The address to listen on. Only this computer, unless told otherwise.
    host: { type: "string", default: "127.0.0.1" },
  },
});

// Invented members, one per kind of access. Nobody here is a real person.
const MEMBERS = {
  owner: { id: "member-owner", name: "Riley Owner", manager: true, powers: [] },
  coordinator: { id: "member-coordinator", name: "Casey Coordinator", manager: false, powers: ["read", "review"] },
  helper: { id: "member-helper", name: "Harper Helper", manager: false, powers: ["run"] },
  reader: { id: "member-reader", name: "Robin Reader", manager: false, powers: ["read"] },
  admin: { id: "member-admin", name: "Avery Admin", manager: false, powers: ["read", "admin"] },
  nobody: { id: "member-nobody", name: "Noel Nobody", manager: false, powers: [] },
};
const member = MEMBERS[values.as];
if (!member) {
  console.error(`--as is one of: ${Object.keys(MEMBERS).join(", ")}.`);
  process.exit(1);
}

// Where Slice OS keeps the files it answers under /__slice/kit/1/ at every app's address.
const SOURCE = "https://raw.githubusercontent.com/sliceconsultingsu/slice-launcher/main/platform/public";
const KIT_FILES = {
  "react.js": ["slice-kit/1/react.js", "text/javascript; charset=utf-8"],
  "kit.js": ["slice-kit/1/kit.js", "text/javascript; charset=utf-8"],
  "kit.css": ["slice-kit/1/kit.css", "text/css; charset=utf-8"],
  "dm-sans-latin-wght-normal.woff2": ["fonts/dm-sans/dm-sans-latin-wght-normal.woff2", "font/woff2"],
  "dm-sans-latin-ext-wght-normal.woff2": ["fonts/dm-sans/dm-sans-latin-ext-wght-normal.woff2", "font/woff2"],
};
const KIT_DIR = join(ROOT, ".kit");

async function kitFile(name) {
  const kept = join(KIT_DIR, name);
  if (!values["refresh-kit"]) {
    const have = await readFile(kept).catch(() => null);
    if (have) return have;
  }
  const response = await fetch(`${SOURCE}/${KIT_FILES[name][0]}`);
  if (!response.ok) throw new Error(`Could not fetch Slice OS's ${name} (${response.status}).`);
  const body = Buffer.from(await response.arrayBuffer());
  await mkdir(KIT_DIR, { recursive: true });
  await writeFile(kept, body);
  return body;
}
/** The server side of Slice OS's kit, as the text Slice OS puts before an app's server code. */
async function serverKit() {
  const kept = join(KIT_DIR, "server-kit.js");
  if (!values["refresh-kit"]) {
    const have = await readFile(kept, "utf8").catch(() => null);
    if (have) return have;
  }
  const from = "https://raw.githubusercontent.com/sliceconsultingsu/slice-launcher/main/platform/src/app-shape/server/built.ts";
  const response = await fetch(from);
  if (!response.ok) throw new Error(`Could not fetch Slice OS's server kit (${response.status}).`);
  // The file is one line of TypeScript: export const SERVER_KIT = "…";
  const written = /export const SERVER_KIT = (".*");\s*$/s.exec(await response.text());
  if (!written) throw new Error("Slice OS's server kit is not in the form this script reads.");
  const text = JSON.parse(written[1]);
  await mkdir(KIT_DIR, { recursive: true });
  await writeFile(kept, text);
  return text;
}
// Fetched before listening, so a missing network is said once, here, and not on a blank page.
for (const name of Object.keys(KIT_FILES)) await kitFile(name);
const SERVER_KIT = await serverKit();
values["refresh-kit"] = false;

const APP_ID = JSON.parse(await readFile(join(ROOT, "slice.json"), "utf8")).id;
const DEV_DIR = join(ROOT, ".dev");
if (values.fresh) await rm(DEV_DIR, { recursive: true, force: true });
await mkdir(DEV_DIR, { recursive: true });
const DB = new LocalDatabase(join(DEV_DIR, "scheduling.sqlite"));

// The app's server code as a module, built again whenever it changes.
let worker = { hash: "", module: null };
async function serverCode(files) {
  const text = files.find((file) => file.path === SERVER_FILE).body.toString("utf8");
  const hash = createHash("sha256").update(text).digest("hex").slice(0, 16);
  if (worker.hash !== hash) {
    const at = join(DEV_DIR, `worker-${hash}.mjs`);
    await writeFile(at, compileServer(text, SERVER_KIT));
    worker = { hash, module: (await import(pathToFileURL(at).href)).default };
  }
  return worker.module;
}

// Copied from Slice OS (platform/src/member-apps/front-door.ts, APP_POLICY).
const POLICY = [
  "default-src 'self'",
  "script-src 'self' 'unsafe-inline'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob:",
  "font-src 'self' data:",
  "media-src 'self' data: blob:",
  "connect-src 'self'",
  "object-src 'none'",
  "base-uri 'none'",
  "form-action 'self'",
  "frame-ancestors 'none'",
].join("; ");

/** One request to the app's server code, sent the way Slice OS sends it: who is asking, in headers. */
async function ask(request, url, files) {
  const chunks = [];
  for await (const chunk of request) chunks.push(chunk);
  const headers = new Headers({
    "X-Slice-Member-Id": member.id,
    "X-Slice-Member-Name": encodeURIComponent(member.name),
    "X-Slice-Manager": String(member.manager),
    "X-Slice-Powers": member.powers.join(","),
  });
  if (request.headers["content-type"]) headers.set("Content-Type", request.headers["content-type"]);
  const asked = new Request(url, {
    method: request.method,
    headers,
    body: request.method === "GET" || request.method === "HEAD" || chunks.length === 0 ? undefined : Buffer.concat(chunks),
  });
  return (await serverCode(files)).fetch(asked, { DB });
}

const server = createServer(async (request, response) => {
  const send = (status, type, body) => {
    response.writeHead(status, {
      "Content-Type": type,
      "Content-Security-Policy": POLICY,
      "X-Content-Type-Options": "nosniff",
      "Cache-Control": "no-store",
    });
    response.end(body);
  };
  const url = new URL(request.url, `http://127.0.0.1:${values.port}`);
  const path = url.pathname;
  try {
    if (path === "/__slice/me")
      return send(200, "application/json", JSON.stringify({ ...member, preview: false, app: { id: APP_ID, name: "Interview Scheduling" }, slice: "https://sliceos.app" }));
    // Slice OS adds this script to every page to count time in apps; here it does nothing.
    if (path === "/__slice/seen.js") return send(200, "text/javascript; charset=utf-8", "");
    if (path === "/__slice/count") return send(200, "application/json", "{}");
    if (path.startsWith(KIT + "/")) {
      const name = path.slice(KIT.length + 1);
      if (!Object.hasOwn(KIT_FILES, name)) return send(404, "text/plain; charset=utf-8", "Not found");
      return send(200, KIT_FILES[name][1], await kitFile(name));
    }
    // Built on every request, so an edit shows on reload.
    const files = await readAppFiles();
    // The app's routes, and its tools as Slice OS calls them for a member's AI.
    if (path.startsWith("/api/") || path.startsWith("/__slice/tools/")) {
      const answer = await ask(request, url, files);
      return send(answer.status, answer.headers.get("Content-Type") ?? "application/json", Buffer.from(await answer.arrayBuffer()));
    }
    const built = buildApp(files);
    const file = built.find((item) => item.path === path.slice(1));
    if (file) return send(200, file.type, file.body);
    // Every other address without a file ending is a screen, which the page works out itself.
    if (!/\.[a-z0-9]+$/i.test(path)) {
      const page = built.find((item) => item.path === "index.html");
      return send(200, page.type, page.body);
    }
    send(404, "text/plain; charset=utf-8", "Not found");
  } catch (error) {
    // What Slice OS would refuse at publishing, shown where the app would be.
    send(500, "text/plain; charset=utf-8", `The app does not build:\n\n${error.message}\n`);
  }
});

server.listen(Number(values.port), values.host, () => {
  console.log(`Interview Scheduling is at http://${values.host}:${values.port}/ as ${member.name} (--as ${values.as}).`);
});
