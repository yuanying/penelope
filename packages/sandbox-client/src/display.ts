import type { HouseActor } from "@penelope/contract";

const lineControls = /[\u0000-\u001f\u007f-\u009f\u2028\u2029]+/g;

export function displayLine(text: string, mode: "collapse" | "preserve-spacing" = "collapse"): string {
  return mode === "collapse" ? text.replace(lineControls, " ") : text.replace(lineControls, (run) => " ".repeat(run.length));
}

export const houseResidentLabel = (resident: HouseActor) => `${displayLine(resident.name)} (${displayLine(resident.id)})`;
