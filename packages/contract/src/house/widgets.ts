import type { HouseActor } from "./common.ts";

export type HouseWidgetInput = {
  title: string;
  components: (Record<string, unknown> & { id: string; component: string })[];
  data?: Record<string, unknown>;
  edit?: "author" | "room";
  expires_at?: string;
};

export type HouseWidgetProblem = { path: string; message: string };
export type HouseWidgetSummary = {
  name: string;
  title: string;
  author: HouseActor & { kind: "agent" };
  updated_at: string;
  changed: boolean;
};

export type HouseWidget = Omit<HouseWidgetSummary, "changed"> & HouseWidgetInput & {
  id: string;
  data: Record<string, unknown>;
  updated_by?: HouseActor;
  created_at: string;
  rev: number;
};

export type HousePersonWidget = Omit<HouseWidget, "edit" | "expires_at"> & {
  author: HouseWidget["author"] & { avatar_url?: string };
  changed: boolean;
  can_remove: boolean;
};
