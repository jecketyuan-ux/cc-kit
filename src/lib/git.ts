import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { errorCode, removeDirectory } from "./fs.js";

export interface GitSource {
  url: string;
  /** Branch, tag, or commit SHA (7–40 hex characters). */
  ref?: string;
  /** Path inside the repository, `/`-separated. */
  subpath?: string;
}

export interface ClonedRepo {
  /** Temporary checkout. The caller must remove it. */
  dir: string;
  /** Full SHA of the checked-out commit. */
  commit: string;
}

const FULL_SHA_RE = /^[0-9a-f]{40}$/i;
const SHORT_SHA_RE = /^[0-9a-f]{7,39}$/i;

export function looksLikeCommitSha(ref: string): boolean {
  return FULL_SHA_RE.test(ref) || SHORT_SHA_RE.test(ref);
}

/**
 * Reject refs git would refuse anyway, plus anything that could be read as an
 * option. Keeps error messages clear and argument injection impossible.
 */
export function assertSafeRef(ref: string): void {
  const hasControl = [...ref].some((ch) => {
    const code = ch.charCodeAt(0);
    return code < 0x20 || code === 0x7f;
  });
  if (
    ref.length === 0 ||
    ref.startsWith("-") ||
    ref.startsWith("/") ||
    ref.endsWith("/") ||
    ref.endsWith(".lock") ||
    ref.includes("..") ||
    ref.includes("@{") ||
    hasControl ||
    /[\s~^:?*[\\]/.test(ref)
  ) {
    throw new Error(`Invalid git ref "${ref}"`);
  }
}

export class GitError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "GitError";
  }
}

/**
 * Check out `source` into a new temporary directory. A commit SHA is fetched
 * directly (shallow) when the server allows it and otherwise found in a full
 * clone. The temporary directory is removed again if anything fails.
 */
export function cloneGitSource(source: GitSource): ClonedRepo {
  if (source.ref) {
    assertSafeRef(source.ref);
  }
  const dir = mkdtempSync(join(tmpdir(), "cc-kit-clone-"));
  try {
    checkout(dir, source);
    const commit = runGit(["rev-parse", "HEAD"], dir).trim();
    return { dir, commit };
  } catch (error) {
    removeDirectory(dir);
    throw error;
  }
}

function checkout(dir: string, { url, ref }: GitSource): void {
  if (!ref) {
    runGit(["clone", "--depth", "1", "--", url, dir]);
    return;
  }

  if (FULL_SHA_RE.test(ref)) {
    try {
      runGit(["init", "--quiet", dir]);
      runGit(["fetch", "--depth", "1", "--", url, ref], dir);
      runGit(["checkout", "--quiet", "--detach", "FETCH_HEAD"], dir);
      return;
    } catch {
      // Server does not allow fetching an unadvertised commit; fall back below.
      resetDirectory(dir);
    }
    cloneAndCheckoutCommit(dir, url, ref);
    return;
  }

  try {
    runGit(["clone", "--depth", "1", "--branch", ref, "--", url, dir]);
  } catch (error) {
    if (!SHORT_SHA_RE.test(ref)) {
      throw error;
    }
    // Not a branch or tag: treat it as an abbreviated commit SHA.
    resetDirectory(dir);
    cloneAndCheckoutCommit(dir, url, ref);
  }
}

function cloneAndCheckoutCommit(dir: string, url: string, sha: string): void {
  runGit(["clone", "--no-checkout", "--", url, dir]);
  try {
    runGit(["checkout", "--quiet", "--detach", `${sha}^{commit}`], dir);
  } catch {
    throw new GitError(`Commit ${sha} was not found in ${url}`);
  }
}

function resetDirectory(dir: string): void {
  removeDirectory(dir);
  mkdirSync(dir, { recursive: true });
}

function runGit(args: string[], cwd?: string): string {
  const result = spawnSync("git", args, {
    cwd,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
    windowsHide: true,
    env: {
      ...process.env,
      // Never hang on a username/password prompt (private or missing repos).
      GIT_TERMINAL_PROMPT: process.env.GIT_TERMINAL_PROMPT ?? "0",
    },
  });
  if (result.error) {
    if (errorCode(result.error) === "ENOENT") {
      throw new GitError("git is not installed or not on PATH; it is needed to add skills from git sources");
    }
    throw result.error;
  }
  if (result.status !== 0) {
    const detail = (result.stderr || result.stdout || "")
      .split(/\r?\n/)
      .filter((line) => line.trim() !== "" && !line.startsWith("Cloning into "))
      .join("\n");
    const hint = args[0] === "clone" || args[0] === "fetch" ? " (is the URL reachable and the ref correct?)" : "";
    throw new GitError(`git ${args[0]} failed${detail ? `: ${detail}` : ""}${hint}`);
  }
  return result.stdout;
}
