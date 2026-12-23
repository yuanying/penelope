import { setTimeout as delay } from "node:timers/promises";

import { stream } from "./client.ts";
import { openScreen } from "./screen.ts";
import { safeText } from "./text.ts";

async function run(socketPath: string): Promise<void> {
  const quit = new AbortController();
  const { signal } = quit;
  let screen: ReturnType<typeof openScreen> | undefined;
  let backoff = 1000;
  process.stdin.once("end", () => quit.abort());
  process.once("SIGTERM", () => quit.abort());
  try {
    while (!signal.aborted) {
      try {
        for await (const event of stream(socketPath, signal)) {
          if (event.event === "snapshot") backoff = 1000;
          if (screen) screen.receive(event);
          else if (event.event === "snapshot") screen = openScreen(event.data, socketPath, quit);
          else throw new Error("missing console snapshot");
        }
        if (!screen) throw new Error("console stream closed before snapshot");
      } catch (error) {
        if (!screen) throw error;
      }
      if (signal.aborted) break;
      screen.disconnected();
      await delay(backoff, undefined, { signal }).catch(() => {});
      backoff = Math.min(30_000, backoff * 2);
    }
  } finally {
    screen?.stop();
  }
}

const socketPath = process.env.PENELOPE_CONSOLE_SOCKET?.trim();
if (!socketPath) {
  console.error("the console is not enabled in this deployment");
  process.exitCode = 2;
} else if (!process.stdin.isTTY) {
  console.error("standard input must be a terminal (use kubectl exec -it)");
  process.exitCode = 2;
} else {
  try {
    await run(socketPath);
  } catch (error) {
    console.error(safeText(String(error)));
    process.exitCode = 1;
  }
}
