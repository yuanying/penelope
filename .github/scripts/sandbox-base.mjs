import { execFileSync } from "node:child_process";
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
const inputs = `sha256:${createHash("sha256").update(JSON.stringify(files)).digest("hex")}`;
const directory = process.argv[2];
if (directory === "--check-pin") {
  const pin = dockerfile.match(/^# sandbox-base revision: ([0-9a-f]{40})\nFROM ghcr\.io\/yuanying\/penelope-sandbox-base@(sha256:[0-9a-f]{64}) AS sandbox$/m);
  if (!pin) throw new Error("Expected the sandbox base revision and index digest in Dockerfile");
  const [, revision, digest] = pin;
  const images = JSON.parse(execFileSync("docker", [
    "buildx", "imagetools", "inspect", "--format", "{{json .Image}}", `ghcr.io/yuanying/penelope-sandbox-base@${digest}`,
  ], { encoding: "utf8", timeout: 60000 }));
  for (const platform of ["linux/amd64", "linux/arm64"]) {
    const labels = images[platform]?.config?.Labels;
    const published = labels?.["io.github.yuanying.penelope.sandbox-base-inputs"];
    if (labels?.["org.opencontainers.image.source"] !== "https://github.com/yuanying/penelope" ||
        labels["org.opencontainers.image.revision"] !== revision || !/^sha256:[0-9a-f]{64}$/.test(published)) {
      throw new Error(`Cannot verify the published sandbox base for ${platform}`);
    }
    if (inputs !== published) {
      console.error(`${platform}: published ${published}, checkout ${inputs}`);
      process.exit(2);
    }
  }
  console.log(`DIGEST=${digest}\nREVISION=${revision}`);
  process.exit(0);
}
if (directory) {
  mkdirSync(directory);
  for (const [name, content] of Object.entries(files)) {
    const path = join(directory, name);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, content);
  }
}
console.log(inputs);
