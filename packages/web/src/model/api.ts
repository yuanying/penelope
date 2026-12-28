// The backend's API for the UI (docs/ui-api.md), over a fetch that the tests
// replace.
import type {
  AgentResponse,
  AgentStatus,
  ConversationLinkResponse,
  Framing,
  MemoryChangeResponse,
  MemoryChangesResponse,
  MemoryCompareResponse,
  MemoryFileDiff,
  MemoryFileResponse,
  MemoryHistoryResponse,
  MemoryOverviewResponse,
  MemorySaveRequest,
  MemorySaveResponse,
  MemorySearchResponse,
  MemoryWriterFilter,
  ModelSelection,
  Outfit,
  OutfitCreateRequest,
  OutfitsResponse,
  OutfitUpdateRequest,
  Pose,
  PoseCreateRequest,
  PosesResponse,
  PoseUpdateRequest,
  RecordDayResponse,
  RecordKind,
  RecordLiveResponse,
  RecordNightResponse,
  RecordResultResponse,
  RecordSeenResponse,
  RecordSubAgentResponse,
  RecordTurnResponse,
  RecordUnseenResponse,
  Sampled,
  SchedulesResponse,
  SettingsResponse,
  SubAgentsResponse,
  Trial,
  TrialRequest,
  UsageRange,
  UsageResponse,
} from "@penelope/contract";

export type Fetch = (input: string | URL | Request, init?: RequestInit) => Promise<Response>;
type RecordStream = Pick<EventSource, "readyState" | "close"> & {
  addEventListener<K extends keyof EventSourceEventMap>(type: K, listener: (event: EventSourceEventMap[K]) => void): void;
};
export type OpenRecordStream = (url: string) => RecordStream;
const openStream: OpenRecordStream = (url) => new EventSource(url);

/** The session is gone or never was: the owner has to log in. */
export class Unauthorized extends Error {}
/** The backend could not be reached. */
export class Unreachable extends Error {}
/** The backend answered with a refusal. */
export class Refused extends Error {
  readonly status: number;
  readonly code: string;

  constructor(status: number, code: string) {
    super(`${status} ${code}`);
    this.status = status;
    this.code = code;
  }
}

export type Api = {
  agent(): Promise<AgentResponse>;
  logout(): Promise<void>;
  status(): Promise<AgentStatus>;
  conversation(): Promise<ConversationLinkResponse>;
  wake(wakeAt: string): Promise<AgentStatus>;
  agents(): Promise<SubAgentsResponse>;
  schedules(): Promise<SchedulesResponse>;
  removeSchedule(id: string): Promise<void>;
  settings(): Promise<SettingsResponse>;
  saveSettings(selection: ModelSelection): Promise<SettingsResponse>;
  saveSubAgentSettings(selection: ModelSelection | null): Promise<SettingsResponse>;
  saveNightSettings(selection: ModelSelection): Promise<SettingsResponse>;
  outfits(): Promise<OutfitsResponse>;
  addOutfit(body: OutfitCreateRequest): Promise<Sampled<Outfit>>;
  editOutfit(id: string, body: OutfitUpdateRequest): Promise<Sampled<Outfit>>;
  removeOutfit(id: string): Promise<void>;
  poses(): Promise<PosesResponse>;
  addPose(body: PoseCreateRequest): Promise<Sampled<Pose>>;
  editPose(id: string, body: PoseUpdateRequest): Promise<Sampled<Pose>>;
  removePose(id: string): Promise<void>;
  startTrial(body: TrialRequest): Promise<Trial>;
  trial(id: string): Promise<Trial>;
  trialImage(id: string, frame: Framing, signal: AbortSignal): Promise<Blob>;
  /** One day of the activity record, newest first, narrowed as asked; today when no day is given. */
  record(query: RecordQuery): Promise<RecordDayResponse>;
  recordLive(signal: AbortSignal): Promise<RecordLiveResponse>;
  recordStream(after: number): ReturnType<OpenRecordStream>;
  recordTurn(id: string): Promise<RecordTurnResponse>;
  /** The whole output of one tool's result in a turn; Refused with 404 when it is gone. */
  recordResult(turn: string, call: string): Promise<RecordResultResponse>;
  recordNight(id: string): Promise<RecordNightResponse>;
  recordSubAgent(name: string, before?: string): Promise<RecordSubAgentResponse>;
  /** How many failures the owner has not seen. */
  recordUnseen(): Promise<RecordUnseenResponse>;
  /** The owner opened the record now: what was unseen until now, and when she opened it before. */
  recordSeen(): Promise<RecordSeenResponse>;
  usage(days: UsageRange): Promise<UsageResponse>;
  memory(tz: string): Promise<MemoryOverviewResponse>;
  memoryFile(path: string, head?: string): Promise<MemoryFileResponse>;
  memoryChanges(writer: MemoryWriterFilter, tz: string, head?: string, before?: string): Promise<MemoryChangesResponse>;
  memoryChange(id: string): Promise<MemoryChangeResponse>;
  memoryDiff(id: string, path: string): Promise<MemoryFileDiff>;
  memoryHistory(path: string, head?: string, before?: string): Promise<MemoryHistoryResponse>;
  memoryCompare(path: string, from: string, to: string): Promise<MemoryCompareResponse>;
  memorySearch(q: string, head?: string): Promise<MemorySearchResponse>;
  memorySave(body: MemorySaveRequest): Promise<MemorySaveResponse>;
};

/** The narrowing of `GET /api/record` (docs/ui-api.md, "活動の記録"). */
export type RecordQuery = { day?: string; tz: string; failed?: boolean; agent?: string; kind?: RecordKind };

const posePath = (id: string) => `/api/poses/${encodeURIComponent(id)}`;
const outfitsPath = "/api/wardrobe/outfits";
const outfitPath = (id: string) => `${outfitsPath}/${encodeURIComponent(id)}`;
const trialsPath = "/api/trials";
const trialPath = (id: string) => `${trialsPath}/${encodeURIComponent(id)}`;
export const outfitSampleUrl = (id: string) => `${outfitPath(id)}/sample`;
export const poseSampleUrl = (id: string) => `${posePath(id)}/sample`;

export function createApi(fetch: Fetch, { onUnauthorized, openRecordStream = openStream }: {
  onUnauthorized: () => void;
  openRecordStream?: OpenRecordStream;
}): Api {
  const call = async (path: string, init: RequestInit = {}, accepted: readonly number[] = []): Promise<Response> => {
    let response: Response;
    try {
      response = await fetch(path, { credentials: "same-origin", ...init });
    } catch (error) {
      throw new Unreachable(error instanceof Error ? error.message : String(error));
    }
    if (response.status === 401) {
      onUnauthorized();
      throw new Unauthorized();
    }
    if (!response.ok && !accepted.includes(response.status)) {
      const body = (await response.json().catch(() => null)) as { error?: unknown } | null;
      throw new Refused(response.status, typeof body?.error === "string" ? body.error : "");
    }
    return response;
  };

  const memory = async <T,>(path: string, params: Record<string, string | undefined> = {}): Promise<T> => {
    const query = new URLSearchParams();
    for (const [key, value] of Object.entries(params)) if (value !== undefined) query.set(key, value);
    return (await call(`/api/memory${path}${query.size === 0 ? "" : `?${query}`}`)).json() as Promise<T>;
  };

  return {
    memory: (tz) => memory("", { tz }),
    memoryFile: (path, head) => memory("/file", { path, head }),
    memoryChanges: (writer, tz, head, before) => memory("/changes", { writer, tz, head, before }),
    memoryChange: (id) => memory(`/changes/${encodeURIComponent(id)}`),
    memoryDiff: (id, path) => memory(`/changes/${encodeURIComponent(id)}/diff`, { path }),
    memoryHistory: (path, head, before) => memory("/history", { path, head, before }),
    memoryCompare: (path, from, to) => memory("/compare", { path, from, to }),
    memorySearch: (q, head) => memory("/search", { q, head }),
    memorySave: async (body) => {
      const response = await call("/api/memory/save", {
        method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body),
      }, [403, 409, 422]);
      const result = await response.json() as MemorySaveResponse | { error: string };
      if (!("kind" in result)) throw new Refused(response.status, result.error);
      return result;
    },
    agent: async () => (await call("/api/agent")).json() as Promise<AgentResponse>,
    logout: async () => {
      await call("/auth/logout", { method: "POST" });
    },
    status: async () => (await call("/api/status")).json() as Promise<AgentStatus>,
    conversation: async () => (await call("/api/conversation")).json() as Promise<ConversationLinkResponse>,
    wake: async (wakeAt) => (await call("/api/wake", {
      method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ wake_at: wakeAt }),
    })).json() as Promise<AgentStatus>,
    usage: async (days) => (await call(`/api/usage?days=${days}`)).json() as Promise<UsageResponse>,
    agents: async () => (await call("/api/agents")).json() as Promise<SubAgentsResponse>,
    schedules: async () => (await call("/api/schedules")).json() as Promise<SchedulesResponse>,
    removeSchedule: async (id) => {
      await call(`/api/schedules/${encodeURIComponent(id)}`, { method: "DELETE" });
    },
    settings: async () => (await call("/api/settings")).json() as Promise<SettingsResponse>,
    saveSettings: async (selection) => (await call("/api/settings", {
      method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify(selection),
    })).json() as Promise<SettingsResponse>,
    saveSubAgentSettings: async (selection) => (await call("/api/settings/sub-agent", {
      method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify(selection),
    })).json() as Promise<SettingsResponse>,
    saveNightSettings: async (selection) => (await call("/api/settings/night", {
      method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify(selection),
    })).json() as Promise<SettingsResponse>,
    outfits: async () => (await call(outfitsPath)).json() as Promise<OutfitsResponse>,
    addOutfit: async (body) => (await call(outfitsPath, {
      method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body),
    })).json() as Promise<Sampled<Outfit>>,
    editOutfit: async (id, body) => (await call(outfitPath(id), {
      method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify(body),
    })).json() as Promise<Sampled<Outfit>>,
    removeOutfit: async (id) => {
      await call(outfitPath(id), { method: "DELETE" });
    },
    poses: async () => (await call("/api/poses")).json() as Promise<PosesResponse>,
    addPose: async (body) => (await call("/api/poses", {
      method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body),
    })).json() as Promise<Sampled<Pose>>,
    editPose: async (id, body) => (await call(posePath(id), {
      method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify(body),
    })).json() as Promise<Sampled<Pose>>,
    removePose: async (id) => {
      await call(posePath(id), { method: "DELETE" });
    },
    startTrial: async (body) => (await call(trialsPath, {
      method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body),
    })).json() as Promise<Trial>,
    trial: async (id) => (await call(trialPath(id))).json() as Promise<Trial>,
    trialImage: async (id, frame, signal) => (await call(`${trialPath(id)}/${frame}`, { signal })).blob(),
    record: async ({ day, tz, failed, agent, kind }) => {
      const query = new URLSearchParams({ tz });
      if (day !== undefined) query.set("day", day);
      if (failed) query.set("failed", "1");
      if (agent !== undefined) query.set("agent", agent);
      if (kind !== undefined) query.set("kind", kind);
      return (await call(`/api/record?${query}`)).json() as Promise<RecordDayResponse>;
    },
    recordLive: async (signal) => (await call("/api/record/live", { signal })).json() as Promise<RecordLiveResponse>,
    recordStream: (after) => openRecordStream(`/api/record/stream?after=${after}`),
    recordTurn: async (id) => (await call(`/api/record/turns/${encodeURIComponent(id)}`)).json() as Promise<RecordTurnResponse>,
    recordResult: async (turn, callId) =>
      (await call(`/api/record/turns/${encodeURIComponent(turn)}/results/${encodeURIComponent(callId)}`)).json() as Promise<RecordResultResponse>,
    recordNight: async (id) => (await call(`/api/record/nights/${encodeURIComponent(id)}`)).json() as Promise<RecordNightResponse>,
    recordSubAgent: async (name, before) =>
      (
        await call(`/api/record/sub-agents/${encodeURIComponent(name)}${before === undefined ? "" : `?before=${encodeURIComponent(before)}`}`)
      ).json() as Promise<RecordSubAgentResponse>,
    recordUnseen: async () => (await call("/api/record/unseen")).json() as Promise<RecordUnseenResponse>,
    recordSeen: async () => (await call("/api/record/seen", { method: "POST" })).json() as Promise<RecordSeenResponse>,
  };
}
