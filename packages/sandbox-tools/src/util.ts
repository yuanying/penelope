import { lstat, mkdir } from "node:fs/promises";

export async function ensurePrivateDirectory(path: string): Promise<string> {
  await mkdir(path, { mode: 0o700 }).catch((error: NodeJS.ErrnoException) => {
    if (error.code !== "EEXIST") throw error;
  });
  if (!(await lstat(path)).isDirectory()) throw new Error("Not a directory");
  return path;
}

export function asciiLine(text: string): string {
  return text.replace(/[\x00-\x1f\x7f]/g, " ");
}
