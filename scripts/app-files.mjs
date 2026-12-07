// Reads the app's folder, checks it against what Slice OS accepts for an app in "the shape", and
// builds it the way Slice OS does. The checks, the local preview and the bundle sent to Slice OS
// all use this file, so they agree on what the app is.
//
// The rules are Slice OS's, from sliceconsultingsu/slice-launcher (docs/member-apps.md, and
// platform/src/app-shape/ for the build). Slice OS's own check at publishing is the one that
// counts; this one exists to find a problem before then. Update it when Slice OS's rules change.
import { readFile, readdir } from "node:fs/promises";
import { join, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { parse } from "acorn";
import { build } from "esbuild";
import { transform } from "sucrase";

export const ROOT = fileURLToPath(new URL("..", import.meta.url));
export const APP_DIR = join(ROOT, "app");

// Slice OS's limits for one slice_app_publish call.
export const MAX_FILES = 50;
export const MAX_FILE_BYTES = 512 * 1024;
export const MAX_BUNDLE_BYTES = 1024 * 1024;
export const MAX_GUIDE = 20_000;
const MAX_ICON_BYTES = 32 * 1024;
const MOST_SECTIONS = 5;
const MOST_POWERS = 20;
// Tools for a member's AI (platform/src/member-apps/app-tools.ts).
const MOST_TOOLS = 12;
const MAX_TOOL_NAME = 30;
const MAX_TOOL_DESCRIPTION = 600;
const MAX_INPUT_CHARACTERS = 4000;
const MAX_DEPTH = 5;
const MAX_PROPERTIES = 30;
const TYPES = ["string", "number", "integer", "boolean", "array", "object", "null"];
const KEYWORDS = [
  "type", "description", "enum", "minimum", "maximum", "minLength", "maxLength", "properties", "required",
  "additionalProperties", "items", "minItems", "maxItems",
];
/** The app's server code, by name, and the one thing it may import. */
export const SERVER_FILE = "server.ts";
const SERVER_LIBRARY = "@slice/server";

/** Where React and the kit are answered, at every app's own address. */
export const KIT = "/__slice/kit/1";
/** What an app's code may import besides its own files, and the kit file each one is. */
const LIBRARIES = {
  react: "react.js",
  "react/jsx-runtime": "react.js",
  "react-dom/client": "react.js",
  "@slice/kit": "kit.js",
};
const ICONS = [
  "home", "people", "person", "list", "chart", "calendar", "search", "settings", "star",
  "folder", "chat", "check", "clock", "document", "grid", "map", "book", "briefcase",
];

export const JAVASCRIPT = "text/javascript; charset=utf-8";
const CODE = ["ts", "tsx", "js", "jsx"];
/** What a file that is not code is served as, by its ending. */
export const KEPT = {
  json: "application/json; charset=utf-8",
  css: "text/css; charset=utf-8",
  svg: "image/svg+xml",
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  gif: "image/gif",
  webp: "image/webp",
  ico: "image/x-icon",
  woff2: "font/woff2",
};
const BINARY = ["png", "jpg", "jpeg", "gif", "webp", "ico", "woff2"];

const ending = (path) => /\.([A-Za-z0-9]+)$/.exec(path)?.[1].toLowerCase() ?? "";
const isCode = (path) => CODE.includes(ending(path));
export const isText = (path) => !BINARY.includes(ending(path));
const screenName = (path) => /^screens\/([a-z][a-z0-9-]*)\.(?:tsx|jsx)$/.exec(path)?.[1] ?? null;

/**
 * The app's server code as the one file Slice OS takes. It is written as several files under
 * server/, so each part can be tested on its own; this joins them, types removed, leaving the
 * import of Slice OS's kit as it is. Nothing is minified: the result is read by people.
 */
export async function bundleServer() {
  const result = await build({
    entryPoints: [join(ROOT, "server", "main.ts")],
    bundle: true,
    write: false,
    format: "esm",
    target: "es2022",
    platform: "neutral",
    external: [SERVER_LIBRARY],
    charset: "utf8",
    legalComments: "none",
    logLevel: "silent",
    banner: {
      js: "// Built from the files under server/ in the app's repository (npm run bundle). Change those, not this.",
    },
  });
  return Buffer.from(result.outputFiles[0].contents);
}

/**
 * Every file of the app, as { path, body } with forward-slash paths: what is under app/, and
 * server.ts built from server/.
 */
export async function readAppFiles() {
  const entries = await readdir(APP_DIR, { recursive: true, withFileTypes: true });
  const files = [];
  for (const entry of entries) {
    if (!entry.isFile() || entry.name === ".DS_Store") continue;
    const full = join(entry.parentPath, entry.name);
    files.push({ path: relative(APP_DIR, full).split(sep).join("/"), body: await readFile(full) });
  }
  files.push({ path: SERVER_FILE, body: await bundleServer() });
  return files.sort((a, b) => a.path.localeCompare(b.path));
}

/** A problem with one file, said with the file's name (and the line, when there is one). */
class Problem extends Error {}

/** One file of source built to JavaScript, with the same tool and settings as Slice OS. */
function compile(path, text, required = false) {
  const kind = ending(path);
  try {
    return transform(text, {
      transforms: [
        ...(kind === "ts" || kind === "tsx" ? ["typescript"] : []),
        ...(kind === "tsx" || kind === "jsx" ? ["jsx"] : []),
        // For code that is put inside a function: imports and exports become plain calls.
        ...(required ? ["imports"] : []),
      ],
      jsxRuntime: "automatic",
      production: true,
      preserveDynamicImport: true,
      filePath: path,
    }).code;
  } catch (error) {
    const at = error?.loc?.line;
    const what = String(error?.message ?? "it could not be read")
      .replace(/^Error transforming [^:]*: /, "")
      .replace(/ \(\d+:\d+\)$/, "");
    throw new Problem(`${path}${at ? `, line ${at}` : ""}: ${what}.`);
  }
}

/** The file a relative import means, from the file it is written in. Null when it leaves the app. */
function resolve(from, specifier) {
  const parts = from.split("/").slice(0, -1);
  for (const part of specifier.split("/")) {
    if (part === "" || part === ".") continue;
    if (part === "..") {
      if (parts.length === 0) return null;
      parts.pop();
    } else parts.push(part);
  }
  return parts.join("/");
}

/** Refuses a built file that imports anything but the app's own files, React and the kit. */
function checkImports(path, built, paths) {
  let tree;
  try {
    tree = parse(built, { ecmaVersion: "latest", sourceType: "module", locations: true });
  } catch (error) {
    const at = error?.loc?.line;
    throw new Problem(`${path}${at ? `, line ${at}` : ""}: this is not JavaScript the browser can run.`);
  }
  const visit = (node) => {
    if (!node || typeof node !== "object") return;
    if (Array.isArray(node)) return node.forEach(visit);
    const imports =
      node.type === "ImportDeclaration" ||
      node.type === "ImportExpression" ||
      ((node.type === "ExportNamedDeclaration" || node.type === "ExportAllDeclaration") && node.source);
    if (imports) {
      const where = `${path}, line ${node.loc?.start.line ?? 0}`;
      const named = node.source?.type === "Literal" && typeof node.source.value === "string";
      if (!named) throw new Problem(`${where}: import() needs the file's name written out as plain text.`);
      const specifier = node.source.value;
      if (specifier.startsWith("./") || specifier.startsWith("../")) {
        const target = resolve(path, specifier);
        if (target === null) throw new Problem(`${where}: "${specifier}" is outside the app.`);
        if (!paths.has(target))
          throw new Problem(`${where}: the app has no file "${target}". Write the file's whole name, ending included.`);
        if (!isCode(target)) throw new Problem(`${where}: "${target}" is not code, so it cannot be imported.`);
      } else if (!Object.hasOwn(LIBRARIES, specifier))
        throw new Problem(`${where}: "${specifier}" cannot be imported. An app can use react and @slice/kit, and its own files, and nothing else.`);
    }
    for (const [key, value] of Object.entries(node))
      if (key !== "loc" && value && typeof value === "object") visit(value);
  };
  visit(tree);
}

/** One level of a tool's input description, checked as Slice OS checks it. Returns what it keeps. */
function cleanSchema(value, where, depth, problems) {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    problems.push(`${where}: describe this as a JSON Schema object.`);
    return {};
  }
  if (depth > MAX_DEPTH) problems.push(`${where}: an input can be nested at most ${MAX_DEPTH} levels.`);
  for (const key of Object.keys(value)) if (!KEYWORDS.includes(key)) problems.push(`${where}: "${key}" is not supported.`);
  const types = Array.isArray(value.type) ? value.type : [value.type];
  if (types.length === 0 || new Set(types).size !== types.length || !types.every((type) => TYPES.includes(type)))
    problems.push(`${where}: "type" must be one or more of ${TYPES.join(", ")}.`);
  const out = { type: types.length === 1 ? types[0] : types };
  if (value.description !== undefined) {
    if (typeof value.description !== "string" || value.description.length > 300)
      problems.push(`${where}: "description" is text of up to 300 characters.`);
    out.description = value.description;
  }
  if (value.enum !== undefined) {
    const ok = Array.isArray(value.enum) && value.enum.length > 0 && value.enum.length <= 50 &&
      value.enum.every((choice) => choice === null || typeof choice === "boolean" || typeof choice === "number" || (typeof choice === "string" && choice.length <= 100));
    if (!ok) problems.push(`${where}: "enum" lists up to 50 short values.`);
    out.enum = value.enum;
  }
  for (const key of ["minimum", "maximum", "minLength", "maxLength"]) if (value[key] !== undefined) out[key] = value[key];
  if (types.includes("object")) {
    const properties = value.properties ?? {};
    const names = Object.keys(properties);
    if (names.length > MAX_PROPERTIES) problems.push(`${where}: an object can have up to ${MAX_PROPERTIES} fields.`);
    out.properties = Object.fromEntries(
      names.map((name) => {
        if (!/^[A-Za-z][A-Za-z0-9_]{0,39}$/.test(name)) problems.push(`${where}: "${name}" is not a usable field name.`);
        return [name, cleanSchema(properties[name], `${where}.${name}`, depth + 1, problems)];
      }),
    );
    const required = value.required ?? [];
    if (!Array.isArray(required) || !required.every((name) => names.includes(name)))
      problems.push(`${where}: "required" lists fields named in "properties".`);
    if (required.length) out.required = required;
    if (value.additionalProperties !== undefined && value.additionalProperties !== false)
      problems.push(`${where}: leave "additionalProperties" out.`);
    out.additionalProperties = false;
  } else if (value.properties !== undefined || value.required !== undefined)
    problems.push(`${where}: "properties" and "required" belong to an object.`);
  if (types.includes("array")) {
    if (value.items === undefined) problems.push(`${where}: a list needs "items".`);
    else out.items = cleanSchema(value.items, `${where}[]`, depth + 1, problems);
    for (const key of ["minItems", "maxItems"]) if (value[key] !== undefined) out[key] = value[key];
  } else if (value.items !== undefined) problems.push(`${where}: "items" belongs to a list.`);
  return out;
}

/** The problems with the tools an app declares for a member's AI. */
export function toolProblems(tools, powers) {
  const problems = [];
  if (!Array.isArray(tools)) return ['app.json: "tools" is a list.'];
  if (tools.length > MOST_TOOLS) problems.push(`app.json: an app can offer up to ${MOST_TOOLS} tools.`);
  const seen = new Set();
  for (const tool of tools) {
    const where = `Tool "${String(tool?.name).slice(0, 40)}"`;
    for (const key of Object.keys(tool ?? {}))
      if (!["name", "description", "readOnly", "power", "input"].includes(key)) problems.push(`${where}: "${key}" does not belong.`);
    if (typeof tool?.name !== "string" || tool.name.length > MAX_TOOL_NAME || !/^[a-z][a-z0-9_]*$/.test(tool.name))
      problems.push(`${where}: a tool's name is up to ${MAX_TOOL_NAME} lower-case letters, digits and underscores.`);
    if (seen.has(tool?.name)) problems.push(`${where} is listed twice.`);
    seen.add(tool?.name);
    if (typeof tool?.description !== "string" || !tool.description.trim() || tool.description.trim().length > MAX_TOOL_DESCRIPTION)
      problems.push(`${where}: its description is 1 to ${MAX_TOOL_DESCRIPTION} characters.`);
    if (typeof tool?.readOnly !== "boolean") problems.push(`${where}: "readOnly" is true or false.`);
    if (tool?.power !== undefined && !powers.some((power) => power.id === tool.power))
      problems.push(`${where}: "${tool.power}" is not one of this app's powers.`);
    const input = cleanSchema(tool?.input ?? { type: "object" }, `${where} input`, 1, problems);
    if (input.type !== "object") problems.push(`${where}: its input is an object.`);
    const length = JSON.stringify(input).length;
    if (length > MAX_INPUT_CHARACTERS)
      problems.push(`${where}: its input description is ${length} characters; the limit is ${MAX_INPUT_CHARACTERS}.`);
  }
  return problems;
}

/** What app.json says, checked: { about, problems }. `about` is null when it cannot be read. */
function readAbout(files, screens) {
  const file = files.find((item) => item.path === "app.json");
  if (!file) return { about: null, problems: ["app.json is missing: an app in the shape says so with one."] };
  let about;
  try {
    about = JSON.parse(file.body.toString("utf8"));
  } catch {
    return { about: null, problems: ["app.json is not valid JSON."] };
  }
  const problems = [];
  for (const key of Object.keys(about))
    if (!["shape", "name", "description", "sections", "powers", "events", "tools"].includes(key))
      problems.push(`app.json: "${key}" does not belong. It holds shape, name, description, sections, powers, events and tools.`);
  if (about.shape !== 1) problems.push('app.json: "shape" must be 1.');
  if (typeof about.name !== "string" || about.name.trim() === "" || about.name.length > 80)
    problems.push("app.json: name must be 1 to 80 characters.");
  if (typeof about.description !== "string" || about.description.trim() === "" || about.description.length > 200)
    problems.push("app.json: description must be 1 to 200 characters.");
  const sections = about.sections ?? [];
  if (!Array.isArray(sections) || sections.length > MOST_SECTIONS || (about.sections && sections.length === 0))
    problems.push(`app.json: "sections" lists 1 to ${MOST_SECTIONS} sections.`);
  else
    for (const section of sections) {
      for (const key of Object.keys(section))
        if (!["screen", "label", "icon", "managers"].includes(key)) problems.push(`app.json: a section has no "${key}".`);
      if (typeof section.label !== "string" || section.label.trim() === "" || section.label.length > 24)
        problems.push("app.json: a section's label must be 1 to 24 characters.");
      if (!screens.has(section.screen))
        problems.push(`app.json: the section "${section.label}" names a screen the app does not have (${section.screen}).`);
      if (section.icon !== undefined && !ICONS.includes(section.icon))
        problems.push(`app.json: "${section.icon}" is not one of the kit's icons.`);
      if (section.managers !== undefined && typeof section.managers !== "boolean")
        problems.push('app.json: a section\'s "managers" is true or false.');
    }
  const powers = about.powers ?? [];
  if (!Array.isArray(powers) || powers.length > MOST_POWERS) problems.push(`app.json: "powers" lists up to ${MOST_POWERS} powers.`);
  else
    for (const power of powers)
      if (typeof power?.id !== "string" || !power.id || power.id.length > 80 || typeof power.label !== "string" || !power.label || power.label.length > 200 || Object.keys(power).length !== 2)
        problems.push('app.json: a power is { "id", "label" }, with an ID of up to 80 characters and a label of up to 200.');
  if (about.tools !== undefined) {
    problems.push(...toolProblems(about.tools, Array.isArray(powers) ? powers : []));
    if (Array.isArray(about.tools) && about.tools.length > 0 && !files.some((item) => item.path === SERVER_FILE))
      problems.push(`app.json: an app that offers tools needs server code (${SERVER_FILE}) to answer them.`);
  }
  return { about, problems };
}

/** What goes around an app's server code when Slice OS builds it (platform/src/app-shape/compile.ts). */
const BEFORE = `const __app = (() => {
  const exports = {};
  const module = { exports };
  const require = (name) => {
    if (name === "${SERVER_LIBRARY}") return __slice;
    throw new Error("Server code can import only ${SERVER_LIBRARY}.");
  };
`;
const AFTER = `
  return module.exports;
})();
export default __app.default;
`;

/**
 * The app's server.ts built the way Slice OS builds it, as one module that runs as a Worker:
 * the server side of Slice OS's kit (`kit`, its own code as text), then the app's code inside a
 * function. Throws a Problem when Slice OS would refuse the file.
 */
export function compileServer(text, kit) {
  const path = SERVER_FILE;
  const written = compile(path, text);
  let tree;
  try {
    tree = parse(written, { ecmaVersion: "latest", sourceType: "module", locations: true });
  } catch (error) {
    throw new Problem(`${path}${error?.loc?.line ? `, line ${error.loc.line}` : ""}: this is not JavaScript Slice OS can run.`);
  }
  for (const item of tree.body) {
    const imports = item.type === "ImportDeclaration" || ((item.type === "ExportNamedDeclaration" || item.type === "ExportAllDeclaration") && item.source);
    if (imports && item.source.value !== SERVER_LIBRARY)
      throw new Problem(`${path}, line ${item.loc.start.line}: "${item.source.value}" cannot be imported. An app's server code is one file, and it imports only "${SERVER_LIBRARY}".`);
  }
  if (/\bimport\s*\(/.test(written)) throw new Problem(`${path}: import() cannot be used in server code.`);
  const answers = tree.body.some(
    (item) =>
      item.type === "ExportDefaultDeclaration" ||
      (item.type === "ExportNamedDeclaration" && item.specifiers?.some((named) => (named.exported?.name ?? named.exported?.value) === "default")),
  );
  if (!answers) throw new Problem(`${path}: export what the app keeps by default: export default serve({ ... }).`);
  const built = `${kit}${BEFORE}${compile(path, text, true)}${AFTER}`;
  try {
    parse(built, { ecmaVersion: "latest", sourceType: "module" });
  } catch {
    throw new Problem(`${path}: this cannot run as server code. "await" works only inside a function.`);
  }
  return built;
}

/** The problems that would make Slice OS, or a browser under its rules, refuse the app. */
export function findProblems(files) {
  const problems = [];
  const paths = new Set(files.map((file) => file.path));
  const screens = new Set(files.map((file) => screenName(file.path)).filter(Boolean));
  problems.push(...readAbout(files, screens).problems);
  if (!paths.has("screens/home.tsx")) problems.push("screens/home.tsx is missing: an app needs a first screen.");
  const guide = files.find((file) => file.path === "guide.md")?.body.toString("utf8") ?? "";
  if (guide.trim() === "" || guide.length > MAX_GUIDE)
    problems.push(`guide.md: must have text, up to ${MAX_GUIDE} characters.`);
  if (files.length > MAX_FILES) problems.push(`${files.length} files; the limit is ${MAX_FILES}.`);
  const total = files.reduce((sum, file) => sum + file.body.length, 0);
  if (total > MAX_BUNDLE_BYTES) problems.push(`${total} bytes in all; the limit is ${MAX_BUNDLE_BYTES}.`);

  for (const file of files) {
    const { path } = file;
    const kind = ending(path);
    const named = path === "app.json" || path === "guide.md";
    if (path.toLowerCase() === "index.html" || path.toLowerCase() === "app.entry.js") {
      problems.push(`${path}: Slice OS writes this file for every app. Leave it out.`);
      continue;
    }
    if (/^api(\/|$)/i.test(path)) {
      problems.push(`${path}: addresses under api/ are kept for an app's server code.`);
      continue;
    }
    if (path === SERVER_FILE) {
      // Checked on its own: it is one file that imports only Slice OS's kit, and it is never served.
      if (file.body.length > MAX_FILE_BYTES) problems.push(`${path}: ${file.body.length} bytes; the limit is ${MAX_FILE_BYTES}.`);
      try {
        compileServer(file.body.toString("utf8"), "var __slice = {};\n");
      } catch (error) {
        if (!(error instanceof Problem)) throw error;
        problems.push(error.message);
      }
      continue;
    }
    if (!named && !isCode(path) && !(kind in KEPT)) {
      problems.push(`${path}: not a file an app in the shape can have.`);
      continue;
    }
    if (kind === "css" && path !== "app.css")
      problems.push(`${path}: an app has one stylesheet of its own, named app.css.`);
    if (path.startsWith("screens/") && isCode(path) && screenName(path) === null)
      problems.push(`${path}: not a screen. A screen is one .tsx file directly in screens/.`);
    if (file.body.length > MAX_FILE_BYTES)
      problems.push(`${path}: ${file.body.length} bytes; the limit is ${MAX_FILE_BYTES}.`);
    if (path === "icon.svg") {
      const icon = file.body.toString("utf8");
      if (file.body.length > MAX_ICON_BYTES) problems.push("icon.svg: larger than 32 KB.");
      if (/<\s*(text|style|script|image|a|foreignObject|use)\b/i.test(icon))
        problems.push("icon.svg: an icon is made of shapes only.");
    }
    if (isCode(path) || kind === "css" || kind === "svg") {
      const text = file.body.toString("utf8");
      // An app's pages may load and call only their own address. A plain link to another site is
      // allowed, so only things a page would load or call are looked for.
      const outside =
        /(?:\b(?:src|action)\s*=\s*["']?|<link\b[^>]*\bhref\s*=\s*["']?|url\(\s*["']?|@import\s+["']|\bfetch\(\s*["'`]|\bfrom\s+["']|\bimport\(\s*["'`])\s*(?:https?:)?\/\//i;
      if (outside.test(text)) problems.push(`${path}: loads or calls another site.`);
    }
    if (isCode(path))
      try {
        checkImports(path, compile(path, file.body.toString("utf8")), paths);
      } catch (error) {
        if (!(error instanceof Problem)) throw error;
        problems.push(error.message);
      }
  }
  return problems;
}

const escape = (value) =>
  value.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);

/**
 * The app as Slice OS serves it: each file of code built to JavaScript at its own path, the other
 * files as they are, and the two files Slice OS writes itself (the page and the entry). For the
 * local preview; what is sent to Slice OS is the source, which it builds again.
 */
export function buildApp(files) {
  const problems = findProblems(files);
  if (problems.length > 0) throw new Error(problems.join("\n"));
  const paths = new Set(files.map((file) => file.path));
  const about = JSON.parse(files.find((file) => file.path === "app.json").body.toString("utf8"));
  const screens = files
    .flatMap((file) => (screenName(file.path) ? [{ name: screenName(file.path), path: file.path }] : []))
    .sort((a, b) => Number(b.name === "home") - Number(a.name === "home") || a.name.localeCompare(b.name));
  const built = [];
  for (const file of files) {
    if (file.path === "app.json" || file.path === "guide.md" || file.path === SERVER_FILE) continue;
    if (isCode(file.path))
      built.push({ path: file.path, type: JAVASCRIPT, body: Buffer.from(compile(file.path, file.body.toString("utf8"))) });
    else built.push({ path: file.path, type: KEPT[ending(file.path)], body: file.body });
  }
  const imports = Object.fromEntries(Object.entries(LIBRARIES).map(([name, file]) => [name, `${KIT}/${file}`]));
  built.push({
    path: "index.html",
    type: "text/html; charset=utf-8",
    body: Buffer.from(`<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <title>${escape(about.name)}</title>
    <script type="importmap">${JSON.stringify({ imports })}</script>
    <link rel="stylesheet" href="${KIT}/kit.css" />${paths.has("app.css") ? '\n    <link rel="stylesheet" href="/app.css" />' : ""}
  </head>
  <body>
    <div id="app"></div>
    <script type="module" src="/app.entry.js"></script>
  </body>
</html>
`),
  });
  const icon = ["icon.svg", "icon.png"].find((path) => paths.has(path));
  const said = JSON.stringify({
    name: about.name,
    ...(icon ? { icon: `/${icon}` } : {}),
    sections: about.sections ?? [{ screen: "home", label: "Home", icon: "home" }],
  }).replace(/</g, "\\u003c");
  const lines = screens.map((screen, at) => `import * as screen${at} from ${JSON.stringify(`/${screen.path}`)};`);
  const map = screens.map((screen, at) => `  ${JSON.stringify(screen.name)}: screen${at},`);
  built.push({
    path: "app.entry.js",
    type: JAVASCRIPT,
    body: Buffer.from(`import { start } from "@slice/kit";\n${lines.join("\n")}\n\nstart({\n${map.join("\n")}\n}, ${said});\n`),
  });
  return built;
}
