import type { ExtensionFactory } from "@earendil-works/pi-coding-agent";
import { modelRef } from "@penelope/contract";

import { daytimeGuidance } from "./prompts.ts";

export function promptGuidanceExtension(models: ReadonlySet<string>, memory: string, daytime: () => boolean): ExtensionFactory {
  const guidance = daytimeGuidance(memory);
  return (pi) => {
    // Pi's before_agent_start prompt changes become system updates in the transcript.
    // Project guidance only into the request so later runs cannot replay it.
    pi.on("context_with_system", ({ messages }, { model }) => {
      if (!daytime() || !model || !models.has(modelRef(model))) return;
      const [system, ...rest] = messages;
      if (system?.role !== "system") return;
      return { messages: [{ ...system, sections: { ...system.sections, penelope_daytime_guidance: guidance } }, ...rest] };
    });
  };
}
