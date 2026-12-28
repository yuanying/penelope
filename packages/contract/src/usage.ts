export type UsagePurpose = "turn" | "sub_agent" | "night" | "compaction";

export type UsageKinds = {
  input: number;
  output: number;
  cache_read: number;
  cache_write: number;
};

export type UsageRow = {
  model: string;
  purpose: UsagePurpose;
  tokens: UsageKinds;
  usd: UsageKinds | null;
};

export type UsageSample = UsageRow & { ended_at: string };

export type UsageReportRequest = {
  agent: "main";
  report_id: string;
  entries: [UsageSample, ...UsageSample[]];
};

export type ClaudeLimitReportRequest = {
  agent: "main";
  window: "5h" | "7d";
  observed_at: string;
  utilization: number;
  reset_at: string;
};

export type UsageRange = 7 | 30 | 90;
export type UsageDay = { day: string; rows: UsageRow[] };
export type UsageModel = { ref: string; name: string };

export type UsageResponse = {
  time_zone: string;
  today: string;
  since: string | null;
  days: UsageDay[];
  models: UsageModel[];
};
