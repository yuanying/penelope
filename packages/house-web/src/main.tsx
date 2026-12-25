import "./styles.css";
import "./reactions.css";
import "./stock.css";
import "./approvals.css";
import "./dm.css";
import "./widgets.css";
import "./widget/content.css";

import { StrictMode } from "react";
import { createRoot } from "react-dom/client";

import { App } from "./ui/App.tsx";
import { returnToDm } from "./ui/Login.tsx";

const fetchFromWindow = window.fetch.bind(window);

const preventOpeningFile = (event: DragEvent) => {
  const transfer = event.dataTransfer;
  if (!transfer?.types.includes("Files") || event.defaultPrevented) return;
  transfer.dropEffect = "none";
  event.preventDefault();
};
window.addEventListener("dragover", preventOpeningFile);
window.addEventListener("drop", preventOpeningFile);

returnToDm();
createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <App fetch={fetchFromWindow} open={(url) => new EventSource(url)} />
  </StrictMode>,
);
