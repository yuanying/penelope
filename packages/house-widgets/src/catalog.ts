import { Catalog, type ComponentApi } from "@a2ui/web_core";
import { basicCatalog } from "@a2ui/web_core/catalogs/basic/v1";
import { ButtonApi, CommonSchemas } from "@a2ui/web_core/v1_0";
import { z } from "zod";

import type { HouseWidgetInput } from "@penelope/contract";

export const tones = ["neutral", "info", "success", "warning", "danger"] as const;
const functions = ["formatString", "formatNumber", "formatDate", "pluralize", "and", "or", "not"];
const components: ComponentApi[] = [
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

const example: HouseWidgetInput = {
  title: "Tasks",
  components: [
    { id: "root", component: "List", children: { path: "/tasks", componentId: "row" } },
    { id: "row", component: "Row", children: ["title", "state"] },
    { id: "title", component: "Text", text: { "@path": "title" } },
    { id: "state", component: "Badge", tone: "info", text: { "@path": "state" } },
  ],
  data: { tasks: [{ id: "a", title: "Water the plants", state: "Open" }] },
};

export const widgetGuide = {
  catalog: JSON.parse(JSON.stringify(widgetCatalog.toJson(), (key, value) => key === "description" ? undefined : value)),
  instructions: [
    "Send title and components with a root component, not a surface. Text is plain text.",
    "Only listed functions are available. Use a literal formatString template, e.g. ${/name}.",
    "Badge tone: " + tones.join(", ") + ". Progress value: 0 to 100.",
  ],
  examples: [example],
};
