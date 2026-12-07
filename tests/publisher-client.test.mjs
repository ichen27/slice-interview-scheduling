import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { promisify } from "node:util";

const run = promisify(execFile);

test("publisher reports its client at registration and uses that client's connection for tools", async (t) => {
  const home = await mkdtemp(join(tmpdir(), "slice-interview-scheduling-test-"));
  t.after(() => rm(home, { recursive: true, force: true }));
  const requests = [];
  const server = createServer(async (req, res) => {
    let raw = "";
    for await (const chunk of req) raw += chunk;
    const body = JSON.parse(raw);
    requests.push({ path: req.url, body, auth: req.headers.authorization });
    res.setHeader("Content-Type", "application/json");
    if (req.url === "/oauth/register") {
      res.statusCode = 400; // Capture registration without starting a browser sign-in.
      res.end(JSON.stringify({ error_description: "registration captured" }));
    } else {
      const result = body.method === "initialize" ? { protocolVersion: "2025-06-18" } : { content: [] };
      res.end(JSON.stringify({ jsonrpc: "2.0", id: body.id, result }));
    }
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => new Promise((resolve) => server.close(resolve)));
  const slice = "http://127.0.0.1:" + server.address().port;
  const env = { ...process.env, HOME: home, SLICE_URL: slice };
  delete env.CLAUDECODE;
  delete env.SLICE_AI_CLIENT;
  const invoke = (args, extra) => run(process.execPath, ["scripts/slice.mjs", ...args], { env: { ...env, ...extra } });
  const dir = join(home, ".config", "slice-interview-scheduling");
  await mkdir(dir, { recursive: true });
  for (const [name, flag, environment, filename, hello] of [
    ["Interview Scheduling publisher (command line)", [], {}, "connection.json", "slice-interview-scheduling-publisher"],
    ["Claude via Interview Scheduling publisher", [], { CLAUDECODE: "1" }, "connection-claude.json", "Claude via Interview Scheduling publisher"],
    ["ChatGPT via Interview Scheduling publisher", [], { SLICE_AI_CLIENT: "chatgpt" }, "connection-chatgpt.json", "ChatGPT via Interview Scheduling publisher"],
    ["Codex via Interview Scheduling publisher", ["--ai-client", "Codex"], { SLICE_AI_CLIENT: "claude" }, "connection-codex.json", "Codex via Interview Scheduling publisher"],
  ]) {
    await assert.rejects(invoke(["connect", ...flag], environment), /registration captured/);
    assert.equal(requests.at(-1).path, "/oauth/register");
    assert.equal(requests.at(-1).body.client_name, name);
    const count = requests.length;
    await assert.rejects(invoke(["call", "example", ...flag], environment), /Connect .* to Slice first/);
    assert.equal(requests.length, count);
    await writeFile(join(dir, filename), JSON.stringify({ slice, accessToken: filename, expiresAt: Date.now() + 3600_000 }));
    await invoke(["call", "example", ...flag], environment);
    const [initialize, initialized, tool] = requests.slice(count);
    assert.equal(initialize.body.params.clientInfo.name, hello);
    assert.equal(initialized.body.method, "notifications/initialized");
    assert.equal(tool.body.method, "tools/call");
    assert.equal(tool.auth, "Bearer " + filename);
  }
  const count = requests.length;
  await assert.rejects(invoke(["connect", "--ai-client", "../other"]), /Choose --ai-client/);
  assert.equal(requests.length, count);
});
