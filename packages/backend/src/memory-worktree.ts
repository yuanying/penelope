import { randomUUID } from "node:crypto";
import { closeSync, constants, fchmodSync, fchownSync, fstatSync, linkSync, lstatSync, mkdirSync, openSync, readSync, renameSync, unlinkSync, writeFileSync } from "node:fs";

export type WorktreeFile = { bytes: Buffer; executable: boolean };

export function replaceMemoryFile(root: string, path: string, original: Buffer, executable: boolean, body?: Buffer): boolean {
  return updateMemoryFile(root, path, { bytes: original, executable }, body === undefined ? undefined : { bytes: body, executable });
}

export function updateMemoryFile(root: string, path: string, original: WorktreeFile | null, replacement?: WorktreeFile | null): boolean {
  // In the Linux backend, pin each directory before opening its children. A
  // symlink swapped into the work tree must never redirect backend writes.
  const names = path.split("/");
  const parents: Array<{ fd: number; name: string }> = [];
  const directory = constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW;
  const openDir = (name: string) => { const fd = openSync(name, directory); parents.push({ fd, name }); return `/proc/self/fd/${fd}`; };
  let temporary: string | undefined;
  let file: number | undefined;
  try {
    let dir = openDir(root);
    const gid = fstatSync(parents[0]!.fd).gid;
    for (const name of names.slice(0, -1)) {
      const next = `${dir}/${name}`;
      try { dir = openDir(next); }
      catch (error) {
        if (original !== null || (error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
        if (!replacement) return true;
        mkdirSync(next, { mode: 0o770 });
        dir = openDir(next);
        const { fd } = parents.at(-1)!;
        if (fstatSync(fd).gid !== gid) fchownSync(fd, -1, gid);
        fchmodSync(fd, 0o2775);
      }
    }
    const target = `${dir}/${names.at(-1)!}`;
    if (replacement) {
      const name = `${dir}/.penelope-save-${randomUUID()}`;
      const fd = openSync(name, "wx", 0o600);
      temporary = name;
      try {
        if (fstatSync(fd).gid !== gid) fchownSync(fd, -1, gid);
        writeFileSync(fd, replacement.bytes);
        fchmodSync(fd, replacement.executable ? 0o770 : 0o660);
      } finally { closeSync(fd); }
    }
    const before = original === null ? undefined : (() => {
      // O_NONBLOCK prevents a FIFO from making the check wait for a writer.
      file = openSync(target, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
      return fstatSync(file, { bigint: true });
    })();
    if (before && original) {
      if (!before.isFile() || before.size !== BigInt(original.bytes.length) || Boolean(before.mode & 0o100n) !== original.executable) return false;
      const seen = Buffer.alloc(original.bytes.length);
      for (let offset = 0; offset < seen.length;) {
        const n = readSync(file!, seen, offset, seen.length - offset, offset);
        if (!n) return false;
        offset += n;
      }
      if (!seen.equals(original.bytes)) return false;
    }
    for (const { fd, name } of parents) {
      const opened = fstatSync(fd, { bigint: true });
      const linked = lstatSync(name, { bigint: true });
      if (opened.dev !== linked.dev || opened.ino !== linked.ino) return false;
    }
    if (!before) {
      if (temporary !== undefined) linkSync(temporary, target);
      else {
        try { lstatSync(target); return false; }
        catch (error) { if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error; }
      }
      return true;
    }
    const linked = lstatSync(target, { bigint: true });
    if (before.dev !== linked.dev || before.ino !== linked.ino || before.ctimeNs !== linked.ctimeNs) return false;
    if (replacement === null) unlinkSync(target);
    if (temporary !== undefined) {
      renameSync(temporary, target);
      temporary = undefined;
    }
    return true;
  } catch (error) {
    // Moving or deleting a file (or a parent directory) leaves no safe target.
    if (["ENOENT", "ELOOP", "ENOTDIR", "EISDIR", "EEXIST"].includes((error as NodeJS.ErrnoException).code ?? "")) return false;
    throw error;
  } finally {
    try {
      if (temporary !== undefined) unlinkSync(temporary);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    } finally {
      if (file !== undefined) closeSync(file);
      for (const { fd } of parents.reverse()) closeSync(fd);
    }
  }
}
