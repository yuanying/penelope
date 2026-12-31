import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

const dockerfile = readFileSync("Dockerfile", "utf8");
const syntax = dockerfile.match(/^# syntax=\S+\n/)?.[0];
const [, begin, base, end, ...rest] = dockerfile.split(/^# (BEGIN|END) sandbox-base\n/m);
if (!syntax || begin !== "BEGIN" || end !== "END" || rest.length !== 1 || !base.trim()) {
  throw new Error("Expected a syntax directive and one complete sandbox-base section in Dockerfile");
}

const files = { Dockerfile: syntax + base };
for (const name of ["packages/runner/image/fetch-tools.sh", "packages/drawer/image/requirements.txt"]) {
  files[name] = readFileSync(name, "utf8");
}
const directory = process.argv[2];
if (directory) {
  mkdirSync(directory);
  for (const [name, content] of Object.entries(files)) {
    const path = join(directory, name);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, content);
  }
}
console.log(`sha256:${createHash("sha256").update(JSON.stringify(files)).digest("hex")}`);
