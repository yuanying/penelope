// A client of the backend's API for the sandbox (docs/sandbox-api.md). Every
// request carries the agent and the surrogate token; the Sentinel puts the
// real token in its place.

import type {
  A2AReplyRequest,
  A2AReplyResponse,
  Activity,
  AgentId,
  AgentStatus,
  ClaudeLimitReportRequest,
  ConsoleAvailability,
  PartialsRequest,
  DrawerWork,
  JobEventRequest,
  MemoryRepairRequest,
  ModelCatalog,
  ModelSelectionResponse,
  MoodRequest,
  Outfit,
  OutfitAddRequest,
  OutfitEditRequest,
  OutfitRef,
  PollResponse,
  Pose,
  PoseAddRequest,
  PoseEditRequest,
  PoseRef,
  Sampled,
  TrialReport,
  Schedule,
  ScheduleListResponse,
  ScheduleWhen,
  SelfEventRequest,
  SessionRotatedRequest,
  SleepRequest,
  SleepResponse,
  SubAgentStatus,
  TurnEndRequest,
  UsageReportRequest,
  WardrobeResponse,
} from "@penelope/contract";

export class BackendError extends Error {
  readonly status: number;
  /** The `error` of the failure's body, when it has one. */
  readonly reason: string | undefined;
  /** The backend answered with the status the call expects, but its body could not be read. */
  readonly unreadable: boolean;
  constructor(status: number, message: string, { reason, unreadable = false }: { reason?: string | undefined; unreadable?: boolean } = {}) {
    super(message);
    this.name = "BackendError";
    this.status = status;
    this.reason = reason;
    this.unreadable = unreadable;
  }
}

export interface BackendOptions {
  url: string;
  token: string;
  agent: AgentId;
  fetch?: typeof fetch | undefined;
  /** How a redirect from the backend is taken. By default it is followed. */
  redirect?: RequestRedirect | undefined;
}

export type Without<T> = T extends unknown ? Omit<T, "agent"> : never;

export class Backend {
  private readonly url: string;
  private readonly token: string;
  private readonly fetch: typeof fetch | undefined;
  private readonly redirect: RequestRedirect | undefined;
  readonly agent: AgentId;
  private turns: { last: Promise<void>; prepare?: () => Promise<void> } = { last: Promise.resolve() };

  constructor(options: BackendOptions) {
    this.url = options.url.replace(/\/+$/, "");
    this.token = options.token;
    this.agent = options.agent;
    this.fetch = options.fetch;
    this.redirect = options.redirect;
  }

  /** The same API, called as another agent: a sub-agent's requests carry its name. */
  as(agent: AgentId): Backend {
    const client = new Backend({ url: this.url, token: this.token, agent, fetch: this.fetch, redirect: this.redirect });
    client.turns = this.turns;
    return client;
  }

  /** `GET /v1/events`: waits up to `wait` seconds for events after `after`. */
  async poll(after: number, wait: number, signal?: AbortSignal): Promise<PollResponse> {
    const query = new URLSearchParams({ agent: this.agent, after: String(after), wait: String(wait) });
    return (await this.request("GET", `/v1/events?${query}`, undefined, signal)) as PollResponse;
  }

  async consoleAvailability(signal: AbortSignal): Promise<ConsoleAvailability> {
    const query = new URLSearchParams({ agent: this.agent });
    const answer = await this.request("GET", `/v1/console?${query}`, undefined, signal, 200);
    if (!answer || typeof answer !== "object" || !("enabled" in answer) || typeof answer.enabled !== "boolean") {
      throw new BackendError(200, "invalid console availability", { unreadable: true });
    }
    return { enabled: answer.enabled };
  }

  async partials(parts: PartialsRequest["parts"]): Promise<void> {
    await this.post("/v1/partials", { parts });
  }

  async status(signal: AbortSignal): Promise<AgentStatus> {
    const query = new URLSearchParams({ agent: this.agent });
    return (await this.request("GET", `/v1/status?${query}`, undefined, signal)) as AgentStatus;
  }

  async readModelSelection(signal: AbortSignal): Promise<ModelSelectionResponse> {
    const query = new URLSearchParams({ agent: this.agent });
    return (await this.request("GET", `/v1/model-settings?${query}`, undefined, signal)) as ModelSelectionResponse;
  }

  async reportModels(catalog: ModelCatalog, signal: AbortSignal): Promise<ModelSelectionResponse> {
    return (await this.request("PUT", "/v1/model-settings", { agent: this.agent, ...catalog }, signal)) as ModelSelectionResponse;
  }

  async reportUsage({ report_id, entries }: Without<UsageReportRequest>, signal: AbortSignal): Promise<void> {
    await this.send("POST", "/v1/usage", { agent: this.agent, report_id, entries }, signal, 204);
  }

  async reportClaudeLimit(report: Without<ClaudeLimitReportRequest>, signal: AbortSignal): Promise<void> {
    await this.send("POST", "/v1/claude-limits", { agent: this.agent, ...report }, signal, 204);
  }

  async ack(seqs: number[]): Promise<void> {
    await this.post("/v1/events/ack", { seqs });
  }

  async activity(activities: Activity[]): Promise<void> {
    await this.post("/v1/activity", { activities });
  }

  beforeTurnEnd(prepare: () => Promise<void>): void {
    this.turns.prepare = prepare;
  }

  /** `POST /v1/turns/end`: the backend commits /memory, and records how the turn went (ADR-0038). */
  async turnEnd(end: Without<TurnEndRequest>, afterCommit?: () => Promise<void>): Promise<void> {
    // A sub-agent's turn end commits the entire working tree too. Keep it
    // from committing a curator turn's reference edits before their own commit.
    const next = this.turns.last.then(async () => {
      await this.turns.prepare?.();
      await this.post("/v1/turns/end", end);
      await afterCommit?.();
    });
    this.turns.last = next.catch(() => {});
    await next;
  }

  async commitMemoryRepairs(repair: Without<MemoryRepairRequest>): Promise<void> {
    await this.post("/v1/memory/repairs", repair);
  }

  async sleep(request: Without<SleepRequest>): Promise<SleepResponse> {
    return (await this.post("/v1/sleep", request)) as SleepResponse;
  }

  async setMood(request: Without<MoodRequest>): Promise<void> {
    await this.post("/v1/mood", request);
  }

  async a2aReply(reply: Without<A2AReplyRequest>, signal?: AbortSignal): Promise<A2AReplyResponse> {
    return (await this.post("/v1/a2a/replies", reply, signal)) as A2AReplyResponse;
  }

  async selfEvent(event: Without<SelfEventRequest>): Promise<void> {
    await this.post("/v1/self-events", event);
  }

  /** `POST /v1/job-events`: a background job of the main agent ended. */
  async jobEvent(event: Without<JobEventRequest>): Promise<void> {
    await this.post("/v1/job-events", event);
  }

  /** `POST /v1/agents`: this agent, a sub-agent, was started or closed. */
  async subAgentStatus(status: Without<SubAgentStatus>): Promise<void> {
    await this.post("/v1/agents", status);
  }

  async createSchedule(schedule: { reason: string } & ScheduleWhen): Promise<Schedule> {
    return (await this.post("/v1/schedules", schedule)) as Schedule;
  }

  async listSchedules(): Promise<Schedule[]> {
    const query = new URLSearchParams({ agent: this.agent });
    return ((await this.request("GET", `/v1/schedules?${query}`)) as ScheduleListResponse).schedules;
  }

  async deleteSchedule(id: string): Promise<void> {
    const query = new URLSearchParams({ agent: this.agent });
    await this.request("DELETE", `/v1/schedules/${encodeURIComponent(id)}?${query}`);
  }

  async wardrobe(signal?: AbortSignal): Promise<WardrobeResponse> {
    const query = new URLSearchParams({ agent: this.agent });
    return (await this.request("GET", `/v1/wardrobe?${query}`, undefined, signal, 200)) as WardrobeResponse;
  }

  async addOutfit(outfit: Without<OutfitAddRequest>, signal?: AbortSignal): Promise<OutfitRef> {
    return (await this.request("POST", "/v1/wardrobe/outfits", { agent: this.agent, ...outfit }, signal, 201)) as OutfitRef;
  }

  async editOutfit(id: string, outfit: Without<OutfitEditRequest>, signal?: AbortSignal): Promise<Sampled<Outfit>> {
    return (await this.request("PUT", `/v1/wardrobe/outfits/${encodeURIComponent(id)}`, { agent: this.agent, ...outfit }, signal, 200)) as Sampled<Outfit>;
  }

  async explainWardrobeEditFailure(kind: "outfits" | "poses", id: string, signal?: AbortSignal): Promise<never> {
    await this.send("PUT", `/v1/wardrobe/${kind}/${encodeURIComponent(id)}`, { agent: this.agent }, signal);
    throw new Error("the backend accepted an edit with no fields");
  }

  async removeOutfit(id: string, signal?: AbortSignal): Promise<void> {
    const query = new URLSearchParams({ agent: this.agent });
    await this.send("DELETE", `/v1/wardrobe/outfits/${encodeURIComponent(id)}?${query}`, undefined, signal, 204);
  }

  async wear(outfit_id: string, signal?: AbortSignal): Promise<{ wearing: OutfitRef }> {
    return (await this.request("PUT", "/v1/wardrobe/wearing", { agent: this.agent, outfit_id }, signal, 200)) as { wearing: OutfitRef };
  }

  async addPose(pose: Without<PoseAddRequest>, signal?: AbortSignal): Promise<PoseRef> {
    return (await this.request("POST", "/v1/wardrobe/poses", { agent: this.agent, ...pose }, signal, 201)) as PoseRef;
  }

  async editPose(id: string, pose: Without<PoseEditRequest>, signal?: AbortSignal): Promise<Sampled<Pose>> {
    return (await this.request("PUT", `/v1/wardrobe/poses/${encodeURIComponent(id)}`, { agent: this.agent, ...pose }, signal, 200)) as Sampled<Pose>;
  }

  async removePose(id: string, signal?: AbortSignal): Promise<void> {
    const query = new URLSearchParams({ agent: this.agent });
    await this.send("DELETE", `/v1/wardrobe/poses/${encodeURIComponent(id)}?${query}`, undefined, signal, 204);
  }

  /** `PUT /v1/wardrobe/samples/<path>`: the drawer's sample of `outfits/<id>` or `poses/<id>`, a WebP in base64. */
  async putSample(path: string, data: string, digest: string, signal?: AbortSignal): Promise<void> {
    await this.send("PUT", `/v1/wardrobe/samples/${path}`, { agent: this.agent, data, digest }, signal, 204);
  }

  async drawerWork(signal?: AbortSignal): Promise<DrawerWork> {
    const query = new URLSearchParams({ agent: this.agent });
    return (await this.request("GET", `/v1/drawer/work?${query}`, undefined, signal)) as DrawerWork;
  }

  /** `GET /v1/drawer/work` with `after` and `wait`: returns once the work's `rev` passes `after` or `wait` seconds pass, without reading the work. */
  async waitForDrawerWork(after: number, wait: number, signal?: AbortSignal): Promise<void> {
    const query = new URLSearchParams({ agent: this.agent, after: String(after), wait: String(wait) });
    await this.send("GET", `/v1/drawer/work?${query}`, undefined, signal);
  }

  async reportTrial(id: string, report: Without<TrialReport>, signal?: AbortSignal): Promise<void> {
    await this.send("PUT", `/v1/drawer/trials/${encodeURIComponent(id)}`, { agent: this.agent, ...report }, signal, 204);
  }

  /** `POST /v1/sessions/rotated`: the nightly switch of `seq` was run, its steps as `stages` (ADR-0038). */
  async rotated(rotation: Without<SessionRotatedRequest>): Promise<void> {
    await this.post("/v1/sessions/rotated", rotation);
  }

  private post(path: string, body: object, signal?: AbortSignal): Promise<unknown> {
    return this.request("POST", path, { agent: this.agent, ...body }, signal);
  }

  /** Reads the answer, which must have the status `expect`, or any 2xx without it. */
  private async request(method: string, path: string, body?: object, signal?: AbortSignal, expect?: number): Promise<unknown> {
    const response = await this.answer(method, path, body, signal, expect);
    try {
      const text = await response.text();
      return text ? (JSON.parse(text) as unknown) : undefined;
    } catch {
      throw new BackendError(response.status, `${method} ${path.split("?")[0]}: ${response.status} with an unreadable body`, { unreadable: true });
    }
  }

  /** Like `request`, for an answer whose body is not needed. */
  private async send(method: string, path: string, body?: object, signal?: AbortSignal, expect?: number): Promise<void> {
    const response = await this.answer(method, path, body, signal, expect);
    await response.body?.cancel().catch(() => {});
  }

  private async answer(method: string, path: string, body: object | undefined, signal: AbortSignal | undefined, expect: number | undefined): Promise<Response> {
    const response = await (this.fetch ?? fetch)(`${this.url}${path}`, {
      method,
      headers: {
        authorization: `Bearer ${this.token}`,
        ...(body ? { "content-type": "application/json" } : {}),
      },
      ...(body ? { body: JSON.stringify(body) } : {}),
      ...(this.redirect ? { redirect: this.redirect } : {}),
      ...(signal ? { signal } : {}),
    });
    if (expect === undefined ? response.ok : response.status === expect) return response;
    // The status stands even when the body of the refusal breaks off.
    const text = await response.text().catch(() => "");
    let error: unknown;
    try {
      error = (JSON.parse(text) as { error?: unknown } | null)?.error;
    } catch {
      // Not JSON: keep the text as it came.
    }
    const detail = error ?? text;
    throw new BackendError(response.status, `${method} ${path.split("?")[0]}: ${response.status} ${detail}`.trim(), {
      reason: typeof error === "string" ? error : undefined,
    });
  }
}
