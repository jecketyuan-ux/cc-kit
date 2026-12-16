import { realpathSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { type FoundSkills, findSkillsInTree } from "./discover.js";
import { isDirectory, isFile, isInside, pathExists, removeDirectory } from "./fs.js";
import { assertSafeRef, type ClonedRepo, cloneGitSource, GitError } from "./git.js";
import { resolveUserPath, SKILL_FILENAME } from "./paths.js";
import { findPackSkill, listPackSkills } from "./skills.js";
import { redactCredentials } from "./text.js";

/** `input` is the argument as given, without credentials. */
export type SkillSource =
  | { kind: "local"; input: string; path: string }
  | { kind: "pack"; input: string; name: string; path: string }
  | {
      kind: "git";
      input: string;
      url: string;
      /** `url` without credentials, for messages. */
      displayUrl: string;
      ref?: string;
      subpath?: string;
      /** Last path segment of the URL without `.git`. */
      repoName: string;
    };

const GITHUB_PREFIX = "github:";
const GITHUB_SHORTHAND_RE = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;
const GITHUB_WEB_RE = /^https?:\/\/(?:www\.)?github\.com\/([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+?)(?:\.git)?(?:\/(.*))?$/i;
const EXPLICIT_GIT_RE = /^(?:git@[^\s/:]+:\S+|(?:ssh|git|https?|file):\/\/\S+)$/i;
const SOURCE_FORMS =
  "a local path (./dir), a starter pack name, owner/repo[#ref:path], github:owner/repo[#ref:path], a GitHub URL (https://github.com/owner/repo/tree/<ref>/<path>), or a git URL";

/**
 * Decide what a `skill add` argument refers to. Rules, in order:
 *
 * 1. `github:owner/repo[#ref:path]`
 * 2. GitHub web URLs, including `/tree/<ref>/<path>` and `/blob/<ref>/<path>`
 * 3. Explicit git URLs (`git@host:`, `ssh://`, `git://`, `http(s)://`, `file://`)
 * 4. Anything path-like (`.`, `/`, `~`, a drive letter, a backslash) is local
 *    and must exist; it never falls back to GitHub
 * 5. A bare name is a starter pack skill, else a local directory
 * 6. An existing local directory, else `owner/repo` shorthand for GitHub
 *
 * Git sources take an optional `#ref:path`, `#ref:` or `#path` suffix.
 */
export function parseSkillSource(argument: string, cwd: string = process.cwd()): SkillSource {
  const source = argument.trim();
  const input = redactCredentials(argument);
  if (!source) {
    throw new Error("Skill source must not be empty");
  }

  if (source.toLowerCase().startsWith(GITHUB_PREFIX)) {
    const { base, fragment } = splitFragment(source.slice(GITHUB_PREFIX.length));
    if (!GITHUB_SHORTHAND_RE.test(base)) {
      throw new Error(`Invalid GitHub source "${input}". Expected github:owner/repo[#ref:path].`);
    }
    return gitSource(input, githubUrl(base), fragment);
  }

  if (isPathLike(source)) {
    const path = resolveUserPath(source, cwd);
    if (!pathExists(path)) {
      throw new Error(`Local path "${source}" does not exist (resolved to ${path})`);
    }
    const dir = localSkillDir(path);
    if (!dir) {
      throw new Error(`Local source "${source}" is not a directory or a ${SKILL_FILENAME} file`);
    }
    return { kind: "local", input, path: dir };
  }

  const { base, fragment } = splitFragment(source);
  const web = parseGithubWebUrl(base);
  if (web) {
    return gitSource(input, web.url, fragment, web);
  }
  if (EXPLICIT_GIT_RE.test(base)) {
    return gitSource(input, base, fragment);
  }

  if (!source.includes("/")) {
    const pack = findPackSkill(source);
    if (pack) {
      return { kind: "pack", input, name: source, path: pack };
    }
    const local = localSkillDir(resolveUserPath(source, cwd));
    if (local) {
      return { kind: "local", input, path: local };
    }
    const packs = listPackSkills()
      .map((skill) => skill.name)
      .sort();
    throw new Error(
      `Cannot resolve skill source "${input}": no starter pack skill or local directory has that name.` +
        (packs.length > 0 ? ` Starter pack: ${packs.join(", ")}.` : "") +
        ` Expected ${SOURCE_FORMS}.`,
    );
  }

  const local = localSkillDir(resolveUserPath(source, cwd));
  if (local) {
    return { kind: "local", input, path: local };
  }
  if (GITHUB_SHORTHAND_RE.test(base)) {
    return gitSource(input, githubUrl(base), fragment);
  }
  throw new Error(`Cannot resolve skill source "${input}". Expected ${SOURCE_FORMS}.`);
}

/** A local directory, or the directory of a SKILL.md file someone pointed at. */
function localSkillDir(path: string): string | undefined {
  if (isDirectory(path)) {
    return path;
  }
  if (basename(path) === SKILL_FILENAME && isFile(path)) {
    return dirname(path);
  }
  return undefined;
}

function isPathLike(source: string): boolean {
  return (
    source.startsWith(".") ||
    source.startsWith("/") ||
    source.startsWith("~") ||
    /^[A-Za-z]:[\\/]/.test(source) ||
    source.includes("\\")
  );
}

function splitFragment(source: string): { base: string; fragment?: string } {
  const hash = source.indexOf("#");
  if (hash === -1) {
    return { base: source };
  }
  return { base: source.slice(0, hash), fragment: source.slice(hash + 1) };
}

function githubUrl(shorthand: string): string {
  const [owner, repo] = shorthand.split("/") as [string, string];
  return `https://github.com/${owner}/${repo.replace(/\.git$/i, "")}.git`;
}

function parseGithubWebUrl(base: string): { url: string; ref?: string; subpath?: string } | undefined {
  const withoutQuery = base.replace(/[?].*$/, "");
  const match = GITHUB_WEB_RE.exec(withoutQuery);
  if (!match) {
    return undefined;
  }
  const [, owner, repo, rest] = match as unknown as [string, string, string, string | undefined];
  const url = `https://github.com/${owner}/${repo}.git`;
  const segments = (rest ?? "").split("/").filter(Boolean).map(decodeSegment);
  if (segments.length === 0) {
    return { url };
  }
  const [kind, ref, ...path] = segments;
  if ((kind !== "tree" && kind !== "blob") || !ref) {
    throw new Error(
      `Unsupported GitHub URL "${redactCredentials(base)}". Use https://github.com/owner/repo or https://github.com/owner/repo/tree/<ref>/<path>.`,
    );
  }
  return { url, ref, subpath: path.join("/") || undefined };
}

function decodeSegment(segment: string): string {
  try {
    return decodeURIComponent(segment);
  } catch {
    return segment;
  }
}

function gitSource(
  input: string,
  url: string,
  fragment: string | undefined,
  defaults: { ref?: string; subpath?: string } = {},
): SkillSource {
  let { ref, subpath } = defaults;
  if (fragment) {
    const colon = fragment.indexOf(":");
    if (colon === -1) {
      subpath = fragment;
    } else {
      ref = fragment.slice(0, colon) || ref;
      subpath = fragment.slice(colon + 1) || subpath;
    }
  }
  if (ref) {
    assertSafeRef(ref);
  }
  return {
    kind: "git",
    input,
    url,
    displayUrl: redactCredentials(url),
    ref: ref || undefined,
    subpath: normalizeSubpath(subpath, input),
    repoName: repoNameFromUrl(url),
  };
}

function normalizeSubpath(subpath: string | undefined, input: string): string | undefined {
  if (!subpath) {
    return undefined;
  }
  const segments = subpath
    .replace(/\\/g, "/")
    .split("/")
    .filter((segment) => segment !== "" && segment !== ".");
  if (segments.includes("..")) {
    throw new Error(`Invalid path in "${input}": ".." is not allowed`);
  }
  if (segments.at(-1) === "SKILL.md") {
    segments.pop();
  }
  return segments.length > 0 ? segments.join("/") : undefined;
}

function repoNameFromUrl(url: string): string {
  const trimmed = url.replace(/[/\\]+$/, "").replace(/\.git$/i, "");
  const cut = Math.max(trimmed.lastIndexOf("/"), trimmed.lastIndexOf(":"));
  return trimmed.slice(cut + 1);
}

export interface MaterializedSource {
  source: SkillSource;
  found: FoundSkills;
  /** Resolved root of the temporary checkout (git sources only). */
  checkoutRoot?: string;
  /** Checked-out commit (git sources only). */
  commit?: string;
  /** Remove temporary files. Safe to call more than once. */
  cleanup(): void;
}

export interface MaterializeOptions {
  signal?: AbortSignal;
  /** Skills folder that is installed into; it is never a source. */
  skillsDir?: string;
}

/** Fetch the source if needed and find the skill directories in it. */
export async function materializeSource(
  source: SkillSource,
  { signal, skillsDir }: MaterializeOptions = {},
): Promise<MaterializedSource> {
  if (source.kind !== "git") {
    return { source, found: findSkillsInTree(source.path, { exclude: skillsDir }), cleanup: () => {} };
  }

  let repo: ClonedRepo;
  try {
    repo = await cloneGitSource(source, { signal });
  } catch (error) {
    if (error instanceof GitError && source.ref && /^https?:\/\/(?:www\.)?github\.com\/[^#]*\/(?:tree|blob)\//i.test(source.input)) {
      throw new GitError(
        `${error.message}\nIf the branch or tag name contains "/", the URL is ambiguous; use owner/repo#<ref>:<path> instead.`,
      );
    }
    throw error;
  }
  let cleaned = false;
  const cleanup = (): void => {
    if (!cleaned) {
      cleaned = true;
      removeDirectory(repo.dir);
    }
  };

  try {
    const checkoutRoot = realpathSync(repo.dir);
    let root = checkoutRoot;
    const at = source.ref ? ` at ${source.ref}` : "";
    if (source.subpath) {
      const candidate = join(checkoutRoot, source.subpath);
      if (!pathExists(candidate)) {
        throw new Error(`Path "${source.subpath}" does not exist in ${source.displayUrl}${at}`);
      }
      root = realpathSync(candidate);
      if (!isInside(checkoutRoot, root)) {
        throw new Error(`Path "${source.subpath}" in ${source.displayUrl} resolves outside the repository`);
      }
    }
    return { source, found: findSkillsInTree(root, { checkoutRoot }), checkoutRoot, commit: repo.commit, cleanup };
  } catch (error) {
    cleanup();
    throw error;
  }
}
