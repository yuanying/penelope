import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const script = fileURLToPath(new URL("sandbox-base.mjs", import.meta.url));
const recipe = `# syntax=docker/dockerfile:1
# BEGIN sandbox-base
FROM node:24 AS sandbox-base
# END sandbox-base
FROM sandbox-base AS sandbox
`;

function checkout(t) {
  const dir = mkdtempSync(join(tmpdir(), "sandbox-base-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  mkdirSync(join(dir, "packages/runner/image"), { recursive: true });
  mkdirSync(join(dir, "packages/drawer/image"), { recursive: true });
  writeFileSync(join(dir, "Dockerfile"), recipe);
  writeFileSync(join(dir, "packages/runner/image/fetch-tools.sh"), "echo tools\n");
  writeFileSync(join(dir, "packages/drawer/image/requirements.txt"), "numpy\n");
  return dir;
}

function inputs(cwd, ...args) {
  return execFileSync(process.execPath, [script, ...args], { cwd, encoding: "utf8" }).trim();
}

test("pinning the application to a published base preserves the build's input fingerprint", (t) => {
  const dir = checkout(t);
  const published = inputs(dir, "context");
  writeFileSync(join(dir, "Dockerfile"), recipe.replace("FROM sandbox-base", `FROM example.com/base@sha256:${"a".repeat(64)}`));
  assert.equal(inputs(dir), published);
});

test("a new parent image invalidates the published input fingerprint", (t) => {
  const dir = checkout(t);
  const published = inputs(dir);
  writeFileSync(join(dir, "Dockerfile"), recipe.replace("node:24", "node:25"));
  assert.notEqual(inputs(dir), published);
});

test("a dependency change invalidates the fingerprint even with the same Dockerfile", (t) => {
  const dir = checkout(t);
  const published = inputs(dir);
  writeFileSync(join(dir, "packages/drawer/image/requirements.txt"), "numpy==2.3.0\n");
  assert.notEqual(inputs(dir), published);
});

test("an incomplete base definition produces no usable fingerprint", (t) => {
  const cwd = checkout(t);
  writeFileSync(join(cwd, "Dockerfile"), recipe.replace("# END sandbox-base", ""));
  const result = spawnSync(process.execPath, [script], { cwd, encoding: "utf8" });
  assert.notEqual(result.status, 0);
  assert.equal(result.stdout, "");
});
