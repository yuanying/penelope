import { readFile } from "node:fs/promises";

import { modelRef } from "@penelope/contract";

type Provider = {
  maxImagesPerRequest?: unknown;
  models?: ({ id?: unknown; promptGuidance?: unknown } | null)[];
};

export async function readModelProviders(path: string): Promise<Record<string, Provider | null>> {
  let source;
  try {
    source = await readFile(path, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return {};
    throw error;
  }
  // Match Pi's JSONC, preserving quoted strings such as URLs.
  const json = source.replace(/^\uFEFF/, "")
    .replace(/"(?:\\.|[^"\\])*"|\/\/[^\n]*/g, (match) => match.startsWith('"') ? match : "")
    .replace(/"(?:\\.|[^"\\])*"|,(\s*[}\]])/g, (match, tail: string | undefined) => tail ?? match);
  let config: { providers?: Record<string, Provider | null> } | null;
  try {
    config = JSON.parse(json);
  } catch {
    throw new Error("Could not parse models.json");
  }
  return config?.providers ?? {};
}

export async function readPromptGuidance(path: string): Promise<ReadonlySet<string>> {
  const models = new Set<string>();
  for (const [provider, entry] of Object.entries(await readModelProviders(path))) {
    if (!Array.isArray(entry?.models)) continue;
    for (const [index, model] of entry.models.entries()) {
      const mark = model?.promptGuidance;
      if (mark !== undefined && typeof mark !== "boolean") {
        throw new Error(`models.json: providers[${JSON.stringify(provider)}].models[${index}].promptGuidance must be a boolean`);
      }
      if (typeof model?.id !== "string") continue;
      const ref = modelRef({ provider, id: model.id });
      if (mark === true) models.add(ref);
      else models.delete(ref);
    }
  }
  return models;
}
