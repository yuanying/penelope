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
  entries: UsageSample[];
  backfill_complete: boolean;
};

export type UsageRange = 7 | 30 | 90;
export type UsageDay = { day: string; rows: UsageRow[] };
export type UsageModel = { ref: string; name: string };

export type UsageResponse = {
  time_zone: string;
  today: string;
  since: string | null;
  backfill_complete: boolean;
  days: UsageDay[];
  models: UsageModel[];
};
