import type { ExtensionFactory } from "@earendil-works/pi-coding-agent";
import { modelRef } from "@penelope/contract";

import { daytimeGuidance } from "./prompts.ts";

export function promptGuidanceExtension(models: ReadonlySet<string> | undefined, memory: string, daytime: () => { movedOut: boolean; consoleEnabled: boolean; house: boolean } | undefined): ExtensionFactory {
  return (pi) => {
    // Pi's before_agent_start prompt changes become system updates in the transcript.
    // Project guidance only into the request so later runs cannot replay it.
    pi.on("context_with_system", ({ messages }, { model }) => {
      const day = daytime();
      if (!day) return;
      const guided = model && models?.has(modelRef(model));
      if (!guided && !day.movedOut) return;
      const [system, ...rest] = messages;
      if (system?.role !== "system") return;
      const sections = {
        ...system.sections,
        ...(guided ? { penelope_daytime_guidance: daytimeGuidance(memory, day.consoleEnabled, day.house) } : {}),
        ...(day.movedOut ? { penelope_residence: "You live outside the house as of the start of this turn." } : {}),
      };
      return { messages: [{ ...system, sections }, ...rest] };
    });
  };
}
