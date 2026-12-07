// Writes the powers and the tools into app/app.json from where the server code declares them
// (server/access.ts and server/tools.ts), so the two cannot drift. A test fails when app.json
// was not written again after either changed. Run: npm run about
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { POWERS } from "../server/access.ts";
import { TOOLS } from "../server/tools.ts";
import { APP_DIR } from "./app-files.mjs";

/** app.json as it should be, given what is in it now. */
export function withDeclarations(about) {
  return {
    ...about,
    powers: Object.entries(POWERS).map(([id, label]) => ({ id, label })),
    tools: TOOLS,
  };
}

if (import.meta.main) {
  const file = join(APP_DIR, "app.json");
  const about = withDeclarations(JSON.parse(await readFile(file, "utf8")));
  await writeFile(file, `${JSON.stringify(about, null, 2)}\n`);
  console.log(`Wrote ${about.powers.length} powers and ${about.tools.length} tools into app/app.json.`);
}
