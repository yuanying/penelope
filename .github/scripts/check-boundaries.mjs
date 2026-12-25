// Fails when a package crosses a line that ADR-0108 and docs/architecture.md
// draw between the parts.
//
//   node .github/scripts/check-boundaries.mjs [repository]
//
// The lines, and where they are written:
//
//   backend-names       packages/backend/src has no name of the house: no
//                       identifier with the word "house" (ADR-0108 Decision
//                       項 2 and 項 3, "backend は家を知らない").
//   receivers-words     The receivers' body (packages/receivers/src outside
//                       plugins/) has no word of the house's features: house,
//                       wardrobe, outfit or photo (ADR-0108 Decision 項 3,
//                       "receivers の本体は、家の語彙を持たない").
//   contract-base       A file of packages/contract/src outside house/ does
//                       not import from house/ (ADR-0108 Decision 項 3, "import
//                       の向きは、家のファイルから土台への一方向").
//   declared-imports    A package imports only the @penelope/ packages its
//                       package.json declares. npm workspaces hoist every
//                       package, so an undeclared one resolves too, and the
//                       direction below would not see it.
//   direction           A package declares only the @penelope/ packages
//                       DEPENDS_ON below lists for it, and imports the ones of
//                       DEV_ONLY from outside src/ only (docs/architecture.md,
//                       "依存の向き").
//
// Names are looked for in code only: comments, strings and template text do
// not count.

import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

// The @penelope/ packages each package may depend on. The table has no
// cycle. The graph in docs/architecture.md's "依存の向き" is a copy of it:
// a new direction goes into both.
const DEPENDS_ON = {
  contract: [],
  "github-oauth": [],
  "service-account-auth": [],
  avatar: ["contract"],
  "sandbox-client": ["contract"],
  slack: ["contract"],
  "web-ui": ["contract"],
  console: ["contract"],
  backend: ["avatar", "contract", "github-oauth", "service-account-auth"],
  drawer: ["avatar", "contract", "sandbox-client"],
  runner: ["contract", "drawer", "sandbox-client", "slack"],
  "sandbox-tools": ["avatar", "contract", "house-web", "house-widgets", "sandbox-client"],
  receivers: ["contract", "slack"],
  "house-widgets": ["contract"],
  house: ["avatar", "contract", "github-oauth", "house-widgets", "service-account-auth"],
  web: ["contract", "web-ui"],
  "house-web": ["contract", "house", "house-widgets", "web-ui"],
};

// Dependencies of DEPENDS_ON that only a file outside src/ may import.
const DEV_ONLY = {
  // The dev server and the tests of the house's screen start a real house.
  "house-web": ["house"],
  "sandbox-tools": ["house-web"],
};

// The first words of the identifiers of packages/backend/src that may carry
// the word "house".
const BACKEND_EXCEPTIONS = [
  // houseReplyIds, house_reply_ids: the activity kind house_reply is stored
  // in the activity records on disk and returned to the personal page.
  // ADR-0108 lists it among the differences the code still has.
  ["house", "reply"],
];

const RECEIVERS_WORDS = ["house", "wardrobe", "outfit", "photo"];

const SOURCE = /\.(?:[cm]?[jt]s|[jt]sx|css)$/;

const root = resolve(process.argv[2] ?? ".");
const failures = [];

function fail(file, index, text, message) {
  const line = index === undefined ? "" : `:${lineOf(text, index)}`;
  failures.push(`${relative(root, file)}${line}: ${message}`);
}

function lineOf(text, index) {
  let line = 1;
  for (let i = 0; i < index; i++) if (text[i] === "\n") line++;
  return line;
}

function filesUnder(dir) {
  if (!existsSync(dir)) return [];
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    if (entry.name.startsWith(".") || entry.name === "node_modules" || entry.name === "dist") return [];
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return filesUnder(path);
    return SOURCE.test(entry.name) ? [path] : [];
  });
}

const KEYWORDS_BEFORE_REGEX = new Set([
  "return", "typeof", "instanceof", "in", "of", "new", "delete", "void", "throw",
  "case", "do", "else", "yield", "await",
]);

// The text with comments and the insides of strings, template text and
// regular expressions blanked, keeping every offset and newline. A string or
// a regular expression ends at the end of its line at the latest, so a
// misread one spoils that line only.
function codeOnly(text) {
  const out = text.split("");
  const blank = (from, to) => {
    for (let i = from; i < to; i++) if (out[i] !== "\n") out[i] = " ";
  };
  const templates = [];
  let previous = "";
  let i = 0;
  while (i < text.length) {
    const c = text[i];
    const next = text[i + 1];
    if (c === "/" && next === "/") {
      const end = text.indexOf("\n", i);
      const stop = end < 0 ? text.length : end;
      blank(i, stop);
      i = stop;
      continue;
    }
    if (c === "/" && next === "*") {
      const end = text.indexOf("*/", i + 2);
      const stop = end < 0 ? text.length : end + 2;
      blank(i, stop);
      i = stop;
      continue;
    }
    if (c === "'" || c === '"') {
      let j = i + 1;
      while (j < text.length && text[j] !== c && text[j] !== "\n") j += text[j] === "\\" ? 2 : 1;
      blank(i + 1, j);
      i = j + 1;
      previous = "x";
      continue;
    }
    if (c === "`" || (c === "}" && templates.at(-1) === 0)) {
      if (c === "}") templates.pop();
      let j = i + 1;
      while (j < text.length && text[j] !== "`" && !(text[j] === "$" && text[j + 1] === "{")) {
        j += text[j] === "\\" ? 2 : 1;
      }
      blank(i + 1, j);
      if (text[j] === "$") {
        templates.push(0);
        i = j + 2;
        previous = "{";
      } else {
        i = j + 1;
        previous = "x";
      }
      continue;
    }
    if (c === "/" && regexMayStart(previous)) {
      let j = i + 1;
      let inClass = false;
      while (j < text.length && text[j] !== "\n") {
        if (text[j] === "\\") j++;
        else if (text[j] === "[") inClass = true;
        else if (text[j] === "]") inClass = false;
        else if (text[j] === "/" && !inClass) break;
        j++;
      }
      blank(i + 1, j);
      i = j + 1;
      while (/[A-Za-z]/.test(text[i] ?? "")) i++;
      previous = "x";
      continue;
    }
    if (templates.length && c === "{") templates[templates.length - 1]++;
    if (templates.length && c === "}") templates[templates.length - 1]--;
    if (/[\w$]/.test(c)) {
      let j = i;
      while (j < text.length && /[\w$]/.test(text[j])) j++;
      previous = text.slice(i, j);
      i = j;
      continue;
    }
    if (!/\s/.test(c)) previous = c;
    i++;
  }
  return out.join("");
}

function regexMayStart(previous) {
  if (previous === "") return true;
  if (/^[\w$]+$/.test(previous)) return KEYWORDS_BEFORE_REGEX.has(previous);
  return !")]}".includes(previous);
}

function cssOnly(text) {
  return text.replace(/\/\*[\s\S]*?\*\//g, (comment) => comment.replace(/[^\n]/g, " "));
}

// Every module specifier of a file, with its offset.
function imports(file, text) {
  const code = file.endsWith(".css") ? cssOnly(text) : codeOnly(text);
  const pattern = file.endsWith(".css")
    ? /@import\s+(?:url\(\s*)?(["'])/g
    : /(?:^|[^\w$.])(?:import\s*\(?|from|require\s*\()\s*(["'])/g;
  const found = [];
  for (const match of code.matchAll(pattern)) {
    const start = match.index + match[0].length;
    const end = text.indexOf(match[1], start);
    if (end > start) found.push({ index: start, specifier: text.slice(start, end) });
  }
  return found;
}

// Identifiers of the code, each with its words: houseReplyIds is house,
// Reply, Ids, and HOUSE_WARDROBE is HOUSE, WARDROBE.
function identifiers(text) {
  const code = codeOnly(text);
  return [...code.matchAll(/[A-Za-z_$][\w$]*/g)].map((match) => ({
    index: match.index,
    name: match[0],
    words: (match[0].match(/[A-Z]+(?![a-z])|[A-Z]?[a-z]+|\d+/g) ?? []).map((word) => word.toLowerCase()),
  }));
}

function isUnder(path, dir) {
  return path.startsWith(dir + sep);
}

function backendNames() {
  for (const file of filesUnder(join(root, "packages/backend/src"))) {
    const text = readFileSync(file, "utf8");
    for (const id of identifiers(text)) {
      if (!id.words.includes("house")) continue;
      if (BACKEND_EXCEPTIONS.some((words) => words.every((word, k) => id.words[k] === word))) continue;
      fail(file, id.index, text,
        `the backend names the house (${id.name}): ADR-0108 Decision 項 3 says the backend does not know the house. ` +
          "Give the backend a neutral name and shape, and let the house's plugin in receivers fit it to the house.");
    }
  }
}

function receiversWords() {
  const src = join(root, "packages/receivers/src");
  for (const file of filesUnder(src)) {
    if (isUnder(file, join(src, "plugins"))) continue;
    const text = readFileSync(file, "utf8");
    for (const id of identifiers(text)) {
      const word = RECEIVERS_WORDS.find((w) => id.words.includes(w));
      if (!word) continue;
      fail(file, id.index, text,
        `the receivers' body has the house's word "${word}" (${id.name}): ADR-0108 Decision 項 3 keeps the house's ` +
          "vocabulary out of it. Move it into the house's plugin under src/plugins/, and give the body only what " +
          "means the same to every plugin.");
    }
  }
}

function contractBase() {
  const src = join(root, "packages/contract/src");
  const house = join(src, "house");
  for (const file of filesUnder(src)) {
    // index.ts is the package's entry and exports every file, the house's too.
    if (isUnder(file, house) || file === join(src, "index.ts")) continue;
    const text = readFileSync(file, "utf8");
    for (const { index, specifier } of imports(file, text)) {
      if (!specifier.startsWith(".")) continue;
      const target = resolve(dirname(file), specifier);
      if (target !== house && !isUnder(target, house)) continue;
      fail(file, index, text,
        `the contract's base imports the house's file ${specifier}: ADR-0108 Decision 項 3 makes imports go from ` +
          "src/house/ to the base only. Move the shared type into the base (as src/expression.ts holds Expression), " +
          "or the type that needs the house's file into src/house/.");
    }
  }
}

function workspacePackages() {
  const dir = join(root, "packages");
  if (!existsSync(dir)) return [];
  return readdirSync(dir, { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && existsSync(join(dir, entry.name, "package.json")))
    .map((entry) => {
      const path = join(dir, entry.name);
      const manifest = JSON.parse(readFileSync(join(path, "package.json"), "utf8"));
      const declared = new Set(
        ["dependencies", "devDependencies", "peerDependencies", "optionalDependencies"]
          .flatMap((field) => Object.keys(manifest[field] ?? {}))
          .filter((name) => name.startsWith("@penelope/"))
          .map((name) => name.slice("@penelope/".length)),
      );
      return { path, name: manifest.name.replace(/^@penelope\//, ""), declared };
    });
}

function cycleIn(table) {
  const state = new Map();
  const visit = (name, path) => {
    if (state.get(name) === "done") return undefined;
    if (state.get(name) === "open") return [...path, name];
    state.set(name, "open");
    for (const next of table[name] ?? []) {
      const cycle = visit(next, [...path, name]);
      if (cycle) return cycle;
    }
    state.set(name, "done");
    return undefined;
  };
  for (const name of Object.keys(table)) {
    const cycle = visit(name, []);
    if (cycle) return cycle;
  }
  return undefined;
}

function direction(packages) {
  const table = fileURLToPath(import.meta.url);
  const cycle = cycleIn(DEPENDS_ON);
  if (cycle) {
    fail(table, undefined, "", `DEPENDS_ON has a cycle (${cycle.join(" -> ")}): docs/architecture.md's ` +
      "\"依存の向き\" goes one way only.");
  }
  for (const { path, name, declared } of packages) {
    const manifest = join(path, "package.json");
    const allowed = DEPENDS_ON[name];
    if (!allowed) {
      fail(manifest, undefined, "", `@penelope/${name} is not in DEPENDS_ON of .github/scripts/check-boundaries.mjs: ` +
        "add it with the packages it may depend on, and to the graph of docs/architecture.md's \"依存の向き\".");
      continue;
    }
    for (const dependency of declared) {
      if (dependency === name || allowed.includes(dependency)) continue;
      fail(manifest, undefined, "", `@penelope/${name} declares @penelope/${dependency}, a direction ` +
        "docs/architecture.md's \"依存の向き\" (DEPENDS_ON of .github/scripts/check-boundaries.mjs) does not have. " +
        "Depend the other way or move the shared part down; if the direction is new and keeps the graph one way, " +
        "add it to DEPENDS_ON, and draw it in the graph of docs/architecture.md's \"依存の向き\" too.");
    }
  }
}

function declaredImports(packages) {
  for (const { path, name, declared } of packages) {
    const src = join(path, "src");
    for (const file of filesUnder(path)) {
      const text = readFileSync(file, "utf8");
      for (const { index, specifier } of imports(file, text)) {
        const match = specifier.match(/^@penelope\/([^/]+)/);
        if (!match || match[1] === name) continue;
        const dependency = match[1];
        if (!declared.has(dependency)) {
          fail(file, index, text, `imports @penelope/${dependency}, which ${relative(root, join(path, "package.json"))} ` +
            "does not declare. npm workspaces hoist it, so it resolves anyway, past the direction of dependencies: " +
            "declare it (DEPENDS_ON in .github/scripts/check-boundaries.mjs has to allow it), or do not import it.");
        } else if (DEV_ONLY[name]?.includes(dependency) && isUnder(file, src)) {
          fail(file, index, text, `imports @penelope/${dependency} from src/: docs/architecture.md's "依存の向き" ` +
            `lets @penelope/${name} use it in development only. Import it from the tests or the dev server.`);
        }
      }
    }
  }
}

backendNames();
receiversWords();
contractBase();
const packages = workspacePackages();
direction(packages);
declaredImports(packages);

if (failures.length) {
  for (const failure of failures) console.log(failure);
  console.log(`${failures.length} crossing(s) of the lines between the parts (ADR-0108, docs/architecture.md).`);
  process.exit(1);
}
console.log("boundaries: no package crosses the lines of ADR-0108 and docs/architecture.md");
