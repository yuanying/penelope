import { Catalog, type ComponentApi } from "@a2ui/web_core";
import { basicCatalog } from "@a2ui/web_core/catalogs/basic/v1";
import { ButtonApi, CommonSchemas } from "@a2ui/web_core/v1_0";
import { z } from "zod";

import { WIDGET_NAME, type HouseWidgetInput } from "@penelope/contract";
import { inputComponents } from "./inputs.ts";

export const imageProps = z.object({
  asset: z.string().regex(WIDGET_NAME),
  alt: z.string().refine(s => s.trim() && [...s].length <= 200, "Expected a nonblank description of at most 200 characters"),
}).strict();

export const tones = ["neutral", "info", "success", "warning", "danger"] as const;
const functions = ["formatString", "formatNumber", "formatDate", "pluralize", "and", "or", "not"];
const components: ComponentApi[] = [
  ...inputComponents,
  { name: "Image", schema: imageProps },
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
    { id: "root", component: "Column", children: ["notes", "message", "post"] },
    { id: "notes", component: "List", children: { path: "/notes", componentId: "note" } },
    { id: "note", component: "Card", child: "body" },
    { id: "body", component: "Column", children: ["head", "text", "foot"] },
    { id: "head", component: "Text", variant: "caption", text: { "@call": "formatString", args: { value: "${from} → ${to}" } } },
    { id: "text", component: "Text", text: { "@path": "text" } },
    { id: "foot", component: "Row", justify: "spaceBetween", align: "center", children: ["state", "done"] },
    { id: "state", component: "Text", variant: "caption", text: { "@path": "state" } },
    { id: "done", component: "Button", child: "label", action: { event: { name: "done", context: { id: { "@path": "id" } } } } },
    { id: "label", component: "Text", text: "Done" },
    { id: "message", component: "TextField", label: "Message", variant: "longText", required: true },
    { id: "post", component: "Button", child: "postLabel", action: { event: { name: "post" } } },
    { id: "postLabel", component: "Text", text: "Post" },
  ],
  actions: {
    done: { kind: "patch", ops: [{ op: "set", path: "/notes/[$id]/state", value: "Done" }] },
    post: { kind: "patch", inputs: ["message"], ops: [{ op: "append", path: "/notes", value: {
      id: { $: "newId" }, from: { $: "actor" }, to: "Everyone", text: { $: "input", id: "message" }, state: "Open",
    } }] },
  },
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
    "Use up to 8 inputs with distinct labels. Each appears once outside buttons and templates. IDs and option values follow action name rules.",
    "TextField takes up to 500 characters. ChoicePicker returns an array of option values, DateTimeInput a date or empty string, CheckBox a boolean.",
    'DateTimeInput requires "enableDate":true and "enableTime":false.',
    'List the fields to send in inputs (4 KiB total). In patch values use {"$":"input","id":"message"}. Use {"$":"newId"} only for an appended row id. Never write inputs into id.',
    'Use {"kind":"notify","inputs":["message"]} for a separate private event with inputs on each press.',
    "Image: literal asset (widget name syntax) and alt (1 to 200 characters). Attach each with --image name=file. Up to 4 still PNG, JPEG, GIF or WebP images, 2048 px per side, 512 KiB each, 1 MiB total.",
    "Badge tone: " + tones.join(", ") + ". Progress value: 0 to 100.",
  ],
  examples: [board],
};
