import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const [directory, arch] = process.argv.slice(2);
const base = JSON.parse(readFileSync(0, "utf8")).layers;
assert.ok(base.length > 0, "empty base manifest");

function layers(version) {
  const root = join(directory, version);
  const read = (file) => JSON.parse(readFileSync(join(root, file), "utf8"));
  const blob = ({ digest }) => read(`blobs/${digest.replace(":", "/")}`);
  const index = read("index.json");
  assert.equal(index.manifests.length, 1);
  const manifest = blob(index.manifests[0]);
  const image = blob(manifest.config);
  assert.equal(image.os, "linux");
  assert.equal(image.architecture, arch);
  assert.ok(image.config.Env.includes(`PENELOPE_VERSION=${version}`));
  const digests = manifest.layers.map(layer => layer.digest);
  assert.ok(digests.length > base.length);
  assert.deepEqual(digests.slice(0, base.length), base.map(layer => layer.digest));
  console.log(`${version}: ${index.manifests[0].digest}, inherited ${base.length} of ${digests.length} layers`);
  return new Map(manifest.layers.map(layer => [layer.digest, layer.size]));
}

const previous = layers("previous");
const current = layers("current");
let added = 0;
let aboveBase = 0;
for (const [digest, size] of current) {
  if (!previous.has(digest)) added += size;
  if (!base.some(layer => layer.digest === digest)) aboveBase += size;
}
console.log(`linux/${arch}: ${added} new compressed bytes, ${aboveBase} compressed bytes above the base`);
assert.ok(added < 100_000_000, "sandbox update reaches 100 MB");
