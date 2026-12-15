import {
  closeSync,
  cpSync,
  mkdtempSync,
  openSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmdirSync,
  statSync,
  writeFileSync,
  writeSync,
} from "node:fs";
import { hostname } from "node:os";
import { dirname, join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { ensureDir, errorCode, errorMessage, pathExists, removeDirectory } from "./fs.js";

/** Name of the scratch directory kept next to `skills/` while installing. */
export const WORKSPACE_DIRNAME = ".cc-kit";
const LOCK_FILENAME = "lock";
const IGNORE_FILENAME = ".gitignore";
const STALE_LOCK_MS = 60 * 60 * 1000;
const LOCK_WAIT_MS = 15_000;
const LOCK_POLL_MS = 100;
const WINDOWS_RETRY_DELAYS_MS = [20, 50, 100, 200, 400, 800, 1600];

export interface PlannedInstall {
  name: string;
  /** Fully prepared copy inside the transaction's staging directory. */
  staged: string;
  /** Final location, e.g. `.claude/skills/<name>`. */
  dest: string;
}

export interface InstallTransaction {
  stagingDir: string;
  /** Messages about recovered leftovers from an interrupted earlier run. */
  notices: string[];
  /**
   * Move every staged skill into place. Existing skills are moved aside
   * first and restored if any step fails.
   */
  commit(items: PlannedInstall[], options: { force: boolean }): void;
  /** Delete staging and backups, release the lock. Always call in `finally`. */
  dispose(): void;
}

export type MoveFn = (from: string, to: string) => void;

export interface BeginInstallOptions {
  /** How long to wait for another install into the same directory. Default 15 s. */
  lockTimeoutMs?: number;
  /** Called once when the lock is busy and waiting starts. */
  onWait?: (lockPath: string) => void;
  /** Replaces the rename used to move skills into place (tests). */
  move?: MoveFn;
}

/**
 * Start an install into `skillsDir`. Staging and backups live in a sibling
 * `.cc-kit/` directory (ignored by git), so the final step is a rename on the
 * same filesystem. Installs into the same skills directory run one at a time;
 * a second one waits for the first to finish.
 */
export async function beginInstall(skillsDir: string, options: BeginInstallOptions = {}): Promise<InstallTransaction> {
  const move = options.move ?? moveSync;
  const workspace = join(dirname(skillsDir), WORKSPACE_DIRNAME);
  const lockPath = join(workspace, LOCK_FILENAME);
  await acquireLock(workspace, lockPath, options);

  let txDir: string;
  const notices: string[] = [];
  try {
    const ignoreFile = join(workspace, IGNORE_FILENAME);
    if (!pathExists(ignoreFile)) {
      writeFileSync(ignoreFile, "# Temporary files written by cc-kit while installing skills.\n*\n", "utf8");
    }
    notices.push(...recoverInterrupted(workspace, skillsDir));
    txDir = mkdtempSync(join(workspace, "tx-"));
    ensureDir(join(txDir, "staging"));
    ensureDir(join(txDir, "backup"));
  } catch (error) {
    releaseWorkspace(workspace, lockPath);
    throw error;
  }

  const backupDir = join(txDir, "backup");
  let keepTxDir = false;
  let disposed = false;

  return {
    stagingDir: join(txDir, "staging"),
    notices,
    commit(items, { force }) {
      const applied: { item: PlannedInstall; backup?: string; installed: boolean }[] = [];
      try {
        for (const item of items) {
          const record: { item: PlannedInstall; backup?: string; installed: boolean } = {
            item,
            installed: false,
          };
          applied.push(record);
          if (pathExists(item.dest)) {
            if (!force) {
              throw new Error(`Skill "${item.name}" already exists at ${item.dest}. Pass --force to replace it.`);
            }
            const backup = join(backupDir, item.name);
            move(item.dest, backup);
            record.backup = backup;
          }
          ensureDir(dirname(item.dest));
          move(item.staged, item.dest);
          record.installed = true;
        }
      } catch (error) {
        const failures: string[] = [];
        for (const record of applied.reverse()) {
          try {
            if (record.installed) {
              removeDirectory(record.item.dest);
            }
            if (record.backup) {
              move(record.backup, record.item.dest);
            }
          } catch (rollbackError) {
            failures.push(`  - ${record.item.name}: ${errorMessage(rollbackError)}`);
          }
        }
        if (failures.length > 0) {
          keepTxDir = true;
          throw new Error(
            `${errorMessage(error)}\nRollback was incomplete. Previous versions are kept in ${backupDir}:\n${failures.join("\n")}`,
          );
        }
        throw error;
      }
    },
    dispose() {
      if (disposed) {
        return;
      }
      disposed = true;
      try {
        if (!keepTxDir) {
          removeDirectory(txDir);
        }
      } finally {
        releaseWorkspace(workspace, lockPath);
      }
    },
  };
}

async function acquireLock(workspace: string, lockPath: string, options: BeginInstallOptions): Promise<void> {
  const timeoutMs = options.lockTimeoutMs ?? LOCK_WAIT_MS;
  const deadline = Date.now() + timeoutMs;
  let waiting = false;
  let vanished = 0;
  let staleRemoved = 0;
  for (;;) {
    try {
      ensureDir(workspace);
      const fd = openSync(lockPath, "wx");
      try {
        writeSync(fd, JSON.stringify({ pid: process.pid, host: hostname(), started: new Date().toISOString() }));
      } catch (error) {
        closeSync(fd);
        removeDirectory(lockPath);
        throw error;
      }
      closeSync(fd);
      return;
    } catch (error) {
      const code = errorCode(error);
      // A finishing install removed the empty workspace between mkdir and open.
      if (code === "ENOENT" && ++vanished < 20) {
        continue;
      }
      if (code !== "EEXIST") {
        throw error;
      }
    }
    if (staleRemoved < 3 && isStaleLock(lockPath)) {
      staleRemoved += 1;
      removeDirectory(lockPath);
      continue;
    }
    if (Date.now() >= deadline) {
      throw new Error(
        `Another cc-kit install into this directory is still running after ${(timeoutMs / 1000).toFixed(timeoutMs < 10_000 ? 1 : 0)} s (it may be waiting for confirmation). If no cc-kit process is running, delete ${lockPath} and retry.`,
      );
    }
    if (!waiting) {
      waiting = true;
      options.onWait?.(lockPath);
    }
    await delay(LOCK_POLL_MS);
  }
}

function isStaleLock(lockPath: string): boolean {
  try {
    const info = JSON.parse(readFileSync(lockPath, "utf8")) as { pid?: unknown; host?: unknown };
    if (info.host === hostname() && typeof info.pid === "number") {
      return !isProcessAlive(info.pid);
    }
  } catch {
    // Unreadable or half-written lock: fall through to the age check.
  }
  try {
    return Date.now() - statSync(lockPath).mtimeMs > STALE_LOCK_MS;
  } catch {
    return true;
  }
}

function isProcessAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return errorCode(error) === "EPERM";
  }
}

/**
 * Release the lock. While still holding it, remove the workspace if nothing
 * else is in it; never touch the lock path again after releasing it, since
 * another install may own it by then.
 */
function releaseWorkspace(workspace: string, lockPath: string): void {
  let onlyOurs = false;
  try {
    onlyOurs = readdirSync(workspace).every((name) => name === IGNORE_FILENAME || name === LOCK_FILENAME);
  } catch {
    // Unreadable: just release the lock.
  }
  if (onlyOurs) {
    try {
      removeDirectory(join(workspace, IGNORE_FILENAME));
    } catch {
      // Harmless; the next install rewrites it.
    }
  }
  try {
    removeDirectory(lockPath);
  } catch {
    // A leftover lock is detected as stale next time.
  }
  if (onlyOurs) {
    try {
      rmdirSync(workspace);
    } catch {
      // Another install created its lock in the meantime.
    }
  }
}

/**
 * A run that was killed between "move the old skill aside" and "move the new
 * one in" leaves the old skill in `tx-*\/backup/`. Put such skills back, then
 * delete the leftover transaction directories.
 */
function recoverInterrupted(workspace: string, skillsDir: string): string[] {
  const notices: string[] = [];
  for (const entry of readdirSync(workspace, { withFileTypes: true })) {
    if (!entry.isDirectory() || !entry.name.startsWith("tx-")) {
      continue;
    }
    const txDir = join(workspace, entry.name);
    const backupDir = join(txDir, "backup");
    let restoredAll = true;
    if (pathExists(backupDir)) {
      for (const name of readdirSync(backupDir)) {
        const dest = join(skillsDir, name);
        if (pathExists(dest)) {
          continue;
        }
        try {
          ensureDir(skillsDir);
          moveSync(join(backupDir, name), dest);
          notices.push(`restored ${dest} from an interrupted install`);
        } catch (error) {
          restoredAll = false;
          notices.push(`could not restore ${dest} from ${join(backupDir, name)}: ${errorMessage(error)}`);
        }
      }
    }
    if (restoredAll) {
      removeDirectory(txDir);
    }
  }
  return notices;
}

/**
 * Rename with the retries Windows needs when antivirus or indexers hold a
 * handle, and a copy fallback when `from` and `to` are on different devices.
 */
export function moveSync(from: string, to: string): void {
  for (let attempt = 0; ; attempt++) {
    try {
      renameSync(from, to);
      return;
    } catch (error) {
      const code = errorCode(error);
      if (code === "EXDEV") {
        try {
          cpSync(from, to, { recursive: true, verbatimSymlinks: true, errorOnExist: true, force: false });
        } catch (copyError) {
          removeDirectory(to);
          throw copyError;
        }
        removeDirectory(from);
        return;
      }
      const retryable = code === "EPERM" || code === "EBUSY" || code === "EACCES";
      const delay = WINDOWS_RETRY_DELAYS_MS[attempt];
      if (process.platform === "win32" && retryable && delay !== undefined) {
        sleepSync(delay);
        continue;
      }
      throw error;
    }
  }
}

function sleepSync(ms: number): void {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}
