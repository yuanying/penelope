import { parseArgs } from "node:util";

import { readInside } from "@penelope/avatar";
import { id, name, outfits, poses, prompt, sketch } from "@penelope/avatar/wardrobe-format";
import type { OutfitAddRequest, OutfitRef, PoseAddRequest, WardrobeResponse, WearRequest } from "@penelope/contract";

const BASE = "/v1/wardrobe";
const QUERY = "?agent=main";
const USAGE = {
  list: "wardrobe [list]",
  wear: "wardrobe wear <id>",
  add: "wardrobe add --name <name> --prompt <tags> [--id <id>] [--wear]",
  remove: "wardrobe remove <id>",
  poseList: "wardrobe pose list",
  poseAdd: "wardrobe pose add --name <name> --prompt <tags> [--id <id>] [--moods <face>,<face>… | --faceless] [--full-only] [--named] [--shape portrait|square]",
  poseRemove: "wardrobe pose remove <id>",
  check: "wardrobe check",
};
const options = { name: { type: "string" }, prompt: { type: "string" }, id: { type: "string" } } as const;
const outfitOptions = { ...options, wear: { type: "boolean" } } as const;
const poseOptions = {
  ...options, moods: { type: "string" }, faceless: { type: "boolean" }, "full-only": { type: "boolean" },
  named: { type: "boolean" }, shape: { type: "string" },
} as const;

type Command = { kind: "list" | "poseList" | "check" } |
  { kind: "wear" | "remove" | "poseRemove"; id: string } |
  { kind: "add"; body: OutfitAddRequest } | { kind: "poseAdd"; body: PoseAddRequest };

function commandOf(args: readonly string[]): Command | string {
  if (!args.length) return { kind: "list" };
  const [first, second] = args;
  const kind = first === "pose" ? second === "list" ? "poseList" : second === "add" ? "poseAdd" : second === "remove" ? "poseRemove" : undefined : first;
  const rest = args.slice(first === "pose" ? 2 : 1);
  switch (kind) {
    case "list": case "poseList": case "check": return rest.length ? USAGE[kind] : { kind };
    case "wear": case "remove": case "poseRemove": return rest.length === 1 && id(rest[0]) ? { kind, id: rest[0] } : USAGE[kind];
    case "add": case "poseAdd": {
      try {
        const flags: Partial<typeof outfitOptions & typeof poseOptions> = kind === "poseAdd" ? poseOptions : outfitOptions;
        const { values, tokens } = parseArgs({ args: rest, options: flags, tokens: true });
        const names = tokens.map((token) => token.kind === "option" ? token.name : undefined);
        const { name: title, prompt: tags, id: key } = values;
        if (names.includes(undefined) || new Set(names).size !== names.length || !name(title) || !prompt(tags) || (key !== undefined && !id(key))) return USAGE[kind];
        const base = { agent: "main", name: title, prompt: tags, ...(key === undefined ? {} : { id: key }) } as const;
        if (kind === "add") return { kind, body: { ...base, ...(values.wear ? { wear: true } : {}) } };
        const pose = sketch({ prompt: tags, moods: typeof values.moods === "string" ? values.moods.split(",") : undefined, faceless: values.faceless, full_only: values["full-only"], shape: values.shape });
        if (!pose) return USAGE[kind];
        return { kind, body: { ...base, ...pose, ...(values.named ? { named: true } : {}) } };
      } catch {
        return USAGE[kind];
      }
    }
    default: return "wardrobe [list|wear|add|remove|pose|check] (see wardrobe --help)";
  }
}

const ok = (text: string) => ({ code: 0, stdout: `${text}\n`, stderr: "" });
const fail = (text: string, code = 1) => ({ code, stdout: "", stderr: `${text}\n` });
const line = (text: string) => text.replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]/g, " ");
const label = ({ id, name }: OutfitRef) => `${line(id)} (${line(name)})`;

function check(dir: string) {
  const problems = ([["wardrobe.yaml", outfits], ["poses.yaml", poses]] as const).flatMap(([file, parse]) => {
    try {
      const parsed = parse(readInside(dir, file));
      return parsed ? parsed.problems.map((problem) => `${file}: ${problem}`) : [`${file}: unreadable YAML or invalid list`];
    } catch (error) {
      return [`${file}: ${line(error instanceof Error ? error.message : "could not read")}`];
    }
  });
  return problems.length ? fail(problems.join("\n")) : ok("Wardrobe and poses are readable.");
}

function list(kind: "list" | "poseList", { wearing, outfits, poses }: WardrobeResponse) {
  const sampleLabel = (found: boolean) => found ? "sample" : "no sample";
  return kind === "list"
    ? outfits.map((outfit) => `${outfit.id === wearing ? "* " : "  "}${label(outfit)} [${sampleLabel(outfit.sample)}]: ${line(outfit.prompt)}`).join("\n") || "No outfits."
    : poses.map((pose) => {
        const flags = [pose.by, pose.shape, pose.named && "named", pose.full_only && "full-only",
          pose.faceless ? "faceless" : pose.moods?.join(",") ?? "all moods", sampleLabel(pose.sample)];
        return `${label(pose)} [${flags.filter(Boolean).join("; ")}]: ${line(pose.prompt)}`;
      }).join("\n") || "No poses.";
}

export async function runWardrobe(args: readonly string[], env: Readonly<Record<string, string | undefined>>, request = fetch, avatarDir = "/memory/avatar") {
  if (args.length === 1 && args[0] === "--help") return ok(Object.values(USAGE).join("\n"));
  const command = commandOf(args);
  if (typeof command === "string") return fail(`Usage: ${command}`, 2);
  if (command.kind === "check") return check(avatarDir);
  const url = URL.parse(env.PENELOPE_BACKEND_URL ?? "");
  const token = env.PENELOPE_BACKEND_TOKEN;
  if (!url || !["http:", "https:"].includes(url.protocol) || url.username || url.password || url.search || url.hash || !token) {
    return fail("wardrobe: set PENELOPE_BACKEND_URL and PENELOPE_BACKEND_TOKEN in the deployment");
  }
  let path = BASE + QUERY;
  let method = "GET";
  let expected = 200;
  let body: WearRequest | OutfitAddRequest | PoseAddRequest | undefined;
  switch (command.kind) {
    case "wear":
      path = `${BASE}/wearing`; method = "PUT"; body = { agent: "main", outfit_id: command.id };
      break;
    case "add": case "poseAdd":
      path = `${BASE}/${command.kind === "add" ? "outfits" : "poses"}`; method = "POST"; expected = 201; body = command.body;
      break;
    case "remove": case "poseRemove":
      path = `${BASE}/${command.kind === "remove" ? "outfits" : "poses"}/${command.id}${QUERY}`; method = "DELETE"; expected = 204;
      break;
  }
  const signal = AbortSignal.timeout(10_000);
  let response: Response;
  try {
    response = await request(`${url.href.replace(/\/+$/, "")}${path}`, {
      method, redirect: "manual", signal,
      headers: { authorization: `Bearer ${token}`, ...(body ? { "content-type": "application/json" } : {}) },
      ...(body ? { body: JSON.stringify(body) } : {}),
    });
  } catch {
    return fail(signal.aborted ? "wardrobe: request timed out" : "wardrobe: could not confirm the request with the backend");
  }
  if (response.status !== expected) {
    const data = await response.json().catch(() => undefined) as { error?: unknown } | undefined;
    const detail = typeof data?.error === "string" ? `: ${line(data.error).slice(0, 240)}` : "";
    return fail(`wardrobe: HTTP ${response.status}${detail}`);
  }
  try {
    switch (command.kind) {
      case "remove": case "poseRemove": return ok(`Removed ${command.id}.`);
      case "wear": return ok(`Wearing ${label((await response.json() as { wearing: OutfitRef }).wearing)}.`);
      case "add": case "poseAdd": return ok(`${command.kind === "add" && command.body.wear ? "Added and wearing" : "Added"} ${label(await response.json() as OutfitRef)}.`);
      case "list": case "poseList": return ok(list(command.kind, await response.json() as WardrobeResponse));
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
