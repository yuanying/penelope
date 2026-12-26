import { z } from "zod";

import { isWidgetActionName, isWidgetInputs, widgetInputsFit, type HouseWidgetInputs, type HouseWidgetProblem } from "@penelope/contract";

export const actionName = z.string().refine(isWidgetActionName, "Expected 1–40 ASCII letters, digits, underscores or hyphens, starting with a letter or digit");
const label = z.string().refine(s => s.trim() && [...s].length <= 80, "Expected a nonblank label of at most 80 characters");
const base = z.object({ label, required: z.boolean().optional() }).strict();
export const inputComponents = [
  { name: "TextField", schema: base.extend({
    variant: z.enum(["shortText", "longText"]).optional(), maxLength: z.number().int().min(1).max(500).optional(),
  }) },
  { name: "ChoicePicker", schema: base.extend({
    variant: z.enum(["mutuallyExclusive", "multipleSelection"]).optional(),
    options: z.array(z.object({ label, value: actionName }).strict()).min(1).max(16)
      .refine(options => new Set(options.map(o => o.value)).size === options.length, "Duplicate option value"),
  }) },
  { name: "DateTimeInput", schema: base.extend({ enableDate: z.literal(true), enableTime: z.literal(false) }) },
  { name: "CheckBox", schema: base },
] as const;

type Field<C extends typeof inputComponents[number]> = C extends unknown
  ? { component: C["name"]; id: string } & z.infer<C["schema"]> : never;
export type WidgetField = Field<typeof inputComponents[number]>;

export function isInput(component: { component: string }): component is WidgetField {
  return inputComponents.some(c => c.name === component.component);
}

export function initialValue(field: WidgetField): HouseWidgetInputs[string] {
  return field.component === "CheckBox" ? false : field.component === "ChoicePicker" ? [] : "";
}

function validDate(day: string): boolean {
  if (!/^\d{4}-\d\d-\d\d$/.test(day) || day.startsWith("0000")) return false;
  const date = new Date(day + "T00:00:00Z");
  return Number.isFinite(date.getTime()) && date.toISOString().startsWith(day);
}

function error(field: WidgetField, value: unknown): string | undefined {
  switch (field.component) {
    case "TextField":
      if (typeof value !== "string") return "文字を入力してください。";
      if (field.required && !value.trim()) return "入力してください。";
      if (field.variant !== "longText" && value.includes("\n")) return "1行で入力してください。";
      if ([...value].length > (field.maxLength ?? 500)) return `${field.maxLength ?? 500}文字以内で入力してください。`;
      break;
    case "DateTimeInput":
      if (value === "" && !field.required) return;
      if (typeof value !== "string" || !validDate(value)) return "日付を選んでください。";
      break;
    case "CheckBox":
      if (typeof value !== "boolean" || (field.required && !value)) return "チェックしてください。";
      break;
    case "ChoicePicker": {
      if (!Array.isArray(value) || (field.required && !value.length)) return "選んでください。";
      if (field.variant !== "multipleSelection" && value.length > 1) return "1つだけ選んでください。";
      const selected = field.options.filter(o => value.includes(o.value));
      if (selected.length !== value.length || selected.some((o, i) => value[i] !== o.value)) return "選択肢を確認してください。";
    }
  }
}

type Result = { inputs?: HouseWidgetInputs; problems: HouseWidgetProblem[] };

export function validateInputs(components: { id: string; component: string }[], ids: string[] | undefined, value: unknown): Result {
  if (!ids && value === undefined) return { problems: [] };
  if (!ids || !value || typeof value !== "object" || Array.isArray(value)) {
    return { problems: [{ path: "/inputs", message: "送る欄を確認してください。" }] };
  }
  const inputs = Object.fromEntries(Object.entries(value).map(([key, v]) => [key, typeof v === "string" ? v.replace(/\r\n?/g, "\n") : v]));
  const problems: HouseWidgetProblem[] = [];
  for (const id of ids) {
    const field = components.find(c => c.id === id);
    const message = field && isInput(field) && Object.hasOwn(inputs, id) ? error(field, inputs[id]) : "欄がありません。";
    if (message) problems.push({ path: "/inputs/" + id, message });
  }
  for (const id of Object.keys(inputs)) {
    if (!ids.includes(id)) problems.push({ path: "/inputs/" + id, message: "この欄は送れません。" });
  }
  if (problems.length) return { problems: problems.slice(0, 20) };
  if (!widgetInputsFit(value)) return { problems: [{ path: "/inputs", message: "送る内容を合計4 KiB以内にしてください。" }] };
  if (!isWidgetInputs(inputs)) return { problems: [{ path: "/inputs", message: "送る欄を確認してください。" }] };
  return { inputs, problems };
}
