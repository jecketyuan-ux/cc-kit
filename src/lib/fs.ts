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
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { getHomeDir, PROJECT_CLAUDE_DIR } from "./paths.js";
import { printable } from "./text.js";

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
 * Child directories of `dir`, sorted. Symlinks that point at a directory count
 * as directories, and hidden ones are included: Claude Code loads skills from
 * both.
 */
export function listSubdirectories(dir: string): string[] {
  if (!isDirectory(dir)) {
    return [];
  }
  return readdirSync(dir, { withFileTypes: true })
    .filter((entry) => entry.isDirectory() || (entry.isSymbolicLink() && isDirectory(join(dir, entry.name))))
    .map((entry) => join(dir, entry.name))
    .sort();
}

export class UnsafeSymlinkError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "UnsafeSymlinkError";
  }
}

/** Left out of every copy without a word: never part of a skill. */
const SILENTLY_SKIPPED = new Set([".git", ".ds_store"]);
/** Dependencies, caches and secrets of whoever made the skill. */
const LEFT_OUT = new Set(["node_modules", "__pycache__", ".venv", ".env"]);
/**
 * At the top of a skill these belong to the project around it: its own Claude
 * settings, and a manifest that makes Claude Code load the skill as a plugin,
 * whose hooks and MCP servers start without the skill being used.
 */
const LEFT_OUT_AT_ROOT = new Set([PROJECT_CLAUDE_DIR, ".claude-plugin"]);

/** The name as a file system that ignores case, trailing dots and invisible characters sees it. */
function foldName(name: string): string {
  return name
    .replace(/\p{Default_Ignorable_Code_Point}/gu, "")
    .replace(/[. ]+$/, "")
    .toLowerCase();
}

function isLeftOut(dir: string, entry: string, atRoot: boolean): boolean {
  const name = foldName(entry);
  return (
    LEFT_OUT.has(name) ||
    (atRoot && LEFT_OUT_AT_ROOT.has(name)) ||
    (name.startsWith(".env.") && !/\.(?:example|sample|template|dist|defaults)$/.test(name)) ||
    (name === "settings.local.json" && foldName(basename(dir)) === PROJECT_CLAUDE_DIR) ||
    existsSync(join(dir, entry, "pyvenv.cfg"))
  );
}

/**
 * Copy a skill directory without following links out of it. Returns the files
 * and folders that were left out (folders with a trailing `/`).
 *
 * - Dependencies, caches, `.env` files and local Claude settings are left out.
 * - A symlink whose target stays inside the skill is recreated as a relative
 *   link, so it keeps working after the source (for example a temporary git
 *   clone) is deleted. Where symlinks cannot be created (Windows without the
 *   privilege), the target is copied instead.
 * - A symlink that points outside the skill, or at nothing, aborts the copy.
 * - Paths in `exclude` are left out. A repository that installs its own root
 *   skill must not copy the install workspace into itself.
 */
export function copySkillTree(src: string, dest: string, options: { exclude?: string[] } = {}): string[] {
  const root = realpathSync(src);
  const leftOut: string[] = [];
  const links: { target: string; shown: string }[] = [];
  const active = new Set<string>();
  const excluded = new Set<string>();
  for (const path of options.exclude ?? []) {
    try {
      excluded.add(realpathSync(path));
    } catch {
      // Does not exist, so nothing to skip.
    }
  }
  const shownPath = (path: string): string => relative(root, path).split(sep).join("/");

  const walk = (from: string, to: string): void => {
    active.add(from);
    mkdirSync(to, { recursive: true });
    for (const entry of readdirSync(from, { withFileTypes: true })) {
      const source = join(from, entry.name);
      if (SILENTLY_SKIPPED.has(foldName(entry.name))) {
        continue;
      }
      if (excluded.has(source) || isLeftOut(from, entry.name, from === root)) {
        leftOut.push(`${shownPath(source)}${entry.isDirectory() ? "/" : ""}`);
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
    const shown = printable(shownPath(source));
    const points = `Symlink "${shown}" (→ ${printable(readlinkSync(source))}) points`;
    let resolved: string;
    try {
      resolved = realpathSync(source);
    } catch {
      throw new UnsafeSymlinkError(`${points} to a missing file. Fix or remove it in the source.`);
    }
    if (!isInside(root, resolved)) {
      throw new UnsafeSymlinkError(
        `${points} outside the skill directory. Refusing to install it; replace the link with a copy of the file.`,
      );
    }
    const linkTarget = relative(dirname(source), resolved) || ".";
    const targetIsDir = isDirectory(resolved);
    try {
      symlinkSync(linkTarget, target, targetIsDir ? "dir" : "file");
      links.push({ target, shown: shownPath(source) });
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
  for (const link of links.filter(({ target }) => !existsSync(target))) {
    // Points at something that was left out.
    rmSync(link.target);
    leftOut.push(link.shown);
  }
  return leftOut.sort();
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
 * Control and invisible characters are escaped.
 */
export function displayPath(path: string, cwd: string = process.cwd()): string {
  const absolute = resolve(path);
  const base = resolve(cwd);
  if (absolute !== base && isInside(base, absolute)) {
    return printable(relative(base, absolute));
  }
  const home = getHomeDir();
  if (process.platform !== "win32" && home && absolute !== home && isInside(home, absolute)) {
    return printable(`~/${relative(home, absolute)}`);
  }
  return printable(absolute);
}
