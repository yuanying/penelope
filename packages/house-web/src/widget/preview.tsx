import "../styles.css";
import "./content.css";

import { Theme } from "@astryxdesign/core/theme";
import { neutralTheme } from "@astryxdesign/theme-neutral/built";
import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";

import type { HouseWidgetInput } from "@penelope/contract";

import WidgetContent from "./WidgetContent.tsx";

export async function render(widget: HouseWidgetInput, author: string): Promise<number> {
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
  await document.fonts.ready;
  return Math.ceil(content.getBoundingClientRect().height);
}
