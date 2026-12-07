import { mkdir, readdir, readFile, rename, writeFile } from "node:fs/promises";
import { join } from "node:path";

export interface Pending<Payload> {
  id: string;
  summary: string;
  payload: Payload;
}

export function summaryLine(text: string): string {
  return [...text.split("\n")[0]!.trim()].slice(0, 200).join("");
}

interface OutboxOptions<Record> {
  root: string;
  file: string;
  label: string;
  key: (record: Record) => string;
  log: (line: string) => void;
  retryMs: number;
  signal: AbortSignal;
}

const RETRY_MAX_MS = 30_000;

export class Outbox<Record> {
  private readonly options: OutboxOptions<Record>;
  private readonly writes = new Map<string, Promise<void>>();
  private readonly deliveries = new Map<unknown[], Promise<void>>();

  constructor(options: OutboxOptions<Record>) {
    this.options = options;
  }

  dir(key: string): string {
    return join(this.options.root, key);
  }

  prepare(): Promise<string | undefined> {
    return mkdir(this.options.root, { recursive: true });
  }

  async *restore(): AsyncGenerator<[string, Record]> {
    let keys: string[];
    try {
      keys = await readdir(this.options.root);
    } catch {
      return;
    }
    for (const key of keys.sort()) {
      let record: Record;
      try {
        record = JSON.parse(await readFile(join(this.dir(key), this.options.file), "utf8")) as Record;
      } catch (error) {
        const reason = error instanceof Error ? error.message : String(error);
        this.options.log(`${this.options.label} ${key} left out: its record cannot be read: ${reason}`);
        continue;
      }
      yield [key, record];
    }
  }

  save(record: Record): Promise<void> {
    const key = this.options.key(record);
    const path = join(this.dir(key), this.options.file);
    const text = `${JSON.stringify(record)}\n`;
    const next = (this.writes.get(key) ?? Promise.resolve())
      .catch(() => undefined)
      .then(async () => {
        await writeFile(`${path}.tmp`, text, { mode: 0o600 });
        await rename(`${path}.tmp`, path);
      });
    this.writes.set(key, next);
    return next;
  }

  saved(key: string): Promise<void> | undefined {
    return this.writes.get(key);
  }

  async settleWrites(): Promise<void> {
    await Promise.allSettled(this.writes.values());
  }

  delivering(queue: unknown[]): Promise<void> | undefined {
    return this.deliveries.get(queue);
  }

  deliver<Entry>(queue: Entry[], delivery: {
    send: (entry: Entry) => Promise<void>;
    accepted: (entry: Entry) => Promise<void>;
    failed: (entry: Entry, error: unknown) => void;
  }): Promise<void> | undefined {
    const { signal, retryMs } = this.options;
    if (this.deliveries.has(queue) || queue.length === 0 || signal.aborted) return;
    const task = (async () => {
      let failures = 0;
      try {
        while (queue.length > 0 && !signal.aborted) {
          const entry = queue[0]!;
          try {
            await delivery.send(entry);
          } catch (error) {
            failures++;
            delivery.failed(entry, error);
            await sleep(Math.min(retryMs * 2 ** (failures - 1), RETRY_MAX_MS), signal);
            continue;
          }
          failures = 0;
          queue.shift();
          await delivery.accepted(entry);
        }
      } finally {
        this.deliveries.delete(queue);
      }
    })();
    this.deliveries.set(queue, task);
    return task;
  }
}

function sleep(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    if (signal.aborted) return resolve();
    const timer = setTimeout(resolve, ms);
    signal.addEventListener("abort", () => {
      clearTimeout(timer);
      resolve();
    }, { once: true });
  });
}
