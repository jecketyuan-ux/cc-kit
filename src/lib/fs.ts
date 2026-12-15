import {
  constants,
  copyFileSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readlinkSync,
  realpathSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { getHomeDir } from "./paths.js";

/** Directory names never copied out of a skill source. */
const SKIPPED_NAMES = new Set([".git", "node_modules"]);

export function ensureDir(dir: string): void {
  mkdirSync(dir, { recursive: true });
}

export function writeFileIfMissing(
  path: string,
  contents: string,
  force: boolean,
): "created" | "overwritten" | "skipped" {
  const exists = existsSync(path);
  if (exists && !force) {
    return "skipped";
  }
  ensureDir(dirname(path));
  writeFileSync(path, contents, "utf8");
  return exists ? "overwritten" : "created";
}

/** Follows symlinks. */
export function isDirectory(path: string): boolean {
  try {
    return statSync(path).isDirectory();
  } catch {
    return false;
  }
}

/** Follows symlinks. */
export function isFile(path: string): boolean {
  try {
    return statSync(path).isFile();
  } catch {
    return false;
  }
}

/** True when anything exists at `path`, including a dangling symlink. */
export function pathExists(path: string): boolean {
  try {
    lstatSync(path);
    return true;
  } catch {
    return false;
  }
}

/** True when `child` is `parent` or lies below it. Both should already be resolved. */
export function isInside(parent: string, child: string): boolean {
  const rel = relative(parent, child);
  if (rel === "") {
    return true;
  }
  return rel !== ".." && !rel.startsWith(`..${sep}`) && !isAbsolute(rel);
}

/**
 * Non-hidden child directories of `dir`, sorted. Symlinks that point at a
 * directory count as directories, so linked skills show up in list/doctor.
 */
export function listSubdirectories(dir: string): string[] {
  if (!isDirectory(dir)) {
    return [];
  }
  return readdirSync(dir, { withFileTypes: true })
    .filter((entry) => {
      if (entry.name.startsWith(".")) {
        return false;
      }
      if (entry.isDirectory()) {
        return true;
      }
      return entry.isSymbolicLink() && isDirectory(join(dir, entry.name));
    })
    .map((entry) => join(dir, entry.name))
    .sort();
}

export class UnsafeSymlinkError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "UnsafeSymlinkError";
  }
}

/**
 * Copy a skill directory without following links out of it.
 *
 * - `.git` and `node_modules` are skipped.
 * - A symlink whose target stays inside the skill is recreated as a relative
 *   link, so it keeps working after the source (for example a temporary git
 *   clone) is deleted. Where symlinks cannot be created (Windows without the
 *   privilege), the target is copied instead.
 * - A symlink that points outside the skill, or at nothing, aborts the copy.
 * - Paths in `exclude` are skipped. A repository that installs its own root
 *   skill must not copy its `.claude/` (install workspace, earlier installed
 *   copies, local settings) into the new copy.
 */
export function copySkillTree(src: string, dest: string, options: { exclude?: string[] } = {}): void {
  const root = realpathSync(src);
  const active = new Set<string>();
  const excluded = new Set<string>();
  for (const path of options.exclude ?? []) {
    try {
      excluded.add(realpathSync(path));
    } catch {
      // Does not exist, so nothing to skip.
    }
  }

  const walk = (from: string, to: string): void => {
    active.add(from);
    mkdirSync(to, { recursive: true });
    for (const entry of readdirSync(from, { withFileTypes: true })) {
      const source = join(from, entry.name);
      if (SKIPPED_NAMES.has(entry.name) || excluded.has(source)) {
        continue;
      }
      const target = join(to, entry.name);
      if (entry.isSymbolicLink()) {
        copyLink(source, target);
      } else if (entry.isDirectory()) {
        walk(source, target);
      } else if (entry.isFile()) {
        copyFileSync(source, target, constants.COPYFILE_EXCL);
      }
      // Sockets, FIFOs and devices are not skill content; skip them.
    }
    active.delete(from);
  };

  const copyLink = (source: string, target: string): void => {
    const shown = relative(root, source).split(sep).join("/");
    let resolved: string;
    try {
      resolved = realpathSync(source);
    } catch {
      throw new UnsafeSymlinkError(
        `Symlink "${shown}" (→ ${readlinkSync(source)}) points to a missing file. Fix or remove it in the source.`,
      );
    }
    if (!isInside(root, resolved)) {
      throw new UnsafeSymlinkError(
        `Symlink "${shown}" (→ ${readlinkSync(source)}) points outside the skill directory. Refusing to install it; replace the link with a copy of the file.`,
      );
    }
    const linkTarget = relative(dirname(source), resolved) || ".";
    const targetIsDir = isDirectory(resolved);
    try {
      symlinkSync(linkTarget, target, targetIsDir ? "dir" : "file");
    } catch (error) {
      if (process.platform !== "win32" || errorCode(error) !== "EPERM") {
        throw error;
      }
      // No symlink privilege on Windows: copy the target instead.
      if (!targetIsDir) {
        copyFileSync(resolved, target, constants.COPYFILE_EXCL);
      } else if (!active.has(resolved)) {
        walk(resolved, target);
      }
    }
  };

  walk(root, dest);
}

/** Copy `path` to `path.bak` (or `.bak.1`, `.bak.2`, ...) and return the backup path. */
export function backupFile(path: string): string {
  let candidate = `${path}.bak`;
  for (let i = 1; pathExists(candidate); i++) {
    candidate = `${path}.bak.${i}`;
  }
  copyFileSync(path, candidate, constants.COPYFILE_EXCL);
  return candidate;
}

export function removeDirectory(path: string): void {
  rmSync(path, { recursive: true, force: true, maxRetries: 3 });
}

export function errorCode(error: unknown): string | undefined {
  if (error && typeof error === "object" && "code" in error) {
    const code = (error as { code?: unknown }).code;
    return typeof code === "string" ? code : undefined;
  }
  return undefined;
}

export function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/**
 * A path as the user should see it: relative to `cwd` when below it, else
 * `~/...` when below the home directory (not on Windows), else absolute.
 */
export function displayPath(path: string, cwd: string = process.cwd()): string {
  const absolute = resolve(path);
  const base = resolve(cwd);
  if (absolute !== base && isInside(base, absolute)) {
    return relative(base, absolute);
  }
  const home = getHomeDir();
  if (process.platform !== "win32" && home && absolute !== home && isInside(home, absolute)) {
    return `~/${relative(home, absolute)}`;
  }
  return absolute;
}
