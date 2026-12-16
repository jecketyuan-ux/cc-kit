import { createHash, randomUUID } from "node:crypto";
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
import { basename, dirname, join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { displayPath, ensureDir, errorCode, errorMessage, pathExists, removeDirectory } from "./fs.js";
import { isProcessAlive } from "./process.js";

/**
 * Name of the scratch directory kept next to `skills/` while installing. It
 * holds the lock and a folder per install, whose name says what it is:
 *
 * - `tx-…`: in progress, or interrupted. Its backups may be the only copies.
 * - `done-…`: every skill is in place; only waits to be deleted.
 * - `kept-…`: previous versions that recovery left for the user to look at.
 */
export const WORKSPACE_DIRNAME = ".cc-kit";
const LOCK_FILENAME = "lock";
const IGNORE_FILENAME = ".gitignore";
/**
 * For half-copied skills inside `skills/`. Claude Code loads skills from hidden
 * folders, but not from ones with two spaces in a row in their name.
 */
export const TEMPORARY_PREFIX = `${WORKSPACE_DIRNAME}  `;
/** For a lock from another computer, where there is no way to tell whether its owner still runs. */
const FOREIGN_LOCK_MS = 60 * 60 * 1000;
/** For a lock without an owner in it. Writing that takes no time, so its process died halfway. */
const INCOMPLETE_LOCK_MS = 10_000;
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
  /** Stops waiting and rejects. */
  signal?: AbortSignal;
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
  const lock = await acquireLock(workspace, lockPath, options);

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
    releaseWorkspace(workspace, lockPath, lock);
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
              move(record.item.dest, record.item.staged);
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
      // From here on the backups are no longer needed, also if this process is killed.
      const done = join(workspace, basename(txDir).replace(/^tx-/, "done-"));
      try {
        move(txDir, done);
        txDir = done;
      } catch {
        // Then a kill before `dispose` leaves a `tx-…` folder, and recovery keeps the backups.
      }
    },
    dispose() {
      if (disposed) {
        return;
      }
      disposed = true;
      if (!keepTxDir) {
        try {
          removeDirectory(txDir);
        } catch {
          // The next install removes it.
        }
      }
      releaseWorkspace(workspace, lockPath, lock);
    },
  };
}

/** Wait for the lock and take it. Returns what was written to the lock file. */
async function acquireLock(workspace: string, lockPath: string, options: BeginInstallOptions): Promise<string> {
  const timeoutMs = options.lockTimeoutMs ?? LOCK_WAIT_MS;
  const deadline = Date.now() + timeoutMs;
  const content = JSON.stringify({ pid: process.pid, host: hostname(), started: new Date().toISOString() });
  const pause = (ms: number): Promise<void> => delay(ms, undefined, { signal: options.signal });
  let waiting = false;
  let vanished = 0;
  for (;;) {
    try {
      ensureDir(workspace);
      const fd = openSync(lockPath, "wx");
      try {
        writeSync(fd, content);
      } catch (error) {
        closeSync(fd);
        removeDirectory(lockPath);
        throw error;
      }
      closeSync(fd);
      return content;
    } catch (error) {
      const code = errorCode(error);
      // A finishing install is just removing the lock and the empty workspace.
      if ((code === "ENOENT" || isFileInUse(error)) && ++vanished < 20) {
        await pause(code === "ENOENT" ? 0 : LOCK_POLL_MS);
        continue;
      }
      if (code !== "EEXIST") {
        throw error;
      }
    }
    const stale = readStaleLock(lockPath);
    if (stale !== undefined && removeStaleLock(lockPath, stale)) {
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
    await pause(LOCK_POLL_MS);
  }
}

/** The content of the lock file if its owner is gone, else undefined. */
function readStaleLock(lockPath: string): string | undefined {
  let content = "";
  let maxAge = FOREIGN_LOCK_MS;
  try {
    content = readFileSync(lockPath, "utf8");
    const info = JSON.parse(content) as { pid?: unknown; host?: unknown; started?: unknown };
    if (info.host === hostname() && typeof info.pid === "number") {
      // Process IDs repeat, above all in a restarted container: this process may have the one of the owner.
      const startedBeforeUs = Date.parse(String(info.started)) < Date.now() - process.uptime() * 1000;
      const isGone = info.pid === process.pid ? startedBeforeUs : !isProcessAlive(info.pid);
      return isGone ? content : undefined;
    }
  } catch (error) {
    if (error instanceof SyntaxError) {
      maxAge = INCOMPLETE_LOCK_MS;
    }
  }
  try {
    return Date.now() - statSync(lockPath).mtimeMs > maxAge ? content : undefined;
  } catch {
    return undefined; // Released in the meantime.
  }
}

/**
 * Remove a lock whose owner is gone, and return whether this call did it. When
 * several processes find the same stale lock, a slow one could delete the new
 * lock of a fast one. So whoever removes it first creates a claim file named
 * after the content of the stale lock, which only one process can do, and then
 * checks that this lock is still there.
 */
export function removeStaleLock(lockPath: string, content: string, onClaimed?: () => void): boolean {
  const claim = `${lockPath}-${createHash("sha256").update(content).digest("hex").slice(0, 16)}`;
  try {
    closeSync(openSync(claim, "wx"));
  } catch (error) {
    if (errorCode(error) === "EEXIST" || errorCode(error) === "ENOENT" || isFileInUse(error)) {
      return false; // Another process is at it, or has finished and cleaned up.
    }
    throw error;
  }
  try {
    onClaimed?.();
    if (readStaleLock(lockPath) !== content) {
      return false;
    }
    removeDirectory(lockPath);
    return true;
  } finally {
    removeDirectory(claim);
  }
}

/**
 * Release the lock. While still holding it, remove the workspace if nothing
 * else is in it; never touch the lock path again after releasing it, since
 * another install may own it by then.
 */
function releaseWorkspace(workspace: string, lockPath: string, lock: string): void {
  let onlyOurs = false;
  try {
    if (readFileSync(lockPath, "utf8") !== lock) {
      return; // Taken over, for example from another computer that shares this folder.
    }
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

/** Put right what an interrupted run left behind. Only call it while holding the lock. */
function recoverInterrupted(workspace: string, skillsDir: string): string[] {
  const notices: string[] = [];
  for (const name of readdirSync(workspace)) {
    if (name.startsWith("tx-")) {
      notices.push(...recoverTransaction(join(workspace, name), skillsDir));
    } else if (name.startsWith("done-") || name.startsWith(`${LOCK_FILENAME}-`)) {
      removeDirectory(join(workspace, name));
    }
  }
  for (const name of pathExists(skillsDir) ? readdirSync(skillsDir) : []) {
    if (name.startsWith(TEMPORARY_PREFIX)) {
      removeDirectory(join(skillsDir, name));
    }
  }
  return notices;
}

/**
 * A run that was killed while replacing skills leaves the previous versions in
 * `backup/`. Put back the ones whose place is empty. Where a skill is in place,
 * it may be the new version, or something the user has put there since: then
 * keep the previous version too, and say where it is.
 */
function recoverTransaction(txDir: string, skillsDir: string): string[] {
  const backupDir = join(txDir, "backup");
  const notices: string[] = [];
  const replaced: string[] = [];
  let failed = false;
  for (const name of pathExists(backupDir) ? readdirSync(backupDir) : []) {
    const dest = join(skillsDir, name);
    if (name.startsWith(TEMPORARY_PREFIX)) {
      removeDirectory(join(backupDir, name));
      continue;
    }
    if (pathExists(dest)) {
      replaced.push(name);
      continue;
    }
    try {
      ensureDir(skillsDir);
      moveSync(join(backupDir, name), dest);
      notices.push(`restored ${displayPath(dest)} from an interrupted install`);
    } catch (error) {
      failed = true;
      notices.push(`could not restore ${displayPath(dest)} from ${displayPath(join(backupDir, name))}: ${errorMessage(error)}`);
    }
  }
  if (failed) {
    return notices; // The next run tries again.
  }
  if (replaced.length === 0) {
    removeDirectory(txDir);
    return notices;
  }
  const kept = join(dirname(txDir), basename(txDir).replace(/^tx-/, "kept-"));
  moveSync(txDir, kept);
  notices.push(
    `an earlier install was interrupted while replacing ${replaced.join(", ")}. The previous version is kept in ${displayPath(join(kept, "backup"))}; delete that folder when you no longer need it.`,
  );
  return notices;
}

/**
 * Move a file or folder, also to another device, where it has to be copied.
 * Either way `to` appears in one step and `from` disappears in one step, so an
 * interruption never leaves half a skill in either place.
 */
export function moveSync(from: string, to: string, rename: typeof renameSync = renameSync): void {
  try {
    renameWithRetries(from, to, rename);
    return;
  } catch (error) {
    if (errorCode(error) !== "EXDEV") {
      throw error;
    }
  }
  const copy = temporarySibling(to);
  try {
    cpSync(from, copy, { recursive: true, verbatimSymlinks: true, errorOnExist: true, force: false });
    renameWithRetries(copy, to, rename);
  } catch (error) {
    removeDirectory(copy);
    throw error;
  }
  const remains = temporarySibling(from);
  renameWithRetries(from, remains, rename);
  try {
    removeDirectory(remains);
  } catch {
    // The next install removes it.
  }
}

function temporarySibling(path: string): string {
  return join(dirname(path), `${TEMPORARY_PREFIX}${randomUUID().slice(0, 8)}`);
}

/**
 * Windows reports a lack of permission for a file that is being deleted, or
 * that a virus scanner or an indexer has open. Both are over in a moment.
 */
function isFileInUse(error: unknown): boolean {
  return process.platform === "win32" && ["EPERM", "EBUSY", "EACCES"].includes(errorCode(error) ?? "");
}

function renameWithRetries(from: string, to: string, rename: typeof renameSync): void {
  for (let attempt = 0; ; attempt++) {
    try {
      rename(from, to);
      return;
    } catch (error) {
      const pause = WINDOWS_RETRY_DELAYS_MS[attempt];
      if (!isFileInUse(error) || pause === undefined) {
        throw error;
      }
      sleepSync(pause);
    }
  }
}

function sleepSync(ms: number): void {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}
