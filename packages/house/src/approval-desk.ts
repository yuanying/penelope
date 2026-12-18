import { HOUSE_ERRORS, type HouseApprovalAnswer, type HouseApprovalChoice, type HouseApprovalDetail } from "@penelope/contract";

import { acceptedAnswer, answerChoice, relayUpdate } from "./approval-input.ts";
import { detail, type ApprovalRow, type Approvals } from "./approvals.ts";
import type { McpConfig, Person } from "./config.ts";
import { Conflict, NotFound } from "./house.ts";
import { relayRequest, tokenFor } from "./relay.ts";

export class ApprovalUnavailable extends Error {}

type Options = {
  store: Approvals;
  config?: McpConfig;
  send: typeof fetch;
  now: () => number;
  log: (line: string) => void;
  notify: (owner: string) => void;
  signal: AbortSignal;
};

export class ApprovalDesk {
  private readonly options: Options;
  private readonly reading = new Map<string, Promise<void>>();
  private readonly answering = new Map<string, Promise<HouseApprovalAnswer>>();

  constructor(options: Options) {
    this.options = options;
  }

  start(): void {
    const { config, signal, now } = this.options;
    if (!config) return;
    let nextPending = 0;
    const poll = async () => {
      try {
        const at = now();
        const includePending = at >= nextPending;
        const ids = this.options.store.work(config.relay.url, includePending);
        if (includePending) nextPending = at + 60_000;
        for (let i = 0; i < ids.length && !signal.aborted; i += 4) {
          await Promise.all(ids.slice(i, i + 4).map(id => this.refresh(id)));
        }
      } finally {
        if (!signal.aborted) timer = setTimeout(run, 5_000).unref();
      }
    };
    const run = () => void poll().catch(() => this.options.log("house: could not list outstanding approvals"));
    let timer: NodeJS.Timeout | undefined;
    signal.addEventListener("abort", () => clearTimeout(timer), { once: true });
    run();
  }

  private owned(person: Person, id: string): ApprovalRow {
    const row = this.options.store.owned(person, id);
    if (!row) throw new NotFound(HOUSE_ERRORS.notFound);
    return row;
  }

  async get(person: Person, id: string): Promise<HouseApprovalDetail> {
    let row = this.owned(person, id);
    if (row.work === "verify" || row.work === "closed") {
      await this.refresh(id);
      row = this.owned(person, id);
      if (row.work === "verify" || row.work === "closed") throw new ApprovalUnavailable();
    }
    return detail(row, this.options.now());
  }

  async answer(person: Person, id: string, body: unknown): Promise<HouseApprovalAnswer> {
    const row = this.owned(person, id);
    const request = detail(row);
    const choice = answerChoice(body, request.choices);
    if (request.state.status !== "pending" || row.work === "closed" || Date.parse(request.expires_at) <= this.options.now()) {
      throw new Conflict(HOUSE_ERRORS.approvalClosed);
    }
    const sending = this.answering.get(id);
    if (sending) {
      await sending;
      throw new Conflict(HOUSE_ERRORS.approvalClosed);
    }
    if (row.work === "verify" || this.options.config?.relay.url !== row.relay) throw new ApprovalUnavailable();
    this.options.store.awaitState(id, "verify");
    this.reading.delete(id);
    const sent = this.submit(row, choice);
    this.answering.set(id, sent);
    try {
      return await sent;
    } finally {
      this.answering.delete(id);
      void this.refresh(id);
    }
  }

  private async submit(row: ApprovalRow, choice: HouseApprovalChoice): Promise<HouseApprovalAnswer> {
    const { store, now, notify } = this.options;
    try {
      const { status, data } = await this.request(row, "/answer", { choice });
      if (status === 409) {
        store.awaitState(row.id, "closed");
        throw new Conflict(HOUSE_ERRORS.approvalClosed);
      }
      if (status !== 202) throw new ApprovalUnavailable();
      const answer = acceptedAnswer(data, choice);
      if (choice === "deny") store.awaitState(row.id, "closed");
      else {
        store.apply({ ...row, work: "verify" }, { state: { status: "running", choice, answered_at: answer.answered_at } }, now());
      }
      notify(row.owner);
      return answer;
    } catch (error) {
      if (error instanceof Conflict) throw error;
      throw new ApprovalUnavailable();
    }
  }

  private async request(row: ApprovalRow, suffix: string, body?: unknown) {
    const { config, signal, send } = this.options;
    if (!config || config.relay.url !== row.relay) throw new ApprovalUnavailable();
    const token = await tokenFor(config);
    if (!token || signal.aborted) throw new ApprovalUnavailable();
    const url = `${row.relay}/v1/servers/${row.server}/approvals/${row.id}${suffix}`;
    return relayRequest(send, url, token, body, signal);
  }

  private refresh(id: string): Promise<void> | undefined {
    const { store, now, notify, signal } = this.options;
    if (signal.aborted || this.answering.has(id)) return;
    const reading = this.reading.get(id);
    if (reading) return reading;
    const run = async () => {
      const row = store.find(id);
      if (!row?.work) return;
      if (row.work !== "ack") {
        const { status, data } = await this.request(row, "");
        if (signal.aborted || this.reading.get(id) !== task || status !== 200) return;
        const update = relayUpdate(data, detail(row));
        if (!store.apply(row, update, now())) return;
        if (store.current(row)) notify(row.owner);
        if (!update.outcome) return;
      }
      const response = await this.request(row, "/ack", {});
      if (!signal.aborted && response.status === 204) store.acknowledged(id);
    };
    const task = run().catch(() => {
      if (!signal.aborted) this.options.log("house: approval update failed; will retry");
    }).finally(() => {
      if (this.reading.get(id) === task) this.reading.delete(id);
    });
    this.reading.set(id, task);
    return task;
  }
}
