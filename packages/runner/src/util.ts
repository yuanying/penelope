import { lstat, mkdir, rename, writeFile } from "node:fs/promises";

export function gitReadEnv(path = process.env.PATH): NodeJS.ProcessEnv {
  return { PATH: path, GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: "/dev/null", GIT_NO_LAZY_FETCH: "1" };
}

export function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export async function writeAtomic(path: string, text: string): Promise<void> {
  const temporary = `${path}.tmp`;
  await writeFile(temporary, text, { mode: 0o600 });
  await rename(temporary, path);
}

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

const lineControls = /[\u0000-\u001f\u007f-\u009f\u2028\u2029]+/g;

export function displayLine(text: string, mode: "collapse" | "preserve-spacing"): string {
  return mode === "collapse" ? text.replace(lineControls, " ") : text.replace(lineControls, (run) => " ".repeat(run.length));
}

export function displayParagraph(text: string): string {
  return text.replace(/[\x00-\x08\x0b-\x1f\x7f-\x9f]/g, " ");
}
