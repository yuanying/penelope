// The drawer's entry (ADR-0096). The runner calls superviseDrawer, which runs
// this file as a child process and starts it again when it stops.

import { fork } from "node:child_process";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath } from "node:url";

import { houseConnection } from "@penelope/sandbox-client";

import { Drawer } from "./drawer.ts";
import { makeRenderer } from "./render.ts";

type Env = Readonly<Record<string, string | undefined>>;

function connection(env: Env) {
  const house = houseConnection(env);
  const url = URL.parse(env.SDCTL_URL ?? "");
  if (env.PENELOPE_DRAWER !== "on" || !house || !url || !["http:", "https:"].includes(url.protocol) ||
      url.username || url.password || url.search || url.hash) return;
  return { house, webui: { url: url.href, ...(env.SDCTL_TOKEN ? { token: env.SDCTL_TOKEN } : {}) } };
}

function count(env: Env, variable: string, fallback: number, minimum: number): number {
  const raw = env[variable];
  if (!raw) return fallback;
  const value = Number(raw);
  if (!/^\d+$/.test(raw) || !Number.isSafeInteger(value) || value < minimum) throw new Error(`invalid ${variable}`);
  return value;
}

function counts(env: Env) {
  return {
    current: count(env, "PENELOPE_STOCK_CURRENT_MOOD", 4, 1),
    other: count(env, "PENELOPE_STOCK_OTHER_MOODS", 1, 0),
    named: count(env, "PENELOPE_STOCK_NAMED", 1, 1),
    attempts: count(env, "PENELOPE_STOCK_ATTEMPTS", 3, 1),
  };
}

export async function superviseDrawer(env: Env, signal: AbortSignal): Promise<void> {
  if (!connection(env)) return;
  try { counts(env); }
  catch (error) {
    process.stderr.write(`drawer: ${(error as Error).message}\n`);
    return;
  }
  let delay = 5000;
  while (!signal.aborted) {
    const started = Date.now();
    const child = fork(fileURLToPath(import.meta.url), [], { env, stdio: ["ignore", "ignore", "inherit", "ipc"] });
    let kill: ReturnType<typeof setTimeout> | undefined;
    const stop = () => {
      child.kill("SIGTERM");
      kill = setTimeout(() => child.kill("SIGKILL"), 4000).unref();
    };
    signal.addEventListener("abort", stop, { once: true });
    await new Promise<void>((resolve) => {
      const done = () => resolve();
      child.once("error", done);
      child.once("close", done);
    });
    clearTimeout(kill);
    signal.removeEventListener("abort", stop);
    if (signal.aborted) return;
    process.stderr.write("drawer: stopped; restarting\n");
    if (Date.now() - started >= 300_000) delay = 5000;
    await sleep(delay, undefined, { signal }).catch(() => {});
    delay = Math.min(delay * 2, 300_000);
  }
}

async function main(env: Env): Promise<void> {
  const endpoints = connection(env);
  if (!endpoints) return;
  const cancel = new AbortController();
  const stop = () => cancel.abort();
  for (const event of ["SIGTERM", "SIGINT", "disconnect"] as const) process.once(event, stop);
  if (!process.connected && process.send) return;
  const { HOME: home, PENELOPE_BACKEND_URL: url, PENELOPE_BACKEND_TOKEN: token } = env;
  if (!home || !url || !token) throw new Error("HOME, PENELOPE_BACKEND_URL and PENELOPE_BACKEND_TOKEN are not all set");
  const memory = env.PENELOPE_MEMORY || "/memory";
  let render: Awaited<ReturnType<typeof makeRenderer>> | undefined;
  const drawer = new Drawer({ backend: { url, token }, house: endpoints.house, memory, counts: counts(env) }, {
    draw: async (input, signal) => {
      render ??= await makeRenderer(home, endpoints.webui);
      return render(input, signal);
    },
  });
  await drawer.run(cancel.signal);
}

if (import.meta.main) {
  try { await main(process.env); }
  catch {
    process.stderr.write("drawer: could not run\n");
    process.exitCode = 1;
  } finally {
    if (process.connected) process.disconnect?.();
  }
}
