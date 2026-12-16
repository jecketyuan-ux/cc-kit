import { type ChildProcessWithoutNullStreams, spawn, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readdirSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath, pathToFileURL } from "node:url";

export const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
export const CLI = join(REPO_ROOT, "dist", "cli.js");
export const isWindows = process.platform === "win32";

export interface RunResult {
  status: number | null;
  stdout: string;
  stderr: string;
  /** stdout and stderr together, for assertions that do not care which. */
  output: string;
}

/** Makes a process take stdin for a terminal. Like one, and unlike a pipe, it then does not keep the process alive while paused. */
const TERMINAL_PRELOAD = `data:text/javascript,${encodeURIComponent(
  'process.stdin.isTTY = true; process.stdin.on("pause", () => process.stdin.unref());',
)}`;

/** A CLI that is still running. */
export interface RunningCli {
  child: ChildProcessWithoutNullStreams;
  /** Resolves once the output contains `text`. */
  shows(text: string): Promise<void>;
  exited: Promise<RunResult>;
}

/**
 * An isolated world for one test: its own project directory, HOME, TMPDIR and
 * git configuration. `https://github.com/<owner>/<repo>` is rewritten to local
 * fixture repositories under `github/`, so no test touches the network.
 */
export class Sandbox {
  readonly root: string;
  readonly project: string;
  readonly home: string;
  readonly tmp: string;
  readonly github: string;
  readonly env: NodeJS.ProcessEnv;

  constructor() {
    this.root = realpathSync(mkdtempSync(join(tmpdir(), "cc-kit-e2e-")));
    this.project = join(this.root, "project");
    this.home = join(this.root, "home");
    this.tmp = join(this.root, "tmp");
    this.github = join(this.root, "github");
    for (const dir of [this.project, this.home, this.tmp, this.github]) {
      mkdirSync(dir, { recursive: true });
    }
    const gitconfig = join(this.root, "gitconfig");
    writeFileSync(gitconfig, "", "utf8");

    const env: NodeJS.ProcessEnv = {};
    for (const [key, value] of Object.entries(process.env)) {
      if (!key.startsWith("GIT_") && key !== "CLAUDE_CONFIG_DIR") {
        env[key] = value;
      }
    }
    Object.assign(env, {
      HOME: this.home,
      USERPROFILE: this.home,
      TMPDIR: this.tmp,
      TEMP: this.tmp,
      TMP: this.tmp,
      GIT_CONFIG_NOSYSTEM: "1",
      GIT_CONFIG_GLOBAL: gitconfig,
      GIT_TERMINAL_PROMPT: "0",
      GIT_CONFIG_COUNT: "2",
      GIT_CONFIG_KEY_0: `url.${pathToFileURL(this.github).href}/.insteadOf`,
      GIT_CONFIG_VALUE_0: "https://github.com/",
      GIT_CONFIG_KEY_1: "protocol.file.allow",
      GIT_CONFIG_VALUE_1: "always",
      NO_COLOR: "1",
    });
    this.env = env;
  }

  /** Run the built CLI. stdin is a pipe, so the CLI sees a non-interactive shell. */
  run(args: string[], options: { cwd?: string; cli?: string } = {}): RunResult {
    const result = spawnSync(process.execPath, [options.cli ?? CLI, ...args], {
      cwd: options.cwd ?? this.project,
      env: this.env,
      encoding: "utf8",
      input: "",
      timeout: 60_000,
    });
    if (result.error) {
      throw result.error;
    }
    return {
      status: result.status,
      stdout: result.stdout,
      stderr: result.stderr,
      output: `${result.stdout}${result.stderr}`,
    };
  }

  /** Like `run`, but returns while the CLI is still running. */
  runAsync(args: string[]): Promise<RunResult> {
    const { child, exited } = this.start(args);
    child.stdin.end();
    return exited;
  }

  /** Start the CLI and leave stdin open. With `terminal` it asks its questions there. */
  start(args: string[], { terminal = false } = {}): RunningCli {
    const preload = terminal ? ["--import", TERMINAL_PRELOAD] : [];
    const child = spawn(process.execPath, [...preload, CLI, ...args], { cwd: this.project, env: this.env });
    let stdout = "";
    let stderr = "";
    child.stdout.setEncoding("utf8").on("data", (chunk: string) => (stdout += chunk));
    child.stderr.setEncoding("utf8").on("data", (chunk: string) => (stderr += chunk));
    const exited = new Promise<RunResult>((resolve, reject) => {
      child.on("error", reject);
      child.on("close", (status) => resolve({ status, stdout, stderr, output: `${stdout}${stderr}` }));
    });
    const shows = async (text: string): Promise<void> => {
      while (!`${stdout}${stderr}`.includes(text)) {
        if (child.exitCode !== null || child.signalCode !== null) {
          throw new Error(`cc-kit ended without "${text}":\n${stdout}${stderr}`);
        }
        await delay(20);
      }
    };
    return { child, shows, exited };
  }

  git(args: string[], cwd: string): string {
    const result = spawnSync(
      "git",
      ["-c", "user.name=cc-kit-test", "-c", "user.email=test@example.invalid", "-c", "commit.gpgsign=false", ...args],
      { cwd, env: this.env, encoding: "utf8" },
    );
    if (result.status !== 0) {
      throw new Error(`git ${args.join(" ")} failed: ${result.stderr}`);
    }
    return result.stdout.trim();
  }

  /**
   * Create `github/<owner>/<repo>.git` as a git repository with `files` in its
   * first commit. Returns its directory; use `commit()` for later commits.
   */
  repo(slug: string, files: Record<string, string>): string {
    const dir = join(this.github, `${slug}.git`);
    mkdirSync(dir, { recursive: true });
    this.git(["init", "--quiet", "--initial-branch", "main"], dir);
    return this.commit(dir, files, "initial");
  }

  /** Write `files` into `repoDir` and commit them. Returns `repoDir`. */
  commit(repoDir: string, files: Record<string, string>, message = "update"): string {
    writeFiles(repoDir, files);
    this.git(["add", "--all"], repoDir);
    this.git(["commit", "--quiet", "--message", message], repoDir);
    return repoDir;
  }

  head(repoDir: string): string {
    return this.git(["rev-parse", "HEAD"], repoDir);
  }

  /** Leftover clone directories in this sandbox's TMPDIR. */
  leftoverClones(): string[] {
    return readdirSync(this.tmp).filter((name) => name.startsWith("cc-kit-clone-"));
  }

  path(...segments: string[]): string {
    return join(this.project, ...segments);
  }
}

export function writeFiles(root: string, files: Record<string, string>): void {
  for (const [relative, contents] of Object.entries(files)) {
    const target = join(root, relative);
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, contents, "utf8");
  }
}

export function skillMd(name: string | undefined, description: string | undefined, extra = "", body = ""): string {
  const lines = ["---"];
  if (name !== undefined) {
    lines.push(`name: ${name}`);
  }
  if (description !== undefined) {
    lines.push(`description: ${description}`);
  }
  if (extra) {
    lines.push(extra.trimEnd());
  }
  lines.push("---", "", body || `# ${name ?? "skill"}`, "");
  return lines.join("\n");
}
