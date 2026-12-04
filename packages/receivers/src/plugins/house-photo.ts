import type { HouseOutfitChange, HouseSampleUpload, HouseWardrobeCatalog, HouseWardrobeView } from "@penelope/contract";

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

type CatalogRequest = { revision: string; publish: boolean };
type Transfer = { hash: string } | CatalogRequest;

function transferKey(transfer: Transfer): string {
  return "hash" in transfer ? transfer.hash : `${transfer.publish ? "publish" : "recover"}:${transfer.revision}`;
}

export class WardrobeTransfer {
  private missing: string[] = [];
  private photoSamples = new Set<string | undefined>();
  private request: CatalogRequest | undefined;
  private catalog: HouseWardrobeCatalog | undefined;
  private unsupported = false;
  private running: Promise<void> | undefined;
  private active: { key: string; controller: AbortController } | undefined;
  private credential = "";
  private readonly io: Pick<ConnectionIO, "readWardrobeCatalog" | "readWardrobeSample" | "log">;
  private readonly endpoint: URL;
  private readonly timeoutMs: number;

  constructor(io: WardrobeTransfer["io"], endpoint: URL, timeoutMs: number) {
    this.io = io;
    this.endpoint = endpoint;
    this.timeoutMs = timeoutMs;
  }

  update(view?: HouseWardrobeView | null, missing?: unknown, credential = "", request?: CatalogRequest): void {
    this.missing = Array.isArray(missing) ? [...new Set(missing.filter(sampleHash))] : [];
    this.photoSamples = new Set([view?.outfit_sample, ...(Array.isArray(view?.named_poses) ? view.named_poses.map((pose) => pose?.sample) : [])]);
    this.request = request;
    if (request?.revision !== this.catalog?.avatar_revision || request?.publish) this.catalog = undefined;
    this.credential = credential;
    const wanted = this.wanted();
    const active = this.active;
    if (active && !wanted.some((transfer) => transferKey(transfer) === active.key)) active.controller.abort();
    if (wanted.length && !this.running) this.running = this.send().finally(() => { this.running = undefined; });
  }

  async stop(): Promise<void> {
    this.update();
    await this.running;
  }

  private wanted(): Transfer[] {
    const transfers: Transfer[] = [];
    let extra = false;
    for (const hash of this.missing) {
      if (this.photoSamples.has(hash)) transfers.push({ hash });
      else extra = true;
    }
    if (this.request && (this.request.publish || (extra && !this.catalog))) transfers.push(this.request);
    if (this.catalog && extra) {
      const samples = new Set(this.catalog.outfits.map(({ sample }) => sample));
      for (const hash of this.missing) {
        if (!this.photoSamples.has(hash) && samples.has(hash)) transfers.push({ hash });
      }
    }
    return transfers;
  }

  private async send(): Promise<void> {
    const attempted = new Set<string>();
    for (;;) {
      const transfer = this.wanted().find((item) => !attempted.has(transferKey(item)));
      if (!transfer) return;
      const key = transferKey(transfer);
      attempted.add(key);
      const controller = new AbortController();
      this.active = { key, controller };
      const { signal } = controller;
      try {
        if ("hash" in transfer) {
          const sample = await this.io.readWardrobeSample(transfer.hash);
          if (!sample || signal.aborted) continue;
          const body: HouseSampleUpload = { data: Buffer.from(sample).toString("base64") };
          await this.put(`/v1/agent/wardrobe/samples/${transfer.hash}`, body, signal);
        } else {
          const catalog = await this.io.readWardrobeCatalog(transfer.revision);
          if (signal.aborted || catalog === undefined) continue;
          const unsupported = catalog === "unsupported";
          if (unsupported !== this.unsupported) {
            this.io.log(unsupported ? "backend does not support the wardrobe catalog (404)" : "backend wardrobe catalog support restored");
            this.unsupported = unsupported;
          }
          if (typeof catalog === "string") continue;
          if (transfer.publish && !await this.put("/v1/agent/wardrobe/catalog", catalog, signal)) continue;
          if (!signal.aborted) this.catalog = catalog;
        }
      } catch {
        continue;
      } finally {
        this.active = undefined;
      }
    }
  }

  private async put(path: string, body: HouseSampleUpload | HouseWardrobeCatalog, signal: AbortSignal): Promise<boolean> {
    const response = await fetch(new URL(path, this.endpoint), {
      method: "PUT", headers: { authorization: `Bearer ${this.credential}`, "content-type": "application/json" },
      body: JSON.stringify(body), redirect: "manual", signal: AbortSignal.any([signal, AbortSignal.timeout(this.timeoutMs)]),
    });
    await response.body?.cancel();
    return response.status === 204;
  }
}
