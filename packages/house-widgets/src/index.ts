import { DataContext, getComponentReferences, MessageProcessor, STRICT_VALIDATION } from "@a2ui/web_core";
import { ExpressionParser } from "@a2ui/web_core/expressions";
import { z } from "zod";

import { isRfc3339Instant, isWidgetActionName, type HousePersonWidget, type HouseWidgetInput, type HouseWidgetProblem } from "@penelope/contract";
import { tones, widgetCatalog } from "./catalog.ts";

export { tones, widgetCatalog, widgetGuide } from "./catalog.ts";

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

function validTemplate(value: unknown): boolean {
  if (record(value) && Object.hasOwn(value, "$")) {
    return Object.keys(value).length === 1 && (value.$ === "actor" || value.$ === "now");
  }
  return !value || typeof value !== "object" || Object.values(value).every(validTemplate);
}

const actionOps = widgetOps.superRefine((ops, ctx) => {
  ops.forEach((op, i) => {
    if (op.path.split("/").some(token => token.startsWith("[$") && !/^\[\$[^\[\]]+\]$/.test(token))) {
      ctx.addIssue({ code: "custom", path: [i, "path"], message: "Expected [$name]" });
    }
    if (op.op !== "remove" && (!validTemplate(op.value) || (!op.path && record(op.value) && "$" in op.value))) {
      ctx.addIssue({ code: "custom", path: [i, "value"], message: "Use {$: actor} or {$: now} only for nested values or fields" });
    }
  });
});

const actionName = z.string().refine(isWidgetActionName, "Expected 1–40 ASCII letters, digits, underscores or hyphens, starting with a letter or digit");
const actions = z.record(actionName, z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("patch"), ops: actionOps }).strict(),
  z.object({ kind: z.literal("notify") }).strict(),
])).refine(actions => Object.keys(actions).length <= 16, "Expected at most 16 actions");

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
  function height(id: string): number {
    const known = heights.get(id);
    if (known !== undefined) return known;
    let levels = 1;
    const { children, button } = byId.get(id)!;
    for (const child of children) levels = Math.max(levels, 1 + height(child));
    if (children.some(child => withButton.has(child))) {
      if (button) problem("/components", "A button cannot contain another button");
      withButton.add(id);
    } else if (button) withButton.add(id);
    heights.set(id, levels);
    return levels;
  }
  if (height("root") > 20) return problem("/components", "Component nesting exceeds 20 levels");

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
  const parsed = schema.safeParse(input);
  if (!parsed.success) {
    for (const issue of parsed.error.issues) problem("/" + issue.path.join("/"), issue.message);
    return { problems };
  }
  const widget = parsed.data;
  if (widget.expires_at && Date.parse(widget.expires_at) <= now) problem("/expires_at", "Expected a future timestamp");
  if (new TextEncoder().encode(JSON.stringify(widget)).length > 32 * 1024) problem("/", "Widget exceeds 32 KiB");
  if (!problems.length) checkContent(widget, problem);
  if (!problems.length) checkComponents(widget, problem);
  return problems.length ? { problems } : { widget, problems: [] };
}

const display = schema.pick({ title: true, components: true, data: true }).extend({
  actions: z.record(z.object({ kind: z.enum(["patch", "notify"]) })).optional(),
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
  widget.components.forEach((c, i) => {
    const path = `/components/${i}`;
    if (ids.has(c.id)) problem(`${path}/id`, "Duplicate component ID");
    ids.add(c.id);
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
}
