import { randomUUID } from "node:crypto";

import type { HouseWidgetContext, HouseWidgetInputs, HouseWidgetOperation, HouseWidgetProblem } from "@penelope/contract";

export class InvalidWidget extends Error {
  readonly problems: HouseWidgetProblem[];

  constructor(problems: HouseWidgetProblem[]) {
    super("invalid-widget");
    this.problems = problems;
  }
}

export function invalid(path: string, message: string): never {
  throw new InvalidWidget([{ path, message }]);
}

export function record(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

type Press = { context: HouseWidgetContext; inputs: HouseWidgetInputs; actor: string; now: string };
type Token = string | { id: string };

function pointerToken(segment: string, path: string, press?: Press): Token {
  const token = segment.replaceAll("~1", "/").replaceAll("~0", "~");
  if (!press || !token.startsWith("[$")) return token;
  const name = token.slice(2, -1);
  const id = press.context[name];
  if (!Object.hasOwn(press.context, name) || typeof id !== "string") invalid(path, "Expected a string id in context");
  return { id };
}

function resolve(value: unknown, press: Press): unknown {
  if (Array.isArray(value)) return value.map(item => resolve(item, press));
  if (!record(value)) return value;
  if (value.$ === "actor") return press.actor;
  if (value.$ === "now") return press.now;
  if (value.$ === "input") return structuredClone(press.inputs[value.id as string]);
  return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, resolve(v, press)]));
}

function indexOf(array: unknown[], token: Token, path: string): number {
  if (typeof token === "string" && !(token.startsWith("[") && token.endsWith("]"))) invalid(path, "Select array elements with [id], not a position");
  const id = typeof token === "string" ? token.slice(1, -1) : token.id;
  let found = -1;
  for (const [i, item] of array.entries()) {
    if (!record(item) || item.id !== id) continue;
    if (found !== -1) invalid(path, "More than one element has this id");
    found = i;
  }
  if (found === -1) invalid(path, "No element has this id");
  return found;
}

function child(parent: unknown, token: Token, path: string): unknown {
  if (Array.isArray(parent)) return parent[indexOf(parent, token, path)];
  if (typeof token === "string" && record(parent) && Object.hasOwn(parent, token)) return parent[token];
  invalid(path, "Path does not exist");
}

export function patchData(data: Record<string, unknown>, ops: HouseWidgetOperation[], press?: Press): Record<string, unknown> {
  for (const [i, operation] of ops.entries()) {
    const { op, path } = operation;
    const value = op === "remove" ? undefined : press ? resolve(operation.value, press) : operation.value;
    const location = `/ops/${i}/path`;
    if (path === "" && record(value)) {
      data = value;
      continue;
    }
    const tokens = path.slice(1).split("/").map(s => pointerToken(s, location, press));
    const last = tokens.pop()!;
    let parent: unknown = data;
    for (const token of tokens) parent = child(parent, token, location);
    if (op === "append") {
      const array = child(parent, last, location);
      if (!Array.isArray(array)) invalid(location, "Expected an array");
      if (press && record(value) && record(value.id) && value.id.$ === "newId") {
        do { value.id = randomUUID(); } while (array.some(item => record(item) && item.id === value.id));
      }
      array.push(value);
    } else if (Array.isArray(parent)) {
      const index = indexOf(parent, last, location);
      if (op === "remove") parent.splice(index, 1);
      else parent[index] = value;
    } else if (typeof last === "string" && record(parent)) {
      if (op === "remove") {
        if (!Object.hasOwn(parent, last)) invalid(location, "Path does not exist");
        delete parent[last];
      } else {
        Object.defineProperty(parent, last, { value, enumerable: true, writable: true, configurable: true });
      }
    } else invalid(location, "Expected an object or array");
  }
  return data;
}
