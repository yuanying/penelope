import type { HouseWidgetProblem } from "@penelope/contract";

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

function indexOf(array: unknown[], token: string, path: string): number {
  if (!token.startsWith("[") || !token.endsWith("]")) invalid(path, "Select array elements with [id], not a position");
  const id = token.slice(1, -1);
  let found = -1;
  for (const [i, item] of array.entries()) {
    if (!record(item) || item.id !== id) continue;
    if (found !== -1) invalid(path, "More than one element has this id");
    found = i;
  }
  if (found === -1) invalid(path, "No element has this id");
  return found;
}

function child(parent: unknown, token: string, path: string): unknown {
  if (Array.isArray(parent)) return parent[indexOf(parent, token, path)];
  if (record(parent) && Object.hasOwn(parent, token)) return parent[token];
  invalid(path, "Path does not exist");
}

export function patchData(data: Record<string, unknown>, ops: unknown): Record<string, unknown> {
  if (!Array.isArray(ops) || !ops.length) invalid("/ops", "Expected a nonempty array");
  for (const [i, operation] of ops.entries()) {
    const at = `/ops/${i}`;
    if (!record(operation)) invalid(at, "Expected an operation");
    const { op, path, value } = operation;
    if (op !== "set" && op !== "remove" && op !== "append") invalid(`${at}/op`, "Expected set, append or remove");
    if ((op !== "remove") !== Object.hasOwn(operation, "value") || Object.keys(operation).some(k => !["op", "path", "value"].includes(k))) {
      invalid(at, "Only set and append take a value; no other fields are allowed");
    }
    const location = `${at}/path`;
    if (path === "" && op === "set" && record(value)) {
      data = value;
      continue;
    }
    if (typeof path !== "string" || !path.startsWith("/") || /~(?![01])/.test(path)) invalid(location, "Expected a JSON Pointer");
    const tokens = path.slice(1).split("/").map(s => s.replaceAll("~1", "/").replaceAll("~0", "~"));
    const last = tokens.pop()!;
    let parent: unknown = data;
    for (const token of tokens) parent = child(parent, token, location);
    if (op === "append") {
      const array = child(parent, last, location);
      if (!Array.isArray(array)) invalid(location, "Expected an array");
      array.push(value);
    } else if (Array.isArray(parent)) {
      const index = indexOf(parent, last, location);
      if (op === "remove") parent.splice(index, 1);
      else parent[index] = value;
    } else if (record(parent)) {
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
