import { Catalog, type ComponentApi } from "@a2ui/web_core";
import { basicCatalog } from "@a2ui/web_core/catalogs/basic/v1";
import { CommonSchemas } from "@a2ui/web_core/v1_0";
import { z } from "zod";

import type { HouseWidgetInput } from "@penelope/contract";

export const tones = ["neutral", "info", "success", "warning", "danger"] as const;
const functions = ["formatString", "formatNumber", "formatDate", "pluralize", "and", "or", "not"];
const components: ComponentApi[] = [
  ...["Text", "Row", "Column", "List", "Card", "Divider"].map(name => basicCatalog.components.get(name)!),
  { name: "Badge", schema: z.object({
    text: CommonSchemas.DynamicString, tone: CommonSchemas.DynamicString.describe("One of: " + tones.join(", ")),
  }).strict() },
  { name: "Progress", schema: z.object({ value: CommonSchemas.DynamicNumber.describe("0 to 100") }).strict() },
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
  catalog: widgetCatalog.toJson(),
  instructions: "Send title and components with a root component, not a surface. Text is plain text. Use a literal formatString template.",
  examples: [example],
};
