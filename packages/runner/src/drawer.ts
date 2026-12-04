import { randomBytes } from "node:crypto";
import { setTimeout as sleep } from "node:timers/promises";

import type { DrawerWork, Framed, HouseStockProgress, HouseStockProgressWithOrders, HouseStockUpload, PoseTrialReport } from "@penelope/contract";

import type { HouseConnection } from "./house.ts";
import {
  type Counts, type DrawInput, type Job, type Stock, type StockPlan, desiredKey, jobKey, matchingJob, planStock, readAvatarTree, sameSource, targetKey, trialJob,
} from "./drawer-plan.ts";

export type { DrawInput } from "./drawer-plan.ts";
export type Drawing = { frames?: Framed<string>; sample?: string } | { rejected: string };

type Settings = { backend: { url: string; token: string }; house: HouseConnection; memory: string; counts: Counts };
type Dependencies = {
  draw: (input: DrawInput, signal: AbortSignal) => Promise<Drawing>;
  fetch?: typeof fetch;
  now?: () => number;
  delay?: (ms: number, signal: AbortSignal) => Promise<void>;
  log?: (line: string) => void;
};

type Pending = {
  path: string;
  body: string;
  job: Job;
  retryAt: number;
  delay: number;
  syncRev?: number;
};

type StockView = { work: DrawerWork | undefined; stock: Stock; plan: StockPlan | undefined };
type Progress = { orderBody?: string; sent?: { body: string; at: number } };

const STOCK = "/v1/agent/stock";
const PROGRESS = `${STOCK}/progress`;
const WORK = "/v1/drawer/work";
const TRIALS = "/v1/drawer/trials";
const PROGRESS_MS = 15_000;
const FAILED_MS = 30 * 60_000;
const doubled = (ms: number, first: number, max: number) => Math.min(ms ? ms * 2 : first, max);
const availableBytes = (stock: Stock) => stock.max_size - stock.size;
const transient = (status: number) => status === 0 || status === 408 || status === 429 || status >= 500;

function pictureId(now: number): string {
  const bytes = randomBytes(16);
  bytes.writeUIntBE(now, 0, 6);
  bytes[6] = (bytes[6]! & 15) | 0x70;
  bytes[8] = (bytes[8]! & 63) | 0x80;
  const h = bytes.toString("hex");
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
}

export class Drawer {
  private readonly settings: Settings;
  private readonly fetch: typeof fetch;
  private readonly now: () => number;
  private readonly delay: (ms: number, signal: AbortSignal) => Promise<void>;
  private readonly draw: Dependencies["draw"];
  private readonly log: NonNullable<Dependencies["log"]>;
  private avatar: Awaited<ReturnType<typeof readAvatarTree>>;
  private revision: string | null = null;
  private readonly failed = new Map<string, { job: Exclude<Job, { kind: "trial" }>; until: number }>();
  private desired: string | undefined;
  private retries = 0;
  private houseRetryAt = 0;
  private houseDelay = 0;
  private backendRetryAt = 0;
  private backendDelay = 0;
  private rendererRetryAt = 0;
  private rendererDelay = 0;
  private fullAt: number | undefined;
  private pending: Pending | undefined;
  private trialReport: { id: string; report: PoseTrialReport; retryAt: number } | undefined;
  private progress: Progress = {};
  private progressSending: Promise<void> | undefined;

  constructor(settings: Settings, deps: Dependencies) {
    this.settings = settings;
    this.draw = deps.draw;
    this.fetch = deps.fetch ?? fetch;
    this.now = deps.now ?? Date.now;
    this.delay = deps.delay ?? ((ms, signal) => sleep(ms, undefined, { signal }));
    this.log = deps.log ?? ((line) => process.stderr.write(`drawer: ${line}\n`));
  }

  async run(signal: AbortSignal): Promise<void> {
    const heartbeat = setInterval(() => {
      if (this.progress.orderBody && !this.progressSending) void this.sendProgress(this.progress.orderBody, signal, true);
    }, PROGRESS_MS).unref();
    try {
      while (!signal.aborted) await this.reconcile(signal);
    } catch (error) {
      if (!signal.aborted) throw error;
    } finally {
      clearInterval(heartbeat);
      await this.progressSending;
    }
  }

  private async reconcile(signal: AbortSignal): Promise<void> {
    const [work, stock] = await Promise.all([this.readWork(signal), this.readStock(signal)]);
    if (signal.aborted) return;
    if (work && work.avatar_revision !== this.revision) {
      try {
        this.avatar = work.avatar_revision ? await readAvatarTree(this.settings.memory, work.avatar_revision, signal) : undefined;
        this.revision = work.avatar_revision;
      } catch {
        this.avatar = undefined;
        this.revision = null;
        this.log("committed avatar unreadable");
      }
    }
    const now = this.now();
    const desired = work ? desiredKey(work, this.avatar) : this.desired;
    const plan = work && stock && this.avatar ? planStock(this.avatar, work.mood_face ?? "neutral", stock, this.settings.counts) : undefined;
    for (const [key, { job, until }] of this.failed) {
      const order = job.kind === "stock" && job.target.slot === "order";
      if (until <= now || (stock && stock.retries !== this.retries) || (!order && desired !== this.desired) ||
          (plan && (order || job.kind === "sample") && !matchingJob(plan, job))) this.failed.delete(key);
    }
    this.desired = desired;
    if (stock) {
      this.retries = stock.retries;
      if (this.fullAt !== undefined && ("orders" in stock || availableBytes(stock) > this.fullAt)) this.fullAt = undefined;
    }
    const view = stock && { work, stock, plan };
    const order = work?.trials[0];
    if (this.trialReport && work && this.trialReport.id !== order?.id) this.trialReport = undefined;

    if (this.pending) {
      const pending = this.pending;
      if (work && this.obsolete(pending, work, stock, plan)) {
        this.pending = undefined;
      } else if (work && now >= pending.retryAt && (pending.job.kind === "trial" || stock) &&
          (pending.syncRev === undefined || pending.syncRev !== stock?.rev || now >= pending.retryAt + 25_000)) {
        if (view && "orders" in view.stock) await this.publish(view, pending.job, signal);
        await this.deliver(pending, stock, signal);
        return;
      } else {
        if (view) await this.publish(view, pending.job, signal);
        await this.wait(work, stock, signal);
        return;
      }
    }
    if (this.trialReport && now >= this.trialReport.retryAt && work) {
      if (view && "orders" in view.stock) await this.publish(view, undefined, signal);
      await this.reportTrial(this.trialReport.id, this.trialReport.report, signal);
      return;
    }
    if (order && !this.trialReport) {
      const trial = trialJob(this.avatar, order);
      if (view && "orders" in view.stock) await this.publish(view, undefined, signal);
      if (!trial || now < this.rendererRetryAt) {
        await this.reportTrial(order.id, { agent: "main", state: trial ? "unavailable" : "stale" }, signal);
        return;
      }
      const status = await this.reportTrial(trial.id, { agent: "main", state: "drawing" }, signal);
      if (status === 204) await this.paint(view, trial, signal);
      return;
    }
    if (view?.plan && now >= this.rendererRetryAt) {
      const full = this.stockFull(view.stock);
      for (const item of view.plan.ordered) {
        const next = "candidates" in item ? full ? undefined : item.candidates[0] : item;
        if (next && !this.failed.has(jobKey(next))) {
          await this.paint(view, next, signal);
          return;
        }
      }
    }
    if (view) await this.publish(view, undefined, signal);
    await this.wait(work, stock, signal);
  }

  private stockFull(stock: Stock): boolean {
    return "orders" in stock ? stock.stock_full : this.fullAt !== undefined;
  }

  private obsolete({ job, path }: Pending, work: DrawerWork, stock: Stock | undefined, plan: StockPlan | undefined): boolean {
    const avatar = this.avatar;
    if (!avatar || avatar.figure !== job.source.figure) return true;
    if (job.kind === "trial") {
      const order = work.trials.find(({ id }) => id === job.id);
      return !order || !sameSource(order.source, job.source) || !trialJob(avatar, order);
    }
    if (!stock) return false;
    if (job.kind === "stock") {
      const id = path.split("/").at(-1);
      if (this.stockFull(stock) || stock.pictures.some((pic) => pic.id === id)) return true;
    }
    return !plan || !matchingJob(plan, job);
  }

  private markFailed(job: Exclude<Job, { kind: "trial" }>): void {
    this.failed.set(jobKey(job), { job, until: this.now() + FAILED_MS });
  }

  private async paint(view: StockView | undefined, job: Job, signal: AbortSignal): Promise<void> {
    const started = this.now();
    if (view) await this.publish(view, job, signal, !("orders" in view.stock));
    let beat: Promise<unknown> = Promise.resolve();
    const heartbeat = setInterval(() => {
      beat = Promise.all([view && !("orders" in view.stock) ? this.publish(view, job, signal, true) : undefined, this.readWork(signal)]);
    }, PROGRESS_MS).unref();
    try {
      let image: Drawing | undefined;
      for (let i = 0; i < this.settings.counts.attempts && !signal.aborted; i++) {
        image = await this.draw(job, signal);
        if (!("rejected" in image)) break;
        this.log(`${jobKey(job)} rejected ${image.rejected}`);
      }
      if (signal.aborted) return;
      this.rendererDelay = this.rendererRetryAt = 0;
      if (!image || "rejected" in image) {
        if (job.kind === "trial") await this.reportTrial(job.id, { agent: "main", state: "failed" }, signal);
        else this.markFailed(job);
        return;
      }
      const seconds = (this.now() - started) / 1000;
      this.log(`${jobKey(job)} drawn in ${seconds.toFixed(1)}s`);
      if (job.kind === "trial" && image.frames && image.sample) {
        const report: PoseTrialReport = { agent: "main", state: "done", seconds, source: job.source, sample: image.sample, ...image.frames };
        this.keep(job, `${TRIALS}/${job.id}`, report);
      } else if (job.kind === "sample" && image.sample) {
        this.keep(job, `/v1/wardrobe/samples/${job.path}`, { agent: "main", data: image.sample });
      } else if (job.kind === "stock" && image.frames) {
        const upload: HouseStockUpload = { ...job.label, ...image.frames,
          ...(job.replaces ? { replaces: job.replaces } : {}), ...(job.target.slot === "order" ? { order_id: job.target.order_id } : {}) };
        this.keep(job, `${STOCK}/pictures/${pictureId(this.now())}`, upload);
      } else throw new Error("incomplete drawing");
    } catch {
      if (signal.aborted) return;
      this.log(`${jobKey(job)} renderer unavailable`);
      this.rendererDelay = doubled(this.rendererDelay, 30_000, 600_000);
      this.rendererRetryAt = this.now() + this.rendererDelay;
      if (job.kind === "trial") await this.reportTrial(job.id, { agent: "main", state: "unavailable" }, signal);
    } finally {
      clearInterval(heartbeat);
      await beat;
    }
  }

  private keep(job: Job, path: string, value: unknown): void {
    this.pending = { job, path, body: JSON.stringify(value), retryAt: 0, delay: 0 };
  }

  private async deliver(pending: Pending, stock: Stock | undefined, signal: AbortSignal): Promise<void> {
    const { job, path, body } = pending;
    const via = job.kind === "stock" ? "house" : "backend";
    const response = await this.request(via, path, signal, body, 60);
    const status = response?.status ?? 0;
    this.log(`${via} ${job.kind} ${status}`);
    if (job.kind === "stock" && stock && status === 507) {
      if (!("orders" in stock)) this.fullAt = availableBytes(stock);
    } else if (job.kind === "stock" && stock && status === 409) {
      const data = await response?.json().catch(() => undefined) as { error?: string } | undefined;
      if (data?.error === "stale-source" || data?.error === "stale-outfit") {
        pending.syncRev = stock.rev;
        pending.retryAt = this.now();
        return;
      }
      if (data?.error !== "stale-order" || job.target.slot !== "order") this.markFailed(job);
    } else if (job.kind === "stock" && status === 410) {
      const data = await response?.json().catch(() => undefined) as { error?: string } | undefined;
      if (data?.error === "picture-expired") this.markFailed(job);
    } else if (transient(status)) {
      pending.delay = doubled(pending.delay, 2_000, 30_000);
      pending.retryAt = this.now() + pending.delay;
      delete pending.syncRev;
      await response?.body?.cancel().catch(() => {});
      return;
    } else if (status >= 400 && status !== 404 && status !== 410 && job.kind !== "trial") {
      this.markFailed(job);
    }
    await response?.body?.cancel().catch(() => {});
    this.pending = undefined;
    if (job.kind === "trial" && status >= 400 && status < 500 && status !== 404 && status !== 409 && status !== 410) {
      await this.reportTrial(job.id, { agent: "main", state: "failed" }, signal);
    }
  }

  private async reportTrial(id: string, report: PoseTrialReport, signal: AbortSignal): Promise<number> {
    const response = await this.request("backend", `${TRIALS}/${encodeURIComponent(id)}`, signal, JSON.stringify(report));
    const status = response?.status ?? 0;
    this.log(`backend trial ${status}`);
    await response?.body?.cancel().catch(() => {});
    this.trialReport = status === 204 || status === 404 || status === 409 ? undefined : { id, report, retryAt: this.now() + 2_000 };
    return status;
  }

  private async publish({ work, stock, plan }: StockView, job: Job | undefined, signal: AbortSignal, force = false): Promise<void> {
    const state = this.now() < this.rendererRetryAt ? "unavailable" : job ? "working" : "idle";
    if (!("orders" in stock)) {
      const drawing = job?.kind === "stock" ? jobKey(job) : undefined;
      const itemState = (key: string) => key === drawing ? "drawing" : this.failed.has(key) ? "failed" : "queued";
      const items: HouseStockProgress["items"] = (plan?.slots ?? []).flatMap(({ target, candidates }) =>
        candidates.length ? [{ target, state: itemState(targetKey(target)) }] : []);
      await this.sendProgress(JSON.stringify({ state, items }), signal, force);
      return;
    }
    const byTarget = new Map<string, HouseStockProgressWithOrders["items"][number]>();
    if (plan) {
      const drawing = !stock.stock_full && job?.kind === "stock" ? matchingJob(plan, job) : undefined;
      if (drawing?.kind === "stock") byTarget.set(jobKey(drawing), { target: drawing.target, state: "drawing" });
      for (const item of plan.ordered) {
        if (!("candidates" in item) || !item.candidates.length) continue;
        const key = targetKey(item.target);
        const failed = this.failed.has(key);
        if (stock.stock_full && (!failed || item.target.slot === "order")) continue;
        if (!byTarget.has(key)) byTarget.set(key, { target: item.target, state: failed ? "failed" : "queued" });
      }
    }
    const items = [...byTarget.values()];
    const { current, other, named } = this.settings.counts;
    const report: HouseStockProgressWithOrders = {
      state, targets: { current_mood: current, other_moods: other, named },
      avatar_revision: plan ? this.revision : null, mood_face: work?.mood_face ?? "neutral",
      items: [...items.filter(({ state }) => state !== "failed"), ...items.filter(({ state }) => state === "failed")],
    };
    this.progress.orderBody = JSON.stringify(report);
    await this.sendProgress(this.progress.orderBody, signal, force);
  }

  private async sendProgress(body: string, signal: AbortSignal, force: boolean): Promise<void> {
    const progress = this.progress;
    if (this.progressSending) await this.progressSending;
    const now = this.now();
    if (signal.aborted || this.progress !== progress || (!force && progress.sent?.body === body && now - progress.sent.at < PROGRESS_MS)) return;
    this.progressSending = this.request("house", PROGRESS, signal, body, 4).then(async (response) => {
      if (response?.status === 204) progress.sent = { body, at: now };
      else if (!signal.aborted) this.log(`house progress ${response?.status ?? 0}`);
      await response?.body?.cancel().catch(() => {});
    });
    try { await this.progressSending; }
    finally { this.progressSending = undefined; }
  }

  private async request(via: "backend" | "house", path: string, signal: AbortSignal, body?: string, seconds = 10): Promise<Response | undefined> {
    const endpoint = via === "house" ? { url: this.settings.house.origin.href.replace(/\/$/, ""), token: this.settings.house.token } : this.settings.backend;
    try {
      return await this.fetch(`${endpoint.url.replace(/\/+$/, "")}${path}`, {
        method: body === undefined ? "GET" : "PUT",
        headers: { authorization: `Bearer ${endpoint.token}`, ...(body === undefined ? {} : { "content-type": "application/json" }) },
        ...(body === undefined ? {} : { body }),
        signal: AbortSignal.any([signal, AbortSignal.timeout(seconds * 1000)]), redirect: "error",
      });
    } catch { return undefined; }
  }

  private async readWork(signal: AbortSignal): Promise<DrawerWork | undefined> {
    if (this.now() < this.backendRetryAt) return;
    const response = await this.request("backend", `${WORK}?agent=main`, signal);
    if (response?.ok) {
      const work = await response.json().catch(() => undefined) as DrawerWork | undefined;
      if (work && Number.isSafeInteger(work.rev) && Array.isArray(work.trials)) {
        this.backendDelay = this.backendRetryAt = 0;
        return work;
      }
    } else await response?.body?.cancel().catch(() => {});
    if (signal.aborted) return;
    this.log(`backend work ${response?.status ?? 0}`);
    this.backendDelay = doubled(this.backendDelay, 2_000, 30_000);
    this.backendRetryAt = this.now() + this.backendDelay;
  }

  private async readStock(signal: AbortSignal): Promise<Stock | undefined> {
    if (this.now() < this.houseRetryAt) return;
    const response = await this.request("house", STOCK, signal);
    if (response?.status === 200) {
      const stock = await response.json().catch(() => undefined) as Stock | undefined;
      if (stock && Number.isSafeInteger(stock.rev) && Array.isArray(stock.pictures) && Array.isArray(stock.camera?.waiting_poses) &&
          (!("orders" in stock) || (Array.isArray(stock.orders) && typeof stock.stock_full === "boolean"))) {
        if (!("orders" in stock) && this.progress.orderBody) this.progress = {};
        this.houseDelay = this.houseRetryAt = 0;
        return stock;
      }
    }
    if (signal.aborted) return;
    this.progress = {};
    await response?.body?.cancel().catch(() => {});
    this.log(`house stock ${response?.status ?? 0}`);
    this.houseDelay = response?.status === 404 ? 60_000 : doubled(this.houseDelay, 2_000, 30_000);
    this.houseRetryAt = this.now() + this.houseDelay;
  }

  private async wait(work: DrawerWork | undefined, stock: Stock | undefined, signal: AbortSignal): Promise<void> {
    const cancel = new AbortController();
    const stopped = AbortSignal.any([signal, cancel.signal]);
    const now = this.now();
    const pending = this.pending;
    const deadlines = [this.houseRetryAt, this.backendRetryAt, this.rendererRetryAt, this.trialReport?.retryAt ?? 0, ...Array.from(this.failed.values(), ({ until }) => until)];
    if (pending) deadlines.push(pending.syncRev === undefined ? pending.retryAt : pending.retryAt + 25_000);
    if (stock && "orders" in stock && this.progress.orderBody !== this.progress.sent?.body) {
      deadlines.push(now + 2_000);
    } else if (stock && !("orders" in stock) && (pending || now < this.rendererRetryAt)) {
      const refreshAt = (this.progress.sent?.at ?? 0) + PROGRESS_MS;
      deadlines.push(refreshAt > now ? refreshAt : now + 2_000);
    }
    const until = Math.min(...deadlines.filter((at) => at > now));
    const waiting: Promise<unknown>[] = [];
    const poll = async (via: "backend" | "house", path: string, seconds: number) => {
      const response = await this.request(via, path, stopped, undefined, seconds + 5);
      if (via === "house" && response?.status !== 200 && !stopped.aborted) this.progress = {};
      await response?.body?.cancel().catch(() => {});
      if (transient(response?.status ?? 0) && !stopped.aborted) await this.delay(2_000, stopped);
    };
    if (work) waiting.push(poll("backend", `${WORK}?agent=main&after=${work.rev}&wait=60`, 60));
    if (stock) waiting.push(poll("house", `${STOCK}?after=${stock.rev}&wait=25`, 25));
    if (until < Infinity || !waiting.length) waiting.push(this.delay(Math.min(until - now, 60_000), stopped));
    try { await Promise.race(waiting); }
    finally { cancel.abort(); }
  }
}