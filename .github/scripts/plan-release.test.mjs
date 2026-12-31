// Checks which bot changes plan-release.sh releases, on a throwaway git
// repository.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const scripts = dirname(fileURLToPath(import.meta.url));
const script = join(scripts, "plan-release.sh");
const pin = `ghcr.io/yuanying/penelope-sandbox-base@sha256:${"a".repeat(64)}`;
const revision = "b".repeat(40);

// The git of the tests reads no configuration of the machine it runs on.
const env = {
  ...process.env,
  GIT_CONFIG_GLOBAL: "/dev/null",
  GIT_CONFIG_NOSYSTEM: "1",
  GIT_AUTHOR_NAME: "renovate[bot]",
  GIT_AUTHOR_EMAIL: "bot@example.com",
  GIT_COMMITTER_NAME: "renovate[bot]",
  GIT_COMMITTER_EMAIL: "bot@example.com",
};
delete env.GITHUB_OUTPUT;
delete env.GITHUB_STEP_SUMMARY;
delete env.RELEASE_IGNORE;

// A repository tagged v0.1.0, with one commit on top for each of the given
// authors, each changing the given paths.
function repositoryWith(...commits) {
  const dir = mkdtempSync(join(tmpdir(), "plan-release-"));
  const git = (author, ...args) =>
    execFileSync("git", args, { cwd: dir, env: { ...env, GIT_AUTHOR_NAME: author } });
  git("renovate[bot]", "init", "--quiet");
  writeFileSync(join(dir, "Dockerfile"), `# syntax=docker/dockerfile:1
# BEGIN sandbox-base
FROM node:24 AS sandbox-base
# END sandbox-base
# sandbox-base revision: ${revision}
FROM ${pin} AS sandbox
`);
  mkdirSync(join(dir, "packages/runner/image"), { recursive: true });
  mkdirSync(join(dir, "packages/drawer/image"), { recursive: true });
  writeFileSync(join(dir, "packages/runner/image/fetch-tools.sh"), "echo tools\n");
  writeFileSync(join(dir, "packages/drawer/image/requirements.txt"), "numpy\n");
  const inputs = execFileSync(process.execPath, [join(scripts, "sandbox-base.mjs")], { cwd: dir, encoding: "utf8" }).trim();
  const image = { config: { Labels: {
    "org.opencontainers.image.source": "https://github.com/yuanying/penelope",
    "org.opencontainers.image.revision": revision,
    "io.github.yuanying.penelope.sandbox-base-inputs": inputs,
  } } };
  writeFileSync(join(dir, "images.json"), JSON.stringify({ "linux/amd64": image, "linux/arm64": image }));
  writeFileSync(join(dir, "docker"), `#!/bin/sh
case " $* " in
  *" ${pin} "*) cat images.json ;;
  *) exit 1 ;;
esac
`, { mode: 0o755 });
  git("renovate[bot]", "add", ".");
  git("renovate[bot]", "commit", "--quiet", "-m", "first");
  git("renovate[bot]", "tag", "v0.1.0");
  for (const [i, { author, paths }] of commits.entries()) {
    for (const path of paths) {
      mkdirSync(join(dir, dirname(path)), { recursive: true });
      writeFileSync(join(dir, path), `changed ${i}\n`);
    }
    git(author, "add", ".");
    git(author, "commit", "--quiet", "-m", `Change ${i} by ${author}`);
  }
  return dir;
}

// A repository tagged v0.1.0, with one commit by Renovate on top that
// changes the given paths.
function repositoryChanging(paths) {
  return repositoryWith({ author: "renovate[bot]", paths });
}

function plan(dir, ...args) {
  return execFileSync("bash", [script, ...args, dir], {
    env: { ...env, PATH: `${dir}:${env.PATH}`, GITHUB_OUTPUT: join(dir, "output"), GITHUB_STEP_SUMMARY: join(dir, "summary.md") },
    encoding: "utf8",
    stdio: "pipe",
  });
}

test("weekly releases wait for a base that includes the dependency update, even after a manual tag", (t) => {
  const dir = repositoryChanging(["packages/drawer/image/requirements.txt"]);
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  execFileSync("git", ["tag", "v0.1.1"], { cwd: dir, env });
  writeFileSync(join(dir, "go.mod"), "updated\n");
  execFileSync("git", ["add", "go.mod"], { cwd: dir, env });
  execFileSync("git", ["commit", "-m", "Update Go"], { cwd: dir, env });
  assert.match(plan(dir), /^no release: .*sandbox base/);
  assert.equal(readFileSync(join(dir, "output"), "utf8"), "version=\n");
  const summary = readFileSync(join(dir, "summary.md"), "utf8");
  assert.match(summary, /inputs .*differ/);
  assert.match(summary, /publish.*pin/i);
  assert.ok(summary.includes(execFileSync("git", ["rev-parse", "HEAD"], { cwd: dir, env, encoding: "utf8" }).trim()));
});

test("a vulnerability fix is held if one platform has no published inputs", (t) => {
  const dir = repositoryWith({ author: "fraction-vuln-responder[bot]", paths: ["go.mod"] });
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const images = JSON.parse(readFileSync(join(dir, "images.json"), "utf8"));
  delete images["linux/arm64"].config.Labels["io.github.yuanying.penelope.sandbox-base-inputs"];
  writeFileSync(join(dir, "images.json"), JSON.stringify(images));
  plan(dir, "--vuln-fix");
  assert.equal(readFileSync(join(dir, "output"), "utf8"), "version=\n");
  const summary = readFileSync(join(dir, "summary.md"), "utf8");
  assert.match(summary, /could not verify.*sandbox base/i);
  assert.match(summary, /git tag -a v0\.1\.1 /);
});

// The example's image versions follow every release, so releasing for them
// would release every week.
test("Renovate's change to deploy/ alone is not released", (t) => {
  const dir = repositoryChanging(["deploy/kubernetes/example/kustomization.yaml"]);
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  assert.match(plan(dir), /^no release: /);
});

test("Renovate's change to deploy/ and to the code is released", (t) => {
  const dir = repositoryChanging(["deploy/kubernetes/example/kustomization.yaml", "packages/backend/package.json"]);
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  assert.match(plan(dir), /^release v0\.1\.1: /);
});

// The vulnerability responder's fixes go out without a person, as Renovate's
// updates do.
test("fraction-vuln-responder's change to the code alone is released", (t) => {
  const dir = repositoryWith({ author: "fraction-vuln-responder[bot]", paths: ["go.mod"] });
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  assert.match(plan(dir, "--vuln-fix"), /^release v0\.1\.1: /);
});

// A person's change is never released as a bot's: it waits for a tag by hand.
test("a person's commit next to fraction-vuln-responder's holds the release back", (t) => {
  const dir = repositoryWith(
    { author: "fraction-vuln-responder[bot]", paths: ["go.mod"] },
    { author: "Someone", paths: ["packages/backend/package.json"] },
  );
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  assert.match(plan(dir), /^no release: commits since v0\.1\.0 by Someone /);
});

// When a merged fix is held back, the owner has to find in the run which
// commits held it and how to release by hand.
test("a held vulnerability fix lists the person's commits and the commands in the summary", (t) => {
  const dir = repositoryWith(
    { author: "fraction-vuln-responder[bot]", paths: ["go.mod"] },
    { author: "Someone", paths: ["packages/backend/package.json"] },
  );
  const summary = join(dir, "summary.md");
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  plan(dir, "--vuln-fix");
  const text = readFileSync(summary, "utf8");
  assert.match(text, /Change 1 by Someone/);
  assert.doesNotMatch(text, /Change 0 by fraction-vuln-responder/);
  assert.match(text, /git tag -a v0\.1\.1 /);
});

// A run started again after a newer release would plan the version that
// release already took, and push its images over that version's.
test("the next version is not released when its tag already exists elsewhere", (t) => {
  const dir = repositoryChanging(["packages/backend/package.json"]);
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const git = (...args) => execFileSync("git", args, { cwd: dir, env });
  git("checkout", "--quiet", "-b", "newer");
  writeFileSync(join(dir, "newer.txt"), "x\n");
  git("add", ".");
  git("commit", "--quiet", "-m", "Newer change");
  git("tag", "v0.1.1");
  git("checkout", "--quiet", "-");
  assert.match(plan(dir), /^no release: v0\.1\.1 is already tagged/);
});

// Not reaching origin says nothing about whether the version is tagged
// there, so the plan fails rather than releasing a version that may be taken.
test("the plan fails without releasing when origin cannot be reached", (t) => {
  const dir = repositoryChanging(["packages/backend/package.json"]);
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  execFileSync("git", ["remote", "add", "origin", join(dir, "missing")], { cwd: dir, env });
  const output = join(dir, "output");
  assert.throws(() => plan(dir));
  assert.doesNotMatch(readFileSync(output, { encoding: "utf8", flag: "a+" }), /^version=v/m);
});
