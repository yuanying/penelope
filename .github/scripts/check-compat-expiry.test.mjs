// Checks when check-compat-expiry.sh fails a build, on a throwaway git
// repository with a release tag and one marked file.
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const script = join(dirname(fileURLToPath(import.meta.url)), "check-compat-expiry.sh");

// The git of the tests reads no configuration of the machine it runs on.
const env = {
  ...process.env,
  GIT_CONFIG_GLOBAL: "/dev/null",
  GIT_CONFIG_NOSYSTEM: "1",
  GIT_AUTHOR_NAME: "Someone",
  GIT_AUTHOR_EMAIL: "someone@example.com",
  GIT_COMMITTER_NAME: "Someone",
  GIT_COMMITTER_EMAIL: "someone@example.com",
};

// A repository with one committed file holding the given line, tagged with
// the given release (none when it is null).
function repositoryWith(line, tag) {
  const dir = mkdtempSync(join(tmpdir(), "compat-expiry-"));
  const git = (...args) => execFileSync("git", args, { cwd: dir, env });
  git("init", "--quiet");
  writeFileSync(join(dir, "house.ts"), `export const x = 1;\n${line}\n`);
  git("add", ".");
  git("commit", "--quiet", "-m", "first");
  if (tag) git("tag", tag);
  return dir;
}

function check(dir) {
  return spawnSync("bash", [script, dir], { env, encoding: "utf8" });
}

// A mark whose version has been released is a compatibility branch nobody
// needs any more: the build fails so that a person removes it or extends it.
test("a mark whose version has been released fails", (t) => {
  const dir = repositoryWith("// compat(until: v0.35.0): houses older than v0.34.0 send no protocol", "v0.35.0");
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const { status, stdout } = check(dir);
  assert.notEqual(status, 0);
  assert.match(stdout, /^house\.ts:2: /m);
});

test("a mark whose version is not released yet passes", (t) => {
  const dir = repositoryWith("// compat(until: v0.35.0): houses older than v0.34.0 send no protocol", "v0.34.2");
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  assert.equal(check(dir).status, 0);
});

// A mark the check cannot read would never expire.
test("a mark without a version or a reason fails", (t) => {
  const dir = repositoryWith("// compat(until: next release): houses older than v0.34.0", "v0.33.0");
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const { status, stdout } = check(dir);
  assert.notEqual(status, 0);
  assert.match(stdout, /^house\.ts:2: /m);
});

// A checkout without the tags (a shallow clone) would pass every mark.
test("a repository without a release tag fails", (t) => {
  const dir = repositoryWith("// compat(until: v0.35.0): houses older than v0.34.0 send no protocol", null);
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  assert.notEqual(check(dir).status, 0);
});
