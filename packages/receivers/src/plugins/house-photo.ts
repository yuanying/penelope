import type { HouseOutfitChange, HouseSampleUpload, HouseWardrobeView } from "@penelope/contract";

import { sampleHash } from "../intake.ts";
import type { ConnectionIO } from "../plugin.ts";

type Cursor = {
  after: string;
  context: string | undefined;
  range?: { through: string; nextContext: string | undefined };
};
type Page = { changes: HouseOutfitChange[]; next: Cursor };

export class OutfitFeed {
  private cursor: Cursor | undefined;
  private pending: Page | undefined;
  private reading = false;

  private readonly read: ConnectionIO["readOutfitChanges"];
  constructor(read: ConnectionIO["readOutfitChanges"]) { this.read = read; }

  get changes(): HouseOutfitChange[] | undefined { return this.pending?.changes; }

  synced(proof: unknown, acknowledged: HouseOutfitChange[] | undefined): void {
    if (this.pending && this.pending.changes === acknowledged) {
      this.cursor = this.pending.next;
      this.pending = undefined;
    }
    if (this.pending || this.reading) return;
    const context = typeof proof === "string" && /^[a-zA-Z0-9_-]{1,64}$/.test(proof) ? proof : undefined;
    this.reading = true;
    void this.readPage(context).finally(() => { this.reading = false; });
  }

  private async readPage(context: string | undefined): Promise<void> {
    const cursor = this.cursor;
    const page = await this.read({ after: cursor?.after, through: cursor?.range?.through }).catch(() => undefined);
    if (page === undefined) return;
    if (page === "outfit-cursor-lost") {
      this.cursor = undefined;
      return;
    }
    // Only a proof obtained before a cursor was read can cover changes after it.
    const range = cursor?.range ?? { through: page.through, nextContext: context };
    const next: Cursor = page.next === undefined ? { after: range.through, context: range.nextContext }
      : { after: page.next, context: cursor?.context, range };
    if (page.changes.length === 0) this.cursor = next;
    else {
      const proof = cursor?.context;
      this.pending = { changes: page.changes.map((change) => ({ ...change, ...(proof === undefined ? {} : { context: proof }) })), next };
    }
  }
}

export class WardrobeSamples {
  private wanted = new Set<string>();
  private running: Promise<void> | undefined;
  private transfer: { hash: string; controller: AbortController } | undefined;
  private credential = "";

  private readonly read: ConnectionIO["readWardrobeSample"];
  private readonly endpoint: URL;
  private readonly timeoutMs: number;

  constructor(read: ConnectionIO["readWardrobeSample"], endpoint: URL, timeoutMs: number) {
    this.read = read;
    this.endpoint = endpoint;
    this.timeoutMs = timeoutMs;
  }

  update(view: HouseWardrobeView | null | undefined, missing: unknown, credential: string): void {
    const referenced = new Set([view?.outfit_sample, ...(Array.isArray(view?.named_poses) ? view.named_poses.map((pose) => pose?.sample) : [])]);
    this.wanted = new Set(Array.isArray(missing) ? missing.filter((hash) => sampleHash(hash) && referenced.has(hash)) : []);
    this.credential = credential;
    if (this.transfer && !this.wanted.has(this.transfer.hash)) this.transfer.controller.abort();
    if (this.wanted.size && !this.running) this.running = this.send().finally(() => { this.running = undefined; });
  }

  async stop(): Promise<void> {
    this.update(undefined, undefined, "");
    await this.running;
  }

  private async send(): Promise<void> {
    const attempted = new Set<string>();
    for (;;) {
      const hash = [...this.wanted].find((id) => !attempted.has(id));
      if (hash === undefined) return;
      attempted.add(hash);
      const controller = new AbortController();
      this.transfer = { hash, controller };
      try {
        const sample = await this.read(hash);
        if (!sample || controller.signal.aborted) continue;
        const body: HouseSampleUpload = { data: Buffer.from(sample).toString("base64") };
        const response = await fetch(new URL(`/v1/agent/wardrobe/samples/${hash}`, this.endpoint), {
          method: "PUT", headers: { authorization: `Bearer ${this.credential}`, "content-type": "application/json" },
          body: JSON.stringify(body), redirect: "manual", signal: AbortSignal.any([controller.signal, AbortSignal.timeout(this.timeoutMs)]),
        });
        await response.body?.cancel();
      } catch {
        // The next sync still asks for a sample the house did not store.
      } finally {
        this.transfer = undefined;
      }
    }
  }
}
