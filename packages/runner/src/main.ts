// The runner runs the session with Pi's SDK inside the sandbox, taking the
// events from the backend one turn at a time (ADR-0001, ADR-0002).
//
//   runner run      run until SIGTERM or SIGINT
//   runner version  print the version
import { extname } from "node:path";
import process from "node:process";
import { Worker } from "node:worker_threads";

import { ModelRuntime, SettingsManager } from "@earendil-works/pi-coding-agent";
import { superviseDrawer } from "@penelope/drawer";
import { Backend, houseConnection } from "@penelope/sandbox-client";

import { type Config, ConfigError, readConfig } from "./config.ts";
import { readImageLimits } from "./image-limit.ts";
import { readPromptGuidance } from "./model-catalog.ts";
import { Runner } from "./runner.ts";

export interface Result {
  code: number;
  stdout: string;
  stderr: string;
}

const USAGE = "usage: runner run | runner version\n";

// The version is given by the image (the Dockerfile's VERSION build argument).
export function run(args: readonly string[], env: Readonly<Record<string, string | undefined>>): Result {
  if (args.length === 1 && args[0] === "version") {
    return { code: 0, stdout: `${env.PENELOPE_VERSION ?? "dev"}\n`, stderr: "" };
  }
  return { code: 2, stdout: "", stderr: USAGE };
}

function startUsage({ home, sessionDir, subAgentDir, backend }: Config, signal: AbortSignal): void {
  const failed = () => console.error("usage: 1 worker failed");
  try {
    const worker = new Worker(new URL(`./usage-worker${extname(import.meta.filename)}`, import.meta.url), {
      workerData: { home, sessionDir, subAgentDir, backend },
    });
    worker.on("error", failed);
    worker.unref();
    signal.addEventListener("abort", () => { void worker.terminate(); }, { once: true });
  } catch {
    failed();
  }
}

/** `runner run`: Pi's directory holds the models, the credentials and the settings, as Pi has them. */
async function serve(env: Readonly<Record<string, string | undefined>>): Promise<number> {
  let config;
  try {
    config = readConfig(env);
  } catch (error) {
    if (error instanceof ConfigError) {
      process.stderr.write(`runner: ${error.message}\n`);
      return 2;
    }
    throw error;
  }
  const modelsPath = `${config.agentDir}/models.json`;
  const imageLimits = await readImageLimits(modelsPath);
  const promptGuidance = await readPromptGuidance(modelsPath);
  const modelRuntime = await ModelRuntime.create({
    authPath: `${config.agentDir}/auth.json`,
    modelsPath,
  });
  const house = houseConnection(env);
  if (!house && (env.HOUSE_URL !== undefined || env.HOUSE_TOKEN !== undefined)) {
    process.stderr.write("runner: invalid house settings; set HOUSE_URL and HOUSE_TOKEN together to enable house replies\n");
  }
  const runner = new Runner({
    config,
    ...(house ? { house } : {}),
    backend: new Backend({ url: config.backend.url, token: config.backend.token, agent: config.agent }),
    modelRuntime,
    imageLimits,
    promptGuidance,
    settings: () => SettingsManager.create(config.home, config.agentDir),
  });
  const controller = new AbortController();
  for (const name of ["SIGTERM", "SIGINT"] as const) process.once(name, () => controller.abort());
  const drawer = superviseDrawer(env, controller.signal);
  startUsage(config, controller.signal);
  try {
    await runner.run(controller.signal);
  } finally {
    controller.abort();
    await drawer;
  }
  return 0;
}

if (import.meta.main) {
  const args = process.argv.slice(2);
  if (args.length === 1 && args[0] === "run") {
    process.exitCode = await serve(process.env);
  } else {
    const result = run(args, process.env);
    process.stdout.write(result.stdout);
    process.stderr.write(result.stderr);
    process.exitCode = result.code;
  }
}
