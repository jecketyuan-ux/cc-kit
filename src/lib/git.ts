import { spawn, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { errorCode, removeDirectory } from "./fs.js";
import { stopProcessTree } from "./process.js";
import { redactCredentials } from "./text.js";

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
  /** cc-kit ended git (no progress, or interrupted), so trying again makes no sense. */
  readonly stopped: boolean;

  constructor(message: string, stopped = false) {
    super(redactCredentials(message));
    this.name = "GitError";
    this.stopped = stopped;
  }
}

export interface CloneOptions {
  /** Stops git and rejects. */
  signal?: AbortSignal;
  /** Give up when a transfer shows no progress for this long. Default 2 minutes. */
  idleTimeoutMs?: number;
}

/**
 * Check out `source` into a new temporary directory. A commit SHA is fetched
 * directly (shallow) when the server allows it and otherwise found in a full
 * clone. The temporary directory is removed again if anything fails.
 */
export async function cloneGitSource(source: GitSource, options: CloneOptions = {}): Promise<ClonedRepo> {
  if (source.ref) {
    assertSafeRef(source.ref);
  }
  const dir = mkdtempSync(join(tmpdir(), "cc-kit-clone-"));
  const local: GitRunOptions = { cwd: dir, signal: options.signal };
  try {
    const revision = await download(dir, source, options);
    const commit = await runGit(["rev-parse", "--verify", "--quiet", `${revision}^{commit}`], local).catch(() => {
      throw new GitError(
        source.ref ? `Commit ${source.ref} was not found in ${source.url}` : `${source.url} has no commits yet`,
      );
    });
    // Separate from the clone: filters such as Git LFS download here, without
    // progress output and with their own timeouts.
    await runGit(["checkout", "--quiet", "--detach", commit.trim()], local);
    return { dir, commit: commit.trim() };
  } catch (error) {
    removeDirectory(dir);
    throw error;
  }
}

/** Get the commit for `ref` into `dir` without checking out files. Returns the revision to check out. */
async function download(
  dir: string,
  { url, ref }: GitSource,
  { signal, idleTimeoutMs = IDLE_TIMEOUT_MS }: CloneOptions,
): Promise<string> {
  const clone = (...flags: string[]): Promise<string> =>
    runGit(["clone", "--no-checkout", "--progress", ...flags, "--", url, dir], { signal, idleTimeoutMs });

  if (!ref) {
    await clone("--depth", "1");
    return "HEAD";
  }
  if (FULL_SHA_RE.test(ref)) {
    try {
      await runGit(["init", "--quiet", dir], { signal });
      await runGit(["fetch", "--progress", "--depth", "1", "--", url, ref], { cwd: dir, signal, idleTimeoutMs });
      return "FETCH_HEAD";
    } catch (error) {
      if (!(error instanceof GitError) || error.stopped) {
        throw error;
      }
      // Server does not allow fetching an unadvertised commit; search a full clone.
    }
  } else {
    try {
      await clone("--depth", "1", "--branch", ref);
      return "HEAD";
    } catch (error) {
      if (!(error instanceof GitError) || error.stopped || !SHORT_SHA_RE.test(ref)) {
        throw error;
      }
      // Not a branch or tag: treat it as an abbreviated commit SHA.
    }
  }
  resetDirectory(dir);
  await clone();
  return ref;
}

function resetDirectory(dir: string): void {
  removeDirectory(dir);
  mkdirSync(dir, { recursive: true });
}

/** What `git rev-parse --local-env-vars` prints, plus the marker that blocks ref updates in a pre-receive hook. */
const REPOSITORY_VARIABLES = [
  "GIT_ALTERNATE_OBJECT_DIRECTORIES",
  "GIT_COMMON_DIR",
  "GIT_CONFIG",
  "GIT_DIR",
  "GIT_GRAFT_FILE",
  "GIT_IMPLICIT_WORK_TREE",
  "GIT_INDEX_FILE",
  "GIT_INTERNAL_SUPER_PREFIX",
  "GIT_NO_REPLACE_OBJECTS",
  "GIT_OBJECT_DIRECTORY",
  "GIT_PREFIX",
  "GIT_QUARANTINE_PATH",
  "GIT_REPLACE_REF_BASE",
  "GIT_SHALLOW_FILE",
  "GIT_WORK_TREE",
];
/** Also printed by git, but these carry the user's settings; some CI systems pass credentials this way. */
const CONFIGURATION_VARIABLES = new Set(["GIT_CONFIG_COUNT", "GIT_CONFIG_PARAMETERS"]);

let repositoryVariables: Set<string> | undefined;

/**
 * The environment for git, without the variables that tie it to the repository
 * cc-kit was started from. Git sets them for hooks and aliases, and with them a
 * "clone" would move HEAD and rewrite the index of the user's own repository.
 * Git itself clears the same list before it works on a submodule.
 */
function gitEnvironment(): NodeJS.ProcessEnv {
  if (!repositoryVariables) {
    // Ask git as well, so a variable added by a newer version is covered.
    const { stdout } = spawnSync("git", ["rev-parse", "--local-env-vars"], { encoding: "utf8", windowsHide: true });
    repositoryVariables = new Set([...REPOSITORY_VARIABLES, ...(stdout ?? "").split(/\s+/)]);
  }
  const env: NodeJS.ProcessEnv = {};
  for (const [name, value] of Object.entries(process.env)) {
    if (!repositoryVariables.has(name) || CONFIGURATION_VARIABLES.has(name)) {
      env[name] = value;
    }
  }
  // Never hang on a username/password prompt (private or missing repos).
  env.GIT_TERMINAL_PROMPT ??= "0";
  // Messages in English, so progress output can be told from errors.
  env.LANGUAGE = "en";
  return env;
}

interface GitRunOptions extends CloneOptions {
  cwd?: string;
}

const IDLE_TIMEOUT_MS = 120_000;
/** Enough for any error message; the start of a long progress log is dropped. */
const MAX_STDERR_CHARS = 64 * 1024;
/** A background process of git or ssh may keep the pipes open after git has ended. */
const PIPE_DRAIN_MS = 500;

async function runGit(args: string[], { cwd, signal, idleTimeoutMs }: GitRunOptions = {}): Promise<string> {
  signal?.throwIfAborted();
  const command = `git ${args[0]}`;
  const child = spawn("git", args, {
    cwd,
    env: gitEnvironment(),
    stdio: ["ignore", "pipe", "pipe"],
    windowsHide: true,
  });

  let stopped: { reason: GitError; done: Promise<void> } | undefined;
  const stop = (reason: string): void => {
    if (child.pid !== undefined && !stopped) {
      stopped = { reason: new GitError(reason, true), done: stopProcessTree(child.pid) };
    }
  };
  const onAbort = (): void => stop(`${command} was interrupted`);
  signal?.addEventListener("abort", onAbort, { once: true });
  const idle =
    idleTimeoutMs === undefined
      ? undefined
      : setTimeout(() => {
          stop(
            `${command} showed no progress for ${idleTimeoutMs / 1000} s and was stopped. Check the connection, or clone the repository yourself and pass its local path.`,
          );
        }, idleTimeoutMs);

  let stdout = "";
  let stderr = "";
  child.stdout.setEncoding("utf8").on("data", (chunk: string) => {
    stdout += chunk;
    idle?.refresh();
  });
  child.stderr.setEncoding("utf8").on("data", (chunk: string) => {
    stderr = (stderr + chunk).slice(-MAX_STDERR_CHARS);
    idle?.refresh();
  });
  child.on("exit", () => {
    setTimeout(() => {
      child.stdout.destroy();
      child.stderr.destroy();
    }, PIPE_DRAIN_MS).unref();
  });

  try {
    const [status, killedBy] = await new Promise<[number | null, NodeJS.Signals | null]>((resolve, reject) => {
      child.on("error", (error) => {
        reject(
          errorCode(error) === "ENOENT"
            ? new GitError("git is not installed or not on PATH; it is needed to add skills from git sources")
            : error,
        );
      });
      child.on("close", (code, signalName) => resolve([code, signalName]));
    });
    if (stopped) {
      throw stopped.reason;
    }
    if (status !== 0) {
      const detail = errorDetail(stderr);
      const hint = /^(?:clone|fetch)$/.test(args[0] ?? "") ? " (is the URL reachable and the ref correct?)" : "";
      throw new GitError(`${command} ${killedBy ? `was ended by ${killedBy}` : "failed"}${detail ? `: ${detail}` : ""}${hint}`);
    }
    return stdout;
  } finally {
    clearTimeout(idle);
    signal?.removeEventListener("abort", onAbort);
    await stopped?.done;
  }
}

const PROGRESS_LINE = /^(?:Cloning into |(?:remote: )?(?:[A-Z][a-z]+ (?:objects|deltas|files|content): |Total \d))/;

/** What git wrote to stderr, without progress output. */
function errorDetail(stderr: string): string {
  return stderr
    .split("\n")
    .map((line) => line.trimEnd().split("\r").at(-1) ?? "")
    .filter((line) => line.trim() !== "" && !PROGRESS_LINE.test(line))
    .join("\n");
}
