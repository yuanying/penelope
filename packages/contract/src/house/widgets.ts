import type { HouseActor } from "./common.ts";

export type HouseWidgetAction = ({ kind: "notify" } | { kind: "patch"; ops: HouseWidgetOperation[] }) & { inputs?: string[] };
export type HouseWidgetOperation = { op: "set" | "append"; path: string; value: unknown } | { op: "remove"; path: string };
export type HouseWidgetContext = Record<string, string | number | boolean>;
export type HouseWidgetInputs = Record<string, string | string[] | boolean>;
export type HouseWidgetPress = { action: string; component: string; context: HouseWidgetContext; inputs?: HouseWidgetInputs };

export function widgetInputsFit(value: object): boolean {
  return new TextEncoder().encode(JSON.stringify(value)).length <= 4096;
}

export function isWidgetInputs(value: unknown): value is HouseWidgetInputs {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const entries = Object.entries(value);
  return entries.length > 0 && entries.length <= 8 && entries.every(([id, v]) =>
    isWidgetActionName(id) && (typeof v === "boolean" || (typeof v === "string" && [...v].length <= 500 && !v.includes("\r")) ||
      (Array.isArray(v) && v.length <= 16 && v.every(isWidgetActionName) && new Set(v).size === v.length))) &&
    widgetInputsFit(value);
}

export function isWidgetActionName(value: unknown): value is string {
  return typeof value === "string" && /^[A-Za-z0-9][A-Za-z0-9_-]{0,39}$/.test(value);
}

export function isWidgetContext(value: unknown): value is HouseWidgetContext {
  return typeof value === "object" && value !== null && !Array.isArray(value) &&
    Object.values(value).every(v => typeof v === "string" || typeof v === "boolean" || Number.isFinite(v)) &&
    new TextEncoder().encode(JSON.stringify(value)).length <= 1024;
}

export const WIDGET_NAME = /^[a-z0-9][a-z0-9-]{0,39}$/;
export const WIDGET_IMAGE_BYTES = 512 * 1024;
export const WIDGET_IMAGES_BYTES = 1024 * 1024;
export const WIDGET_IMAGE_COUNT = 4;

export type HouseWidgetInput = {
  title: string;
  components: (Record<string, unknown> & { id: string; component: string })[];
  data?: Record<string, unknown>;
  actions?: Record<string, HouseWidgetAction>;
  edit?: "author" | "room";
  expires_at?: string;
};

export type HouseWidgetUpload = HouseWidgetInput & { images?: Record<string, string> };

export type HouseWidgetProblem = { path: string; message: string };
export type HouseWidgetSummary = {
  name: string;
  title: string;
  author: HouseActor & { kind: "agent" };
  updated_at: string;
  changed: boolean;
};

export type HouseWidget = Omit<HouseWidgetSummary, "changed"> & HouseWidgetUpload & {
  id: string;
  data: Record<string, unknown>;
  updated_by?: HouseActor;
  created_at: string;
  rev: number;
};

export type HousePersonWidget = Omit<HouseWidget, "edit" | "expires_at" | "actions" | "images"> & {
  images?: Record<string, { id: string; width: number; height: number }>;
  actions?: Record<string, Pick<HouseWidgetAction, "kind" | "inputs">>;
  author: HouseWidget["author"] & { avatar_url?: string };
  appearance_rev: number;
  changed: boolean;
  can_remove: boolean;
};
