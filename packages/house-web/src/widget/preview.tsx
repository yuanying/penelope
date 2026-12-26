import "../styles.css";
import "./content.css";

import { Theme } from "@astryxdesign/core/theme";
import { neutralTheme } from "@astryxdesign/theme-neutral/built";
import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";

import type { WidgetPreview } from "@penelope/house-widgets";

import WidgetContent from "./WidgetContent.tsx";

export async function render(widget: WidgetPreview, author: string): Promise<number> {
  const root = createRoot(document.getElementById("root")!);
  flushSync(() => root.render(
    <Theme theme={neutralTheme} mode="light">
      <main className="house" style={{ height: "auto" }}>
        <WidgetContent {...widget} author={author} preview />
      </main>
    </Theme>,
  ));
  const content = document.querySelector(".widget-content");
  if (!content) throw new Error("Could not render the widget components");
  await Promise.all(Array.from(content.querySelectorAll("img"), image => image.decode()));
  await new Promise(requestAnimationFrame);
  await document.fonts.ready;
  return Math.ceil(content.getBoundingClientRect().height);
}
