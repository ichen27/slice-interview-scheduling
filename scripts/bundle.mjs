// Writes dist/bundle.json: the app's source as Slice OS's slice_app_publish tool takes it, with
// the server code under server/ joined into the one server.ts Slice OS accepts. Slice OS builds
// the app from this, and reads its name, description, powers, tools and guide from app.json and
// guide.md among the files. See README.md, "Publishing".
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { ROOT, findProblems, isText, readAppFiles } from "./app-files.mjs";

const files = await readAppFiles();
const problems = findProblems(files);
if (problems.length > 0) {
  console.error(problems.join("\n"));
  process.exit(1);
}
const { id } = JSON.parse(await readFile(join(ROOT, "slice.json"), "utf8"));
const bundle = {
  files: files.map((file) =>
    isText(file.path)
      ? { path: file.path, text: file.body.toString("utf8") }
      : { path: file.path, base64: file.body.toString("base64") },
  ),
};
await mkdir(join(ROOT, "dist"), { recursive: true });
await writeFile(join(ROOT, "dist", "bundle.json"), JSON.stringify(bundle));
const bytes = files.reduce((sum, file) => sum + file.body.length, 0);
console.log(`Wrote dist/bundle.json for "${id}" (${files.length} files, ${bytes} bytes).`);
