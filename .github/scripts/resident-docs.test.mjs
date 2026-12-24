import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

function fixture(t, limits, files) {
  const cwd = mkdtempSync(join(tmpdir(), 'resident-'));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  writeFileSync(join(cwd, 'resident-docs.json'), JSON.stringify({ include: ['*.md'], limits }));
  for (const [name, body] of Object.entries(files)) writeFileSync(join(cwd, name), body, { mode: 0o755 });
  return (script, ...args) => spawnSync(process.execPath, [join(import.meta.dirname, script), ...args], {
    cwd, encoding: 'utf8', env: { PATH: cwd },
  });
}

test('reports the size over budget in Unicode characters', t => {
  const run = fixture(t, { 'a.md': 1 }, { 'a.md': '春🌸' });
  const result = run('check-resident-docs.mjs');
  assert.equal(result.status, 1);
  assert.match(result.stderr, /a.md: 2 > 1/);
});

test('a new document needs its own limit', t => {
  const run = fixture(t, {}, { 'new.md': 'hello' });
  const result = run('check-resident-docs.mjs');
  assert.equal(result.status, 1);
  assert.match(result.stderr, /new.md: missing limit/);
});

test('warns only for shared long body lines without failing the check', t => {
  const body = '---\ndescription: A shared description that is long enough to match.\n---\nShort\nAlways check the result before retrying a write.';
  const run = fixture(t, { 'a.md': 200, 'b.md': 200 }, { 'a.md': body, 'b.md': body });
  const result = run('check-resident-docs.mjs');
  assert.equal(result.status, 0);
  assert.match(result.stderr, /a.md.*b.md.*Always check/);
  assert.doesNotMatch(result.stderr, /description|Short/);
});

function review(t, pi, reviewer = 'other') {
  const run = fixture(t, {}, { before: 'original', after: 'edited', related: 'nearby', pi: `#!/bin/sh\n${pi}` });
  return run('review-resident-docs.mjs', 'writer', reviewer, 'before', 'after', 'related');
}

test('an extension provider can review both versions and related material without tools', t => {
  const result = review(t, `case " $* " in *" --no-extensions "*) exit 2;; esac
case " $* " in *" --no-tools "*) ;; *) exit 2;; esac
read -r data
case "$data" in *original*edited*nearby*) echo findings;; esac`);
  assert.equal(result.stdout, 'findings\n');
  assert.equal(result.status, 0);
});

test('rejects self-review', t => {
  assert.notEqual(review(t, 'echo findings', 'writer').status, 0);
});

test('rejects an empty review', t => {
  assert.notEqual(review(t, 'echo " "').status, 0);
});

test('does not publish a partial review after pi fails', t => {
  const result = review(t, 'echo partial; exit 2');
  assert.notEqual(result.status, 0);
  assert.equal(result.stdout, '');
});
