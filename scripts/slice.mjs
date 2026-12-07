// Connects this computer to Slice OS as you, and publishes the app through the same
// tools a member's AI uses (slice_app_create, slice_app_publish). See README.md, "Publishing".
//
//   node scripts/slice.mjs connect [--ai-client <client>] [--callback <address>] [--port <port>]
//   node scripts/slice.mjs call <tool> ['<json arguments>']
//   node scripts/slice.mjs create
//   node scripts/slice.mjs publish [--preview]
//
// Signing in happens in your browser, at Slice OS. What this script keeps is the pass
// Slice OS hands back, in a private file under ~/.config/slice-interview-scheduling/. It is
// never written inside this repository. Disconnect it at any time under AI connections on your
// Slice account page.
import { createHash, randomBytes } from "node:crypto";
import { chmod, mkdir, readFile, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { parseArgs } from "node:util";
import { ROOT } from "./app-files.mjs";

const SLICE = process.env.SLICE_URL ?? "https://sliceos.app";
const RESOURCE = SLICE + "/mcp";
const fail = (message) => {
  console.error(message);
  process.exit(1);
};
const { positionals, values } = parseArgs({
  allowPositionals: true,
  options: {
    "ai-client": { type: "string" },
    callback: { type: "string" },
    port: { type: "string", default: "8976" },
    preview: { type: "boolean", default: false },
  },
});
const [command, ...rest] = positionals;
const clients = new Map([["claude", "Claude"], ["chatgpt", "ChatGPT"], ["codex", "Codex"]]);
const selected = values["ai-client"] ?? process.env.SLICE_AI_CLIENT ??
  (process.env.CLAUDECODE === "1" ? "claude" : "terminal");
const profile = selected.trim().toLowerCase();
if (profile !== "terminal" && !clients.has(profile)) {
  fail("Choose --ai-client claude, chatgpt, codex, or terminal.");
}
const family = clients.get(profile);
const clientName = family ? `${family} via Interview Scheduling publisher` : "Interview Scheduling publisher (command line)";
const filename = family ? `connection-${profile}.json` : "connection.json";
const KEPT_AT = join(homedir(), ".config", "slice-interview-scheduling", filename);
const connectCommand = `node scripts/slice.mjs connect --ai-client ${profile}`;

const base64url = (bytes) => bytes.toString("base64url");

async function postForm(url, fields) {
  const response = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded", Accept: "application/json" },
    body: new URLSearchParams(fields),
  });
  const body = await response.json().catch(() => ({}));
  if (!response.ok)
    throw new Error(body.error_description ?? body.error ?? `Slice OS answered ${response.status}.`);
  return body;
}

async function keep(connection) {
  await mkdir(dirname(KEPT_AT), { recursive: true, mode: 0o700 });
  await writeFile(KEPT_AT, JSON.stringify(connection), { mode: 0o600 });
  await chmod(KEPT_AT, 0o600);
}

const withExpiry = (tokens) => ({
  accessToken: tokens.access_token,
  refreshToken: tokens.refresh_token,
  expiresAt: Date.now() + (tokens.expires_in ?? 3600) * 1000,
});

// ---- connect: sign in at Slice OS and keep the pass it returns ----

async function connect({ callback, port }) {
  const returnTo = new URL(callback ?? `http://127.0.0.1:${port}/callback`);
  const registered = await fetch(SLICE + "/oauth/register", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      client_name: clientName,
      redirect_uris: [returnTo.href],
      grant_types: ["authorization_code", "refresh_token"],
      response_types: ["code"],
      token_endpoint_auth_method: "none",
    }),
  });
  const client = await registered.json().catch(() => ({}));
  if (!registered.ok || !client.client_id)
    fail("Slice OS refused to register this script: " + (client.error_description ?? registered.status));

  const verifier = base64url(randomBytes(48));
  const state = base64url(randomBytes(24));
  const signIn = new URL(SLICE + "/authorize");
  signIn.search = new URLSearchParams({
    response_type: "code",
    client_id: client.client_id,
    redirect_uri: returnTo.href,
    scope: "slice",
    state,
    code_challenge: base64url(createHash("sha256").update(verifier).digest()),
    code_challenge_method: "S256",
    resource: RESOURCE,
  });

  const page = (response, status, text) => {
    response.writeHead(status, {
      "Content-Type": "text/html; charset=utf-8",
      "Cache-Control": "no-store",
      Connection: "close",
    });
    response.end(
      `<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Interview Scheduling</title><body style="font:16px/1.5 system-ui,sans-serif;max-width:32rem;margin:15vh auto;padding:0 1.5rem;color:#292c30;background:#faf9f6"><h1 style="font-size:1.25rem">${text}</h1><p>You can close this tab.</p>`,
    );
  };

  await new Promise((resolve, reject) => {
    const server = createServer(async (request, response) => {
      const url = new URL(request.url, "http://127.0.0.1");
      if (url.pathname !== returnTo.pathname) return page(response, 404, "Not found");
      const finish = (status, text, error) => {
        // Stop listening once this answer is over, whether the page was delivered or the browser
        // had already gone: the pass is kept by then either way.
        const done = () => {
          server.close();
          server.closeAllConnections();
          error ? reject(error) : resolve();
        };
        if (response.destroyed) return done();
        response.once("close", done);
        page(response, status, text);
      };
      if (url.searchParams.get("state") !== state)
        return page(response, 400, "This sign-in did not start here, so it was ignored.");
      if (url.searchParams.get("error"))
        return finish(200, "Not connected: the sign-in was cancelled.", new Error("The sign-in was cancelled."));
      try {
        const tokens = await postForm(SLICE + "/oauth/token", {
          grant_type: "authorization_code",
          code: url.searchParams.get("code") ?? "",
          redirect_uri: returnTo.href,
          client_id: client.client_id,
          code_verifier: verifier,
          resource: RESOURCE,
        });
        await keep({ slice: SLICE, clientId: client.client_id, ...withExpiry(tokens) });
        finish(200, "Connected to Slice.");
      } catch (error) {
        finish(500, "Not connected: Slice OS refused the sign-in.", error);
      }
    });
    server.on("error", reject);
    server.listen(Number(port), "127.0.0.1", () => {
      console.log("Open this address in your browser, sign in to Slice if asked, and allow the connection:\n");
      console.log(signIn.href + "\n");
      console.log(`Waiting for Slice OS to return to ${returnTo.origin} …`);
    });
  });
  console.log("Connected. The pass is kept at " + KEPT_AT);
}

// ---- call: use one of Slice OS's tools ----

async function connection() {
  let kept;
  try {
    kept = JSON.parse(await readFile(KEPT_AT, "utf8"));
  } catch {
    fail(`Connect ${clientName} to Slice first. Run: ${connectCommand}`);
  }
  if (kept.slice !== SLICE) fail(`The kept connection is for ${kept.slice}, not ${SLICE}. Connect again.`);
  if (Date.now() < kept.expiresAt - 60_000) return kept;
  try {
    const tokens = await postForm(SLICE + "/oauth/token", {
      grant_type: "refresh_token",
      refresh_token: kept.refreshToken,
      client_id: kept.clientId,
      resource: RESOURCE,
    });
    const renewed = { ...kept, ...withExpiry({ refresh_token: kept.refreshToken, ...tokens }) };
    await keep(renewed);
    return renewed;
  } catch (error) {
    fail(`The connection to Slice has ended (${error.message}). Run: ${connectCommand}`);
  }
}

/** One request to Slice OS's AI connection; returns the answer to it, if it has one. */
async function ask(kept, session, message) {
  const response = await fetch(RESOURCE, {
    method: "POST",
    headers: {
      Authorization: "Bearer " + kept.accessToken,
      "Content-Type": "application/json",
      Accept: "application/json, text/event-stream",
      ...(session.id ? { "Mcp-Session-Id": session.id } : {}),
      ...(session.version ? { "MCP-Protocol-Version": session.version } : {}),
    },
    body: JSON.stringify({ jsonrpc: "2.0", ...message }),
  });
  if (!response.ok)
    throw new Error(`Slice OS answered ${response.status}: ${(await response.text()).slice(0, 300)}`);
  session.id ??= response.headers.get("mcp-session-id");
  if (message.id === undefined) return null;
  const text = await response.text();
  const answers = (response.headers.get("content-type") ?? "").includes("text/event-stream")
    ? text
        .split(/\r?\n/)
        .filter((line) => line.startsWith("data:"))
        .map((line) => JSON.parse(line.slice(5)))
    : [JSON.parse(text)];
  const answer = answers.find((item) => item.id === message.id);
  if (!answer) throw new Error("Slice OS did not answer the request.");
  if (answer.error) throw new Error(answer.error.message);
  return answer.result;
}

async function callTool(name, args) {
  const kept = await connection();
  const session = {};
  const hello = await ask(kept, session, {
    id: 1,
    method: "initialize",
    params: {
      protocolVersion: "2025-06-18",
      capabilities: {},
      clientInfo: { name: family ? clientName : "slice-interview-scheduling-publisher", version: "1.0.0" },
    },
  });
  session.version = hello.protocolVersion;
  await ask(kept, session, { method: "notifications/initialized" });
  const result = await ask(kept, session, { id: 2, method: "tools/call", params: { name, arguments: args } });
  const text = (result.content ?? []).map((part) => part.text ?? "").join("\n");
  if (result.isError) throw new Error(text || "Slice OS refused.");
  return result.structuredContent ?? text;
}

// ---- commands ----

// The app's permanent ID at Slice OS is in slice.json; its name and description are in the
// app's own app.json, where Slice OS reads them from on every publish.
const { id } = JSON.parse(await readFile(join(ROOT, "slice.json"), "utf8"));
const show = (value) => console.log(typeof value === "string" ? value : JSON.stringify(value, null, 2));

try {
  if (command === "connect") await connect(values);
  else if (command === "call") {
    if (!rest[0]) fail("Name the tool to call, for example: call slice_app_list");
    show(await callTool(rest[0], rest[1] ? JSON.parse(rest[1]) : {}));
  } else if (command === "create") {
    const about = JSON.parse(await readFile(join(ROOT, "app", "app.json"), "utf8"));
    show(await callTool("slice_app_create", { id, name: about.name, description: about.description }));
  } else if (command === "publish") {
    const bundle = JSON.parse(await readFile(join(ROOT, "dist", "bundle.json"), "utf8").catch(() => "null"));
    if (!bundle) fail("Build the bundle first: npm run bundle");
    show(
      await callTool("slice_app_publish", {
        id,
        ...bundle,
        ...(values.preview ? { preview: true } : {}),
      }),
    );
  } else fail("Usage: node scripts/slice.mjs connect | call <tool> [json] | create | publish [--preview] [--ai-client <client>]");
} catch (error) {
  fail(error.message);
}
