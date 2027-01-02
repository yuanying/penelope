import { parseArgs } from "node:util";

import { id, name, prompt, sketch } from "@penelope/avatar/wardrobe-format";
import { type OutfitAddRequest, type OutfitRef, type PoseAddRequest, poseDrawingInputJson, type PoseMoods, type PoseSketch, type Sampled, type WardrobeResponse } from "@penelope/contract";
import { Backend, BackendError, configuredHttpUrl, displayLine, type Without } from "@penelope/sandbox-client";

import { type GiftCommand, remoteWardrobe } from "./wardrobe-gifts.ts";

const USAGE = {
  list: "wardrobe [list [--of <recipient>]]",
  wear: "wardrobe wear <id>",
  add: "wardrobe add --name <name> --prompt <tags> [--id <id>] [--wear | --to <recipient>]",
  edit: "wardrobe edit <id> [--name <name>] [--prompt <tags>]",
  remove: "wardrobe remove <id>",
  poseList: "wardrobe pose list",
  poseAdd: "wardrobe pose add --name <name> --prompt <tags> [--id <id>] [--moods <face>,<face>… | --faceless] [--full-only] [--named] [--shape portrait|square]",
  poseEdit: "wardrobe pose edit <id> [--name <name>] [--prompt <tags>] [--moods <face>,<face>… | --moods any | --faceless] [--full-only yes|no] [--named yes|no] [--shape portrait|square]",
  poseRemove: "wardrobe pose remove <id>",
};
const textOptions = { name: { type: "string" }, prompt: { type: "string" } } as const;
const options = { ...textOptions, id: { type: "string" } } as const;
const outfitOptions = { ...options, wear: { type: "boolean" }, to: { type: "string" } } as const;
const poseOptions = {
  ...options, moods: { type: "string" }, faceless: { type: "boolean" }, "full-only": { type: "boolean" },
  named: { type: "boolean" }, shape: { type: "string" },
} as const;

const poseEditOptions = {
  ...textOptions, moods: poseOptions.moods, faceless: poseOptions.faceless, shape: poseOptions.shape,
  "full-only": { type: "string" }, named: { type: "string" },
} as const;

type OutfitPatch = { name?: string; prompt?: string };
type PosePatch = OutfitPatch & Pick<PoseSketch, "full_only" | "shape"> & { named?: boolean; mood?: PoseMoods };
type Edit = { kind: "edit"; id: string; patch: OutfitPatch } | { kind: "poseEdit"; id: string; patch: PosePatch };

type Command = Edit | GiftCommand | { kind: "list" | "poseList" } |
  { kind: "wear" | "remove" | "poseRemove"; id: string } |
  { kind: "add"; body: Without<OutfitAddRequest> } | { kind: "poseAdd"; body: Without<PoseAddRequest> };

function usage(reason: string, syntax: string): string {
  return `wardrobe: ${displayLine(reason)}\nUsage: ${syntax}`;
}

function parseFailure(error: unknown, syntax: string): string {
  if (!(error instanceof TypeError)) throw error;
  return usage(error.message.split("\n")[0]!, syntax);
}

function optionError(tokens: readonly { kind: string; name?: string }[]): string | undefined {
  const seen = new Set<string>();
  for (const token of tokens) {
    if (token.kind !== "option" || !token.name) return "unexpected --";
    if (seen.has(token.name)) return `duplicate option --${token.name}`;
    seen.add(token.name);
  }
}

function poseError(shape: unknown): string {
  return shape !== undefined && shape !== "portrait" && shape !== "square"
    ? "--shape must be portrait or square" : "--moods must be a comma-separated list of faces";
}

function commandOf(args: readonly string[]): Command | string {
  if (!args.length) return { kind: "list" };
  const [first, second] = args;
  const kind = first === "pose" ? second === "list" ? "poseList" : second === "add" ? "poseAdd" : second === "edit" ? "poseEdit" : second === "remove" ? "poseRemove" : undefined : first;
  const rest = args.slice(first === "pose" ? 2 : 1);
  switch (kind) {
    case "show": return usage("use wardrobe list instead of wardrobe show", USAGE.list);
    case "list": {
      if (!rest.length) return { kind };
      try {
        const { values, tokens } = parseArgs({ args: rest, options: { of: { type: "string" }, agent: { type: "string" } }, tokens: true });
        const problem = optionError(tokens);
        if (problem) return usage(problem, USAGE.list);
        if (values.of !== undefined && values.agent !== undefined) return usage("use either --of or --agent, not both", USAGE.list);
        const to = values.of ?? values.agent;
        if (!to?.trim()) return usage("--of or --agent needs a recipient", USAGE.list);
        return { kind: "remoteList", to };
      } catch (error) { return parseFailure(error, USAGE.list); }
    }
    case "poseList": return rest.length ? usage(`unexpected argument ${rest[0]}`, USAGE[kind]) : { kind };
    case "wear": case "remove": case "poseRemove": {
      if (!id(rest[0])) return usage("missing or invalid ID", USAGE[kind]);
      if (rest.length > 1) return usage(`unexpected argument ${rest[1]}`, USAGE[kind]);
      return { kind, id: rest[0] };
    }
    case "edit": case "poseEdit": return editCommand(kind, rest);
    case "add": case "poseAdd": {
      try {
        const flags: Partial<typeof outfitOptions & typeof poseOptions> = kind === "poseAdd" ? poseOptions : outfitOptions;
        const { values, tokens } = parseArgs({ args: rest, options: flags, tokens: true });
        const problem = optionError(tokens);
        if (problem) return usage(problem, USAGE[kind]);
        const { name: title, prompt: tags, id: key } = values;
        if (!name(title)) return usage("missing or invalid --name", USAGE[kind]);
        if (!prompt(tags)) return usage("missing or invalid --prompt", USAGE[kind]);
        if (key !== undefined && !id(key)) return usage("invalid --id", USAGE[kind]);
        const base = { name: title, prompt: tags, ...(key === undefined ? {} : { id: key }) };
        if (kind === "add") {
          if (values.to !== undefined) {
            if (typeof values.to !== "string" || !values.to.trim()) return usage("--to needs a recipient", USAGE.add);
            if (values.wear) return usage("cannot combine --to and --wear", USAGE.add);
            return { kind: "gift", to: values.to, body: base };
          }
          return { kind, body: { ...base, ...(values.wear ? { wear: true } : {}) } };
        }
        if (values.faceless && values.moods !== undefined) return usage("cannot combine --moods and --faceless", USAGE[kind]);
        const pose = sketch({ prompt: tags, moods: typeof values.moods === "string" ? values.moods.split(",") : undefined, faceless: values.faceless, full_only: values["full-only"], shape: values.shape });
        if (!pose) return usage(poseError(values.shape), USAGE[kind]);
        return { kind, body: { ...base, ...pose, ...(values.named ? { named: true } : {}) } };
      } catch (error) {
        return parseFailure(error, USAGE[kind]);
      }
    }
    default: return usage(`unknown command ${first === "pose" ? `pose ${second ?? ""}` : first}`, "wardrobe [list|wear|add|edit|remove|pose] (see wardrobe --help)");
  }
}

function editCommand(kind: Edit["kind"], [key, ...args]: readonly string[]): Edit | string {
  if (!id(key)) return usage("missing or invalid ID", USAGE[kind]);
  if (!args.length) return usage("supply at least one option to edit", USAGE[kind]);
  try {
    const flags: Partial<typeof poseEditOptions> = kind === "edit" ? textOptions : poseEditOptions;
    const { values, tokens } = parseArgs({ args, options: flags, tokens: true });
    const problem = optionError(tokens);
    if (problem) return usage(problem, USAGE[kind]);
    const { name: title, prompt: tags, moods, faceless, shape, "full-only": full, named } = values;
    if (title !== undefined && !name(title)) return usage("invalid --name", USAGE[kind]);
    if (tags !== undefined && !prompt(tags)) return usage("invalid --prompt", USAGE[kind]);
    const patch = { ...(title !== undefined && { name: title }), ...(tags !== undefined && { prompt: tags }) };
    if (kind === "edit") return { kind, id: key, patch };
    if (full !== undefined && full !== "yes" && full !== "no") return usage("--full-only must be yes or no", USAGE[kind]);
    if (named !== undefined && named !== "yes" && named !== "no") return usage("--named must be yes or no", USAGE[kind]);
    if (faceless && moods !== undefined) return usage("cannot combine --moods and --faceless", USAGE[kind]);
    const pose = sketch({ prompt: tags ?? "pose", faceless, shape, moods: typeof moods === "string" && moods !== "any" ? moods.split(",") : undefined });
    if (!pose) return usage(poseError(shape), USAGE[kind]);
    const mood: PoseMoods = pose.faceless ? { faceless: true } : pose.moods ? { moods: pose.moods } : {};
    return { kind, id: key, patch: {
      ...patch,
      ...(shape !== undefined && { shape: pose.shape }),
      ...(full !== undefined && { full_only: full === "yes" }),
      ...(named !== undefined && { named: named === "yes" }),
      ...((faceless || moods !== undefined) && { mood }),
    } };
  } catch (error) {
    return parseFailure(error, USAGE[kind]);
  }
}

const ok = (text: string) => ({ code: 0, stdout: `${text}\n`, stderr: "" });
const fail = (text: string, code = 1) => ({ code, stdout: "", stderr: `${text}\n` });
const line = (text: string) => displayLine(text, "preserve-spacing");
const label = ({ id, name }: OutfitRef) => `${line(id)} (${line(name)})`;

function list(kind: "list" | "poseList", { wearing, outfits, poses }: WardrobeResponse) {
  const sampleLabel = (found: boolean) => found ? "sample" : "no sample";
  return kind === "list"
    ? outfits.map((outfit) => `${outfit.id === wearing ? "* " : "  "}${label(outfit)} [${outfit.by === "gift" ? `gift from ${line(outfit.from)}` : outfit.by}; ${sampleLabel(outfit.sample)}]: ${line(outfit.prompt)}`).join("\n") || "No outfits."
    : poses.map((pose) => {
        const flags = [pose.by, pose.shape, pose.named && "named", pose.full_only && "full-only",
          pose.faceless ? "faceless" : pose.moods?.join(",") ?? "all moods", sampleLabel(pose.sample)];
        return `${label(pose)} [${flags.filter(Boolean).join("; ")}]: ${line(pose.prompt)}`;
      }).join("\n") || "No poses.";
}

async function edit(backend: Backend, command: Edit, signal: AbortSignal): Promise<string> {
  const view = await backend.wardrobe(signal);
  const { id } = command;
  if (view.avatar_revision === null) {
    return backend.explainWardrobeEditFailure(command.kind === "edit" ? "outfits" : "poses", id, signal);
  }
  let saved: Sampled<OutfitRef>;
  let redraw: boolean;
  if (command.kind === "edit") {
    const item = view.outfits.find((outfit) => outfit.id === id);
    if (!item) throw new BackendError(404, "not-found", { reason: "not-found" });
    const edited = await backend.editOutfit(id, { name: item.name, prompt: item.prompt, ...command.patch }, signal);
    saved = edited;
    redraw = edited.prompt !== item.prompt;
  } else {
    const item = view.poses.find((pose) => pose.id === id);
    if (!item) throw new BackendError(404, "not-found", { reason: "not-found" });
    const { mood = item.faceless ? { faceless: true as const } : item.moods ? { moods: item.moods } : {}, ...patch } = command.patch;
    const edited = await backend.editPose(id, {
      name: item.name, prompt: item.prompt, full_only: item.full_only, shape: item.shape, named: item.named, ...patch, ...mood,
    }, signal);
    saved = edited;
    redraw = poseDrawingInputJson(edited) !== poseDrawingInputJson(item);
  }
  return `Edited ${label(saved)}; ${redraw ? "its sample will be redrawn" : saved.sample ? "kept its sample" : "its sample is still pending"}.`;
}

export async function runWardrobe(args: readonly string[], env: Readonly<Record<string, string | undefined>>, request?: typeof fetch) {
  if (args.length === 1 && args[0] === "--help") return ok(Object.values(USAGE).join("\n"));
  const command = commandOf(args);
  if (typeof command === "string") return fail(command, 2);
  if (command.kind === "gift" || command.kind === "remoteList") return remoteWardrobe(command, env, request ?? fetch);
  const url = configuredHttpUrl(env.PENELOPE_BACKEND_URL, "base");
  const token = env.PENELOPE_BACKEND_TOKEN;
  if (!url || !token) {
    return fail("wardrobe: set PENELOPE_BACKEND_URL and PENELOPE_BACKEND_TOKEN in the deployment");
  }
  const backend = new Backend({ url: url.href, token, agent: "main", fetch: request, redirect: "manual" });
  const signal = AbortSignal.timeout(10_000);
  let answer: unknown;
  try {
    switch (command.kind) {
      case "list": case "poseList": answer = await backend.wardrobe(signal); break;
      case "wear": answer = await backend.wear(command.id, signal); break;
      case "add": answer = await backend.addOutfit(command.body, signal); break;
      case "poseAdd": answer = await backend.addPose(command.body, signal); break;
      case "edit": case "poseEdit": return ok(await edit(backend, command, signal));
      case "remove": await backend.removeOutfit(command.id, signal); break;
      case "poseRemove": await backend.removePose(command.id, signal); break;
    }
  } catch (error) {
    if (error instanceof BackendError && !error.unreadable) return fail(`wardrobe: HTTP ${error.status}${error.reason === undefined ? "" : `: ${line(error.reason).slice(0, 240)}`}`);
    if (signal.aborted) return fail("wardrobe: request timed out");
    return fail(error instanceof BackendError ? "wardrobe: the backend returned an invalid response" : "wardrobe: could not confirm the request with the backend");
  }
  try {
    switch (command.kind) {
      case "remove": case "poseRemove": return ok(`Removed ${command.id}.`);
      case "wear": return ok(`Wearing ${label((answer as { wearing: OutfitRef }).wearing)}.`);
      case "add": case "poseAdd": return ok(`${command.kind === "add" && command.body.wear ? "Added and wearing" : "Added"} ${label(answer as OutfitRef)}.`);
      case "list": case "poseList": return ok(list(command.kind, answer as WardrobeResponse));
    }
  } catch {
    return fail(signal.aborted ? "wardrobe: request timed out" : "wardrobe: the backend returned an invalid response");
  }
}

if (import.meta.main) {
  const result = await runWardrobe(process.argv.slice(2), process.env);
  process.stdout.write(result.stdout);
  process.stderr.write(result.stderr);
  process.exitCode = result.code;
}
