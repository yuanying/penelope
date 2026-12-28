import { setTimeout } from "node:timers/promises";
import { workerData } from "node:worker_threads";

import { Backend } from "@penelope/sandbox-client";

import type { Config } from "./config.ts";
import { collectUsage } from "./usage.ts";

const config: Pick<Config, "home" | "sessionDir" | "subAgentDir" | "backend"> = workerData;
const backend = new Backend({ ...config.backend, agent: "main", redirect: "error" });
for (;;) {
  await collectUsage(config, backend, console.error);
  await setTimeout(60_000);
}
