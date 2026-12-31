import { createHmac, randomBytes, randomUUID } from "node:crypto";
import { closeSync, fsyncSync, linkSync, lstatSync, openSync, readFileSync, unlinkSync, writeFileSync } from "node:fs";

import type { Config } from "./config.ts";

type Waits = { quietMs: number; maxMs: number };
export type BatchTiming = Waits | ((seq: number) => Waits);

export function batchTiming({ batch, databasePath }: Pick<Config, "batch" | "databasePath">): BatchTiming {
  const { quiet, max } = batch;
  if (quiet.jitterSeconds === 0 && max.jitterSeconds === 0) return { quietMs: quiet.baseMs, maxMs: max.baseMs };

  const seed = loadSeed(`${databasePath}.batch-seed`);
  const wait = (seq: number, kind: keyof typeof batch) => {
    const { baseMs, jitterSeconds } = batch[kind];
    if (jitterSeconds === 0) return baseMs;
    const count = 2 * jitterSeconds + 1;
    const range = 2 ** 48;
    const limit = range - range % count;
    for (let attempt = 0; ; attempt++) {
      const draw = createHmac("sha256", seed).update(`${seq}:${kind}:${attempt}`).digest().readUIntBE(0, 6);
      if (draw < limit) return baseMs + (draw % count - jitterSeconds) * 1_000;
    }
  };
  return seq => ({ quietMs: wait(seq, "quiet"), maxMs: wait(seq, "max") });
}

const SEED_BYTES = 32;

function loadSeed(file: string): Buffer {
  if (!lstatSync(file, { throwIfNoEntry: false })) {
    const temporary = `${file}.${randomUUID()}.tmp`;
    const fd = openSync(temporary, "wx", 0o600);
    try {
      writeFileSync(fd, randomBytes(SEED_BYTES));
      fsyncSync(fd);
      try {
        linkSync(temporary, file);
      } catch (error) {
        if (!(error instanceof Error && "code" in error && error.code === "EEXIST")) throw error;
      }
    } finally {
      closeSync(fd);
      unlinkSync(temporary);
    }
  }
  const stat = lstatSync(file);
  if (!stat.isFile() || stat.size !== SEED_BYTES) throw new Error(`${file} must be a ${SEED_BYTES}-byte batch seed`);
  return readFileSync(file);
}
