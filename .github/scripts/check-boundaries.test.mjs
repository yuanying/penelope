// Checks when check-boundaries.mjs fails a build, on a throwaway packages/
// that keeps every line until a test adds a file or a dependency.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const script = join(dirname(fileURLToPath(import.meta.url)), "check-boundaries.mjs");

const manifest = (name, dependencies = {}) => JSON.stringify({ name: `@penelope/${name}`, dependencies });

const base = {
  "packages/contract/package.json": manifest("contract"),
  "packages/contract/src/index.ts": 'export * from "./status.ts";\nexport * from "./house/sync.ts";\n',
  "packages/contract/src/status.ts": "export type AgentStatus = { sleep: boolean };\n",
  "packages/contract/src/house/sync.ts": 'import type { AgentStatus } from "../status.ts";\nexport type HouseSync = { status: AgentStatus };\n',
  "packages/backend/package.json": manifest("backend", { "@penelope/contract": "*" }),
  "packages/backend/src/main.ts": 'import type { AgentStatus } from "@penelope/contract";\nexport const status: AgentStatus = { sleep: false };\n',
  "packages/receivers/package.json": manifest("receivers", { "@penelope/contract": "*" }),
  "packages/receivers/src/intake.ts": "export const readIntake = (path: string) => fetch(path);\n",
  "packages/house/package.json": manifest("house", { "@penelope/contract": "*" }),
  "packages/house-web/package.json": manifest("house-web", { "@penelope/contract": "*", "@penelope/house": "*" }),
};

// A repository of the base packages with the given files added or replaced.
function repositoryWith(files) {
  const dir = mkdtempSync(join(tmpdir(), "boundaries-"));
  for (const [path, text] of Object.entries({ ...base, ...files })) {
    mkdirSync(dirname(join(dir, path)), { recursive: true });
    writeFileSync(join(dir, path), text);
  }
  return dir;
}

function check(dir) {
  return spawnSync(process.execPath, [script, dir], { encoding: "utf8" });
}

test("packages that keep every line pass", (t) => {
  const dir = repositoryWith({});
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  assert.equal(check(dir).status, 0, check(dir).stdout);
});

test("a house type in the backend fails", (t) => {
  const dir = repositoryWith({ "packages/backend/src/wardrobe.ts": "export const x = 1;\nexport type HouseWardrobeView = string;\n" });
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const { status, stdout } = check(dir);
  assert.notEqual(status, 0);
  assert.match(stdout, /^packages\/backend\/src\/wardrobe\.ts:2: /m);
});

// Only names count: the house in a comment or a string, and the stored
// activity kind house_reply, are not the backend knowing the house.
test("the house in comments, strings and house_reply passes in the backend", (t) => {
  const dir = repositoryWith({
    "packages/backend/src/record.ts": [
      "// The house reads this through the plugin.",
      'const kind = "house_reply";',
      "const houseReplyIds = new Set<string>([`${kind} of the house`]);",
      "export const view = { house_reply_ids: [...houseReplyIds] };",
    ].join("\n"),
  });
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  assert.equal(check(dir).status, 0, check(dir).stdout);
});

test("a wardrobe port in the receivers' body fails", (t) => {
  const dir = repositoryWith({ "packages/receivers/src/plugin.ts": "export interface ConnectionIO {\n  readWardrobeCatalog(): Promise<string>;\n}\n" });
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const { status, stdout } = check(dir);
  assert.notEqual(status, 0);
  assert.match(stdout, /^packages\/receivers\/src\/plugin\.ts:2: /m);
});

test("the house's words in a receivers plugin pass", (t) => {
  const dir = repositoryWith({ "packages/receivers/src/plugins/house.ts": "export const readWardrobeCatalog = () => 'house';\n" });
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  assert.equal(check(dir).status, 0, check(dir).stdout);
});

test("the contract's base importing a house file fails", (t) => {
  const dir = repositoryWith({
    "packages/contract/src/ui.ts": 'import type { HouseSync } from "./house/sync.ts";\nexport type View = HouseSync;\n',
  });
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const { status, stdout } = check(dir);
  assert.notEqual(status, 0);
  assert.match(stdout, /^packages\/contract\/src\/ui\.ts:1: /m);
});

// npm workspaces hoist every package, so an undeclared import resolves on a
// laptop and in the tests but not where the package is installed alone.
test("importing a package the package.json does not declare fails", (t) => {
  const dir = repositoryWith({ "packages/receivers/test/intake.test.ts": 'import { startHouse } from "@penelope/house";\n' });
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const { status, stdout } = check(dir);
  assert.notEqual(status, 0);
  assert.match(stdout, /^packages\/receivers\/test\/intake\.test\.ts:1: /m);
});

test("declaring a dependency the direction table does not have fails", (t) => {
  const dir = repositoryWith({ "packages/contract/package.json": manifest("contract", { "@penelope/backend": "*" }) });
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const { status, stdout } = check(dir);
  assert.notEqual(status, 0);
  assert.match(stdout, /^packages\/contract\/package\.json: /m);
});

// The house's screen starts a real house in development only: the house is
// not bundled into the screen.
test("the house's screen importing the house from src fails, and from dev passes", (t) => {
  const fromSrc = repositoryWith({ "packages/house-web/src/main.ts": 'import { startHouse } from "@penelope/house";\n' });
  const fromDev = repositoryWith({ "packages/house-web/dev/house.ts": 'import { startHouse } from "@penelope/house";\n' });
  t.after(() => {
    rmSync(fromSrc, { recursive: true, force: true });
    rmSync(fromDev, { recursive: true, force: true });
  });
  const { status, stdout } = check(fromSrc);
  assert.notEqual(status, 0);
  assert.match(stdout, /^packages\/house-web\/src\/main\.ts:1: /m);
  assert.equal(check(fromDev).status, 0, check(fromDev).stdout);
});
