import { globSync, readFileSync } from 'node:fs';

const { include, limits } = JSON.parse(readFileSync('resident-docs.json', 'utf8'));
const documents = new Set(globSync(include));
const lines = new Map();

function fail(message) {
  console.error(message);
  process.exitCode = 1;
}

if (!documents.size) fail('No resident documents matched');
for (const path of Object.keys(limits)) {
  if (!documents.has(path)) fail(`${path}: not found in scope`);
}
for (const path of [...documents].sort()) {
  const text = readFileSync(path, 'utf8');
  const size = [...text].length;
  const limit = limits[path];
  if (!Number.isSafeInteger(limit) || limit < 0) fail(`${path}: missing limit (${size} characters)`);
  else if (size > limit) fail(`${path}: ${size} > ${limit}`);

  const body = text.replace(/^---[ \t]*\r?\n[\s\S]*?\n---[ \t]*(?:\r?\n|$)/, '');
  for (const raw of body.split('\n')) {
    const line = raw.trim();
    if ([...line].length < 24) continue;
    if (!lines.has(line)) lines.set(line, new Set());
    lines.get(line).add(path);
  }
}
for (const [line, paths] of lines) {
  if (paths.size > 1) console.warn(`Shared by ${[...paths].join(', ')}: ${line}`);
}
