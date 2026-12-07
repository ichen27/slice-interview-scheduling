// Fails when the app is not something Slice OS would accept: a file out of place, an import it
// refuses, a tool described in a way it does not take, or server code that is not one file.
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { ROOT, findProblems, readAppFiles } from "./app-files.mjs";

const files = await readAppFiles();
const problems = findProblems(files);

const { id } = JSON.parse(await readFile(join(ROOT, "slice.json"), "utf8"));
if (!/^[a-z](?:[a-z0-9]|-(?!-)){1,30}[a-z0-9]$/.test(id ?? ""))
  problems.push("slice.json: id must be 3 to 32 lower-case letters, digits and single hyphens.");

if (problems.length > 0) {
  console.error(problems.map((problem) => "✖ " + problem).join("\n"));
  process.exit(1);
}
const bytes = files.reduce((sum, file) => sum + file.body.length, 0);
console.log(`✔ ${files.length} files, ${bytes} bytes: within Slice OS's limits, and every file builds.`);
