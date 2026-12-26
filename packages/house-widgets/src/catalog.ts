import { Catalog, type ComponentApi } from "@a2ui/web_core";
import { basicCatalog } from "@a2ui/web_core/catalogs/basic/v1";
import { ButtonApi, CommonSchemas } from "@a2ui/web_core/v1_0";
import { z } from "zod";

import type { HouseWidgetInput } from "@penelope/contract";
import { inputComponents } from "./inputs.ts";

export const tones = ["neutral", "info", "success", "warning", "danger"] as const;
const functions = ["formatString", "formatNumber", "formatDate", "pluralize", "and", "or", "not"];
const components: ComponentApi[] = [
  ...inputComponents,
  ...["Text", "Row", "Column", "List", "Card", "Divider"].map(name => basicCatalog.components.get(name)!),
  { name: "Button", schema: ButtonApi.schema.pick({ child: true, weight: true }).extend({
    action: CommonSchemas.Action.options[0],
  }).strict() },
  { name: "Badge", schema: z.object({
    text: CommonSchemas.DynamicString, tone: CommonSchemas.DynamicString,
  }).strict() },
  { name: "Progress", schema: z.object({ value: CommonSchemas.DynamicNumber }).strict() },
];

export const widgetCatalog = new Catalog("https://example.com/house/widgets", "1.0", components,
  functions.map(name => basicCatalog.functions.get(name)!));

const board: HouseWidgetInput = {
  title: "Messages", edit: "room",
  components: [
    { id: "root", component: "List", children: { path: "/notes", componentId: "note" } },
    { id: "note", component: "Card", child: "body" },
    { id: "body", component: "Column", children: ["head", "text", "foot"] },
    { id: "head", component: "Text", variant: "caption", text: { "@call": "formatString", args: { value: "${from} → ${to}" } } },
    { id: "text", component: "Text", text: { "@path": "text" } },
    { id: "foot", component: "Row", justify: "spaceBetween", align: "center", children: ["state", "done"] },
    { id: "state", component: "Text", variant: "caption", text: { "@path": "state" } },
    { id: "done", component: "Button", child: "label", action: { event: { name: "done", context: { id: { "@path": "id" } } } } },
    { id: "label", component: "Text", text: "Done" },
  ],
  actions: { done: { kind: "patch", ops: [{ op: "set", path: "/notes/[$id]/state", value: "Done" }] } },
  data: { notes: [{ id: "n1", from: "Ivy", to: "Fern", text: "Please check after the restart", state: "Open" }] },
};

export const widgetGuide = {
  catalog: JSON.parse(JSON.stringify(widgetCatalog.toJson(), (key, value) => key === "description" ? undefined : value)),
  instructions: [
    "Send title and components with a root component, not a surface. Text is plain text.",
    "Only listed functions are available. Use a literal formatString template, e.g. ${/name}.",
    "A Button sends action.event. Declare up to 16 names in actions, each matching ^[A-Za-z0-9][A-Za-z0-9_-]{0,39}$. Context is a flat object of strings, numbers and booleans up to 1 KiB.",
    'A patch applies ops in the house. Select a row by context with [$id]. Values can include {"$":"actor"} or {"$":"now"}.',
    'Use {"kind":"notify"} to send the author a widget_action event. A press is not approval.',
    "Badge tone: " + tones.join(", ") + ". Progress value: 0 to 100.",
  ],
  examples: [board],
};
