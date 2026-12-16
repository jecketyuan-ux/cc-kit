import { spawnSync } from "node:child_process";
import { readdirSync, readFileSync } from "node:fs";
import { setTimeout as delay } from "node:timers/promises";
import { errorCode } from "./fs.js";

/** How long processes get to clean up after SIGTERM before they are killed. */
const KILL_GRACE_MS = 2_000;
const KILL_POLL_MS = 25;

export function isProcessAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return errorCode(error) === "EPERM";
  }
}

/**
 * Stop a child process and everything it started. Helpers such as
 * `git-remote-https` survive when only their parent is killed and keep the
 * connection open. A process group would be simpler, but ssh could then no
 * longer ask for a passphrase on the terminal.
 */
export async function stopProcessTree(root: number): Promise<void> {
  if (process.platform === "win32") {
    spawnSync("taskkill", ["/pid", String(root), "/t", "/f"], { stdio: "ignore", windowsHide: true });
    return;
  }
  const pids = processTree(root);
  signalAll(pids, "SIGTERM");
  for (let waited = 0; waited < KILL_GRACE_MS; waited += KILL_POLL_MS) {
    await delay(KILL_POLL_MS);
    if (!pids.some(isProcessAlive)) {
      return;
    }
  }
  signalAll(pids, "SIGKILL");
}

function signalAll(pids: number[], signal: NodeJS.Signals): void {
  for (const pid of pids) {
    try {
      process.kill(pid, signal);
    } catch {
      // Already gone.
    }
  }
}

function processTree(root: number): number[] {
  const parents = listParents();
  const tree = [root];
  for (const parent of tree) {
    for (const [pid, ppid] of parents) {
      if (ppid === parent) {
        tree.push(pid);
      }
    }
  }
  return tree;
}

/** PID → parent PID. Reads /proc on Linux because slim container images have no `ps`. */
function listParents(): Map<number, number> {
  const parents = new Map<number, number>();
  if (process.platform === "linux") {
    for (const entry of readdirSync("/proc").filter((name) => /^\d+$/.test(name))) {
      try {
        // "pid (name) state ppid …", where the name may contain spaces and parentheses.
        const stat = readFileSync(`/proc/${entry}/stat`, "utf8");
        parents.set(Number(entry), Number(stat.slice(stat.lastIndexOf(")") + 2).split(" ")[1]));
      } catch {
        // Ended in the meantime.
      }
    }
    return parents;
  }
  const { stdout } = spawnSync("ps", ["-A", "-o", "pid=", "-o", "ppid="], { encoding: "utf8" });
  for (const line of (stdout ?? "").split("\n")) {
    const [pid, ppid] = line.trim().split(/\s+/).map(Number);
    if (pid && ppid) {
      parents.set(pid, ppid);
    }
  }
  return parents;
}
