import { DataContext, getComponentReferences, MessageProcessor, STRICT_VALIDATION } from "@a2ui/web_core";
import { ExpressionParser } from "@a2ui/web_core/expressions";
import { z } from "zod";

import { isRfc3339Instant, isWidgetActionName, type HousePersonWidget, type HouseWidgetInput, type HouseWidgetProblem } from "@penelope/contract";
import { imageProps, tones, widgetCatalog } from "./catalog.ts";
import { actionName, inputComponents, isInput } from "./inputs.ts";

export { initialValue, isInput, validateInputs, type WidgetField } from "./inputs.ts";

export { tones, widgetCatalog, widgetGuide } from "./catalog.ts";

export type WidgetPreview = HouseWidgetInput & { images: Record<string, { src: string; width: number; height: number }> };

function record(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

const pointer = z.string().refine(s => (s === "" || s.startsWith("/")) && !/~(?![01])/.test(s), "Expected a JSON Pointer");
const value = z.unknown().refine(v => v !== undefined, "Expected a value");
export const widgetOps = z.array(z.discriminatedUnion("op", [
  z.object({ op: z.enum(["set", "append"]), path: pointer, value }).strict(),
  z.object({ op: z.literal("remove"), path: pointer }).strict(),
]).superRefine((op, ctx) => {
  if (!op.path && !(op.op === "set" && record(op.value))) {
    ctx.addIssue({ code: "custom", path: ["path"], message: "Only set with an object can replace the root" });
  }
})).min(1);

function validTemplate(value: unknown, used: Set<string>, position: "row" | "id" | "value"): boolean {
  if (!value || typeof value !== "object") return true;
  if (record(value) && Object.hasOwn(value, "$")) {
    if (value.$ === "input" && position !== "id" && typeof value.id === "string" && Object.keys(value).length === 2) {
      used.add(value.id);
      return true;
    }
    return Object.keys(value).length === 1 && (value.$ === "actor" || value.$ === "now");
  }
  return Object.entries(value).every(([key, child]) => {
    if (position === "row" && key === "id" && record(child) && child.$ === "newId") return Object.keys(child).length === 1;
    return validTemplate(child, used, key === "id" ? "id" : "value");
  });
}

const inputs = z.array(actionName).min(1).max(8).refine(ids => new Set(ids).size === ids.length, "Duplicate input").optional();
const actions = z.record(actionName, z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("patch"), ops: widgetOps, inputs }).strict(),
  z.object({ kind: z.literal("notify"), inputs }).strict(),
]).superRefine((action, ctx) => {
  if (action.kind !== "patch") return;
  const used = new Set<string>();
  action.ops.forEach((op, i) => {
    if (op.path.split("/").some(token => token.startsWith("[$") && !/^\[\$[^\[\]]+\]$/.test(token))) {
      ctx.addIssue({ code: "custom", path: ["ops", i, "path"], message: "Expected [$name]" });
    }
    if (op.op === "remove") return;
    const position = op.op === "append" ? "row" : op.path.endsWith("/id") ? "id" : "value";
    if (!validTemplate(op.value, used, position) || (!op.path && record(op.value) && "$" in op.value)) {
      ctx.addIssue({ code: "custom", path: ["ops", i, "value"], message: "Use actor, now or input in values, never input for id. Use newId only for an appended row's id" });
    }
  });
  if (used.size !== (action.inputs?.length ?? 0) || action.inputs?.some(id => !used.has(id))) {
    ctx.addIssue({ code: "custom", path: ["inputs"], message: "List exactly the fields referenced by this patch" });
  }
})).refine(actions => Object.keys(actions).length <= 16, "Expected at most 16 actions");

export function buttonAction(component: HouseWidgetInput["components"][number]): string | undefined {
  const { action } = component;
  if (component.component === "Button" && record(action) && record(action.event) && typeof action.event.name === "string") {
    return action.event.name;
  }
}

const schema = z.object({
  title: z.string().refine(s => s.trim() && [...s].length <= 80, "Expected a nonblank title of at most 80 characters"),
  components: z.array(z.object({ id: z.string(), component: z.string() }).passthrough()).min(1).max(200),
  data: z.custom<Record<string, unknown>>(record, "Expected an object").default({}),
  actions: actions.optional(),
  edit: z.enum(["author", "room"]).optional(),
  expires_at: z.string().refine(isRfc3339Instant, "Expected an RFC 3339 timestamp").optional(),
}).strict();

type Problem = (path: string, message: string) => void;
type Widget = HouseWidgetInput & { data: Record<string, unknown> };
type Result = { widget: Widget; problems: [] } | { widget?: never; problems: HouseWidgetProblem[] };

function checkJson(value: unknown, path: string, depth: number, problem: Problem): void {
  if (typeof value === "number" && !Number.isFinite(value)) problem(path, "Expected a finite number");
  if (typeof value !== "object" || value === null) return;
  if (depth > 20) return problem(path, "JSON nesting exceeds 20 levels");
  for (const [key, child] of Object.entries(value)) checkJson(child, `${path}/${key}`, depth + 1, problem);
}

const parser = new ExpressionParser();

function checkCalls(value: unknown, path: string, problem: Problem, expression = false): void {
  if (typeof value !== "object" || value === null) return;
  if (record(value)) {
    const calls = [value["@call"], value.call];
    for (const name of calls) {
      if (typeof name === "string" && !widgetCatalog.functions.has(name)) problem(path, `Unknown function: ${name}`);
    }
    if (calls.includes("formatString")) {
      const template = record(value.args) && value.args.value;
      const location = expression ? path : `${path}/args/value`;
      if (typeof template !== "string") problem(location, "Expected a literal formatString template");
      else {
        try {
          checkCalls(parser.parse(template), location, problem, true);
        } catch {
          problem(location, "Invalid formatString expression");
        }
      }
    }
  }
  for (const [key, child] of Object.entries(value)) checkCalls(child, expression ? path : `${path}/${key}`, problem, expression);
}

function checkComponents({ components, data }: Pick<Widget, "components" | "data">, problem: Problem): void {
  const processor = new MessageProcessor([widgetCatalog], undefined, { validationConfig: STRICT_VALIDATION });
  const version = "1.0", surfaceId = "widget";
  try {
    processor.processMessages([
      { version, createSurface: { surfaceId, catalogId: widgetCatalog.id } },
      { version, updateDataModel: { surfaceId, path: "/", value: data } },
      { version, updateComponents: { surfaceId, components } },
    ]);
    checkTree(components, new DataContext(processor.getSurface(surfaceId)!, "/"), problem);
  } catch (error) {
    const path = record(error) && typeof error.path === "string" && error.path;
    return problem(path || "/components", error instanceof Error ? error.message : "Invalid A2UI components");
  } finally {
    processor.dispose();
  }
}

const MAX_RENDERED = 2000;

function checkTree(components: Widget["components"], root: DataContext, problem: Problem): void {
  const byId = new Map(components.map(c => [c.id, {
    button: c.component === "Button",
    children: Array.from(getComponentReferences(c, widgetCatalog), ([id]) => id),
    template: record(c.children) && typeof c.children.path === "string" ? c.children.path : undefined,
  }]));
  const heights = new Map<string, number>();
  const withButton = new Set<string>();
  const withInput = new Set(components.filter(isInput).map(c => c.id));
  const referenced = new Set<string>();
  function height(id: string): number {
    const known = heights.get(id);
    if (known !== undefined) return known;
    let levels = 1;
    const { children, button, template } = byId.get(id)!;
    for (const child of children) {
      levels = Math.max(levels, 1 + height(child));
      if (!withInput.has(child)) continue;
      if (button || template !== undefined || referenced.has(child)) {
        problem("/components", "Place inputs once, outside buttons and templates");
      }
      referenced.add(child);
      withInput.add(id);
    }
    if (children.some(child => withButton.has(child))) {
      if (button) problem("/components", "A button cannot contain another button");
      withButton.add(id);
    } else if (button) withButton.add(id);
    heights.set(id, levels);
    return levels;
  }
  if (height("root") > 20) return problem("/components", "Component nesting exceeds 20 levels");

  for (const id of withInput) {
    if (!heights.has(id)) problem("/components", `Unreachable input: ${id}`);
  }

  let remaining = MAX_RENDERED;
  function fits(id: string, context: DataContext): boolean {
    if (--remaining < 0) return false;
    const { children, template } = byId.get(id)!;
    if (template === undefined) return children.every(child => fits(child, context));
    const list = context.nested(template);
    const items: unknown = list.dataModel.get(list.path);
    if (!Array.isArray(items)) return true;
    if (items.length > remaining) return false;
    for (let i = 0; i < items.length; i++) {
      if (!fits(children[0]!, list.nested(String(i)))) return false;
    }
    return true;
  }
  if (!fits("root", root)) problem("/components", `Widget exceeds ${MAX_RENDERED} components after template expansion`);
}

export function validateWidget(input: unknown, now = Date.now()): Result {
  const problems: HouseWidgetProblem[] = [];
  const problem: Problem = (path, message) => {
    if (problems.length < 20) problems.push({ path, message });
  };
  checkJson(input, "", 1, problem);
  if (problems.length) return { problems };
  if (record(input) && new TextEncoder().encode(JSON.stringify({ data: {}, ...input })).length > 32 * 1024) {
    return { problems: [{ path: "/", message: "Widget exceeds 32 KiB" }] };
  }
  const parsed = schema.safeParse(input);
  if (!parsed.success) {
    for (const issue of parsed.error.issues) problem("/" + issue.path.join("/"), issue.message);
    return { problems };
  }
  const widget = parsed.data;
  if (widget.expires_at && Date.parse(widget.expires_at) <= now) problem("/expires_at", "Expected a future timestamp");
  if (!problems.length) checkContent(widget, problem);
  if (!problems.length) checkComponents(widget, problem);
  return problems.length ? { problems } : { widget, problems: [] };
}

const display = schema.pick({ title: true, components: true, data: true }).extend({
  actions: z.record(actionName, z.object({ kind: z.enum(["patch", "notify"]), inputs })).optional(),
});

export function canRenderWidget(input: unknown): boolean {
  let valid = true;
  const reject = () => { valid = false; };
  checkJson(input, "", 1, reject);
  if (!valid || new TextEncoder().encode(JSON.stringify(input)).length > 32 * 1024) return false;
  const parsed = display.safeParse(input);
  if (!parsed.success) return false;
  checkContent(parsed.data, reject);
  if (valid) checkComponents(parsed.data, reject);
  return valid;
}

function checkContent(widget: Pick<HousePersonWidget, "components" | "data" | "actions">, problem: Problem) {
  const ids = new Set<string>();
  const fields = new Set<string>();
  const labels = new Set<string>();
  widget.components.forEach((c, i) => {
    const path = `/components/${i}`;
    if (ids.has(c.id)) problem(`${path}/id`, "Duplicate component ID");
    ids.add(c.id);
    if (c.component === "Image") {
      const { id, component, ...props } = c;
      const parsed = imageProps.safeParse(props);
      if (!parsed.success) {
        for (const issue of parsed.error.issues) problem([path, ...issue.path].join("/"), issue.message);
      }
    }
    const input = inputComponents.find(api => api.name === c.component);
    if (input) {
      fields.add(c.id);
      if (!isWidgetActionName(c.id)) problem(path + "/id", "Expected an input id in action name format");
      const { id, component, ...props } = c;
      const parsed = input.schema.safeParse(props);
      if (!parsed.success) {
        for (const issue of parsed.error.issues) problem([path, ...issue.path].join("/"), issue.message);
      } else {
        const label = parsed.data.label.trim();
        if (labels.has(label)) problem(path + "/label", "Use a distinct label for each input");
        labels.add(label);
      }
    }
    if (c.component === "Badge" && typeof c.tone === "string" && !tones.some(t => t === c.tone)) {
      problem(`${path}/tone`, `Expected one of: ${tones.join(", ")}`);
    }
    if (c.component === "Progress" && typeof c.value === "number" && (c.value < 0 || c.value > 100)) {
      problem(`${path}/value`, "Expected a value from 0 to 100");
    }
    const name = buttonAction(c);
    if (name !== undefined && !Object.hasOwn(widget.actions ?? {}, name)) problem(`${path}/action/event/name`, "Undeclared action");
    checkCalls(c, path, problem);
  });
  if (fields.size > 8) problem("/components", "Expected at most 8 inputs");
  for (const [name, action] of Object.entries(widget.actions ?? {})) {
    for (const id of action.inputs ?? []) {
      if (!fields.has(id)) problem(`/actions/${name}/inputs`, `Unknown input: ${id}`);
    }
  }
}
