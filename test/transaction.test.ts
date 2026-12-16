import { spawnSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  renameSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { hostname, tmpdir } from "node:os";
import { basename, dirname, join, sep } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { isLoadableName, listProjectSkills } from "../src/lib/skills.js";
import { beginInstall, type MoveFn, moveSync, removeStaleLock } from "../src/lib/transaction.js";
import { writeFiles } from "./e2e/helpers.js";

function setup(): { claudeDir: string; skills: string } {
  const claudeDir = join(mkdtempSync(join(tmpdir(), "cc-kit-tx-")), ".claude");
  const skills = join(claudeDir, "skills");
  writeFiles(skills, { "alpha/SKILL.md": "old alpha" });
  return { claudeDir, skills };
}

function stage(stagingDir: string, skills: string) {
  writeFiles(stagingDir, { "alpha/SKILL.md": "new alpha", "beta/SKILL.md": "new beta" });
  return ["alpha", "beta"].map((name) => ({ name, staged: join(stagingDir, name), dest: join(skills, name) }));
}

describe("beginInstall", () => {
  it("replaces skills, then removes its workspace and lock", async () => {
    const { claudeDir, skills } = setup();
    const tx = await beginInstall(skills);
    try {
      tx.commit(stage(tx.stagingDir, skills), { force: true });
    } finally {
      tx.dispose();
    }
    expect(readFileSync(join(skills, "alpha/SKILL.md"), "utf8")).toBe("new alpha");
    expect(readFileSync(join(skills, "beta/SKILL.md"), "utf8")).toBe("new beta");
    expect(existsSync(join(claudeDir, ".cc-kit"))).toBe(false);
  });

  it("refuses to replace an existing skill without force", async () => {
    const { skills } = setup();
    const tx = await beginInstall(skills);
    try {
      expect(() => tx.commit(stage(tx.stagingDir, skills), { force: false })).toThrow(/already exists/);
    } finally {
      tx.dispose();
    }
    expect(readFileSync(join(skills, "alpha/SKILL.md"), "utf8")).toBe("old alpha");
    expect(existsSync(join(skills, "beta"))).toBe(false);
  });

  it("rolls every skill back when a later move fails", async () => {
    const { claudeDir, skills } = setup();
    const failing: MoveFn = (from, to) => {
      if (to === join(skills, "beta")) {
        throw new Error("disk full");
      }
      moveSync(from, to);
    };
    const tx = await beginInstall(skills, { move: failing });
    try {
      expect(() => tx.commit(stage(tx.stagingDir, skills), { force: true })).toThrow("disk full");
    } finally {
      tx.dispose();
    }
    expect(readFileSync(join(skills, "alpha/SKILL.md"), "utf8")).toBe("old alpha");
    expect(existsSync(join(skills, "beta"))).toBe(false);
    expect(existsSync(join(claudeDir, ".cc-kit"))).toBe(false);
  });

  it("keeps backups and says where when the rollback itself fails", async () => {
    const { claudeDir, skills } = setup();
    const failing: MoveFn = (from, to) => {
      if (to === join(skills, "beta")) {
        throw new Error("disk full");
      }
      if (from.includes(`${sep}backup${sep}`)) {
        throw new Error("file is locked");
      }
      moveSync(from, to);
    };
    const tx = await beginInstall(skills, { move: failing });
    try {
      expect(() => tx.commit(stage(tx.stagingDir, skills), { force: true })).toThrow(/Rollback was incomplete/);
    } finally {
      tx.dispose();
    }
    const workspace = join(claudeDir, ".cc-kit");
    expect(existsSync(workspace)).toBe(true);

    // The next install puts the stranded skill back.
    const next = await beginInstall(skills);
    next.dispose();
    expect(next.notices.join("\n")).toMatch(/restored .*alpha/);
    expect(readFileSync(join(skills, "alpha/SKILL.md"), "utf8")).toBe("old alpha");
    expect(existsSync(workspace)).toBe(false);
  });

  it("does not undo a finished install because its cleanup fails", async () => {
    const { claudeDir, skills } = setup();
    const tx = await beginInstall(skills, {
      move: (from, to) => {
        if (basename(to).startsWith("done-")) {
          throw new Error("a virus scanner has a file open");
        }
        moveSync(from, to);
      },
    });
    try {
      tx.commit(stage(tx.stagingDir, skills), { force: true });
    } finally {
      tx.dispose();
    }
    expect(readFileSync(join(skills, "alpha/SKILL.md"), "utf8")).toBe("new alpha");
    expect(readFileSync(join(skills, "beta/SKILL.md"), "utf8")).toBe("new beta");
    expect(existsSync(join(claudeDir, ".cc-kit"))).toBe(false);
  });

  it("makes a second install wait for the first, then proceed", async () => {
    const { claudeDir, skills } = setup();
    const first = await beginInstall(skills);
    let waited = 0;
    const second = beginInstall(skills, { onWait: () => (waited += 1) });
    await new Promise((resolve) => setTimeout(resolve, 300));
    first.dispose();
    (await second).dispose();
    expect(waited).toBe(1);
    expect(existsSync(join(claudeDir, ".cc-kit"))).toBe(false);
  });

  it("gives up after the lock timeout with a clear message", async () => {
    const { skills } = setup();
    const first = await beginInstall(skills);
    try {
      await expect(beginInstall(skills, { lockTimeoutMs: 200 })).rejects.toThrow(/still running after 0\.2 s/);
    } finally {
      first.dispose();
    }
  });

  it("stops waiting as soon as it is aborted", async () => {
    const { claudeDir, skills } = setup();
    const first = await beginInstall(skills);
    const controller = new AbortController();
    const second = beginInstall(skills, { signal: controller.signal, onWait: () => controller.abort() });
    await expect(second).rejects.toMatchObject({ name: "AbortError" });
    first.dispose();
    expect(existsSync(join(claudeDir, ".cc-kit"))).toBe(false);
  });

  it("serializes many concurrent installs without errors", async () => {
    const { claudeDir, skills } = setup();
    const order: number[] = [];
    await Promise.all(
      [1, 2, 3, 4, 5].map(async (n) => {
        const tx = await beginInstall(skills);
        order.push(n);
        await new Promise((resolve) => setTimeout(resolve, 20));
        tx.dispose();
      }),
    );
    expect(order.sort()).toEqual([1, 2, 3, 4, 5]);
    expect(existsSync(join(claudeDir, ".cc-kit"))).toBe(false);
  });
});

describe("a lock left behind by a process that is gone (F31)", () => {
  function staleLock(): { lock: string; content: string } {
    const workspace = join(mkdtempSync(join(tmpdir(), "cc-kit-lock-")), ".cc-kit");
    const lock = join(workspace, "lock");
    const content = JSON.stringify({ pid: spawnSync(process.execPath, ["-e", ""]).pid, host: hostname() });
    mkdirSync(workspace);
    writeFileSync(lock, content);
    return { lock, content };
  }

  it("is removed", () => {
    const { lock, content } = staleLock();
    expect(removeStaleLock(lock, content)).toBe(true);
    expect(readdirSync(dirname(lock))).toEqual([]);
  });

  it("is not removed twice: the second process to notice it leaves the new lock alone", () => {
    const { lock, content } = staleLock();
    // Two processes have read `content`. The first one removes the lock and takes it.
    expect(removeStaleLock(lock, content)).toBe(true);
    const taken = JSON.stringify({ pid: process.pid, host: hostname() });
    writeFileSync(lock, taken);
    // The second one acts on what it read before.
    expect(removeStaleLock(lock, content)).toBe(false);
    expect(readFileSync(lock, "utf8")).toBe(taken);
    expect(readdirSync(dirname(lock))).toEqual(["lock"]);
  });

  it("is not removed while the new owner has created the lock but not yet written to it", () => {
    const { lock } = staleLock();
    writeFileSync(lock, "");
    expect(removeStaleLock(lock, "")).toBe(false);
    expect(existsSync(lock)).toBe(true);
  });

  it("is removed after a few seconds when its process died before writing to it", () => {
    const { lock } = staleLock();
    writeFileSync(lock, "");
    const before = new Date(Date.now() - 11_000);
    utimesSync(lock, before, before);
    expect(removeStaleLock(lock, "")).toBe(true);
  });

  it("is left to the process that is already removing it", () => {
    const { lock, content } = staleLock();
    let inner: boolean | undefined;
    const outer = removeStaleLock(lock, content, () => {
      inner = removeStaleLock(lock, content);
    });
    expect([outer, inner]).toEqual([true, false]);
    expect(existsSync(lock)).toBe(false);
  });

  it("is recognized although this process has the same ID, as in a restarted container", async () => {
    const { claudeDir, skills } = setup();
    const lock = { pid: process.pid, host: hostname(), started: new Date(Date.now() - 86_400_000).toISOString() };
    writeFiles(claudeDir, { ".cc-kit/lock": JSON.stringify(lock) });
    (await beginInstall(skills, { lockTimeoutMs: 300 })).dispose();
    expect(existsSync(join(claudeDir, ".cc-kit"))).toBe(false);
  });

  it("does not let go of a lock that someone else has taken over", async () => {
    const { claudeDir, skills } = setup();
    const lock = join(claudeDir, ".cc-kit", "lock");
    const tx = await beginInstall(skills);
    // Another computer sharing this folder took it for stale after an hour.
    writeFileSync(lock, "taken over");
    tx.dispose();
    expect(readFileSync(lock, "utf8")).toBe("taken over");
    expect(existsSync(join(claudeDir, ".cc-kit", ".gitignore"))).toBe(true);
  });
});

describe.skipIf(process.platform === "win32" || process.getuid?.() === 0)("on Windows (simulated)", () => {
  const platform = Object.getOwnPropertyDescriptor(process, "platform") ?? {};
  afterEach(() => {
    Object.defineProperty(process, "platform", platform);
  });

  it("waits when a file is being deleted, which Windows reports as a lack of permission", async () => {
    const { claudeDir, skills } = setup();
    const workspace = join(claudeDir, ".cc-kit");
    mkdirSync(workspace);
    chmodSync(workspace, 0o500);
    await expect(beginInstall(skills)).rejects.toMatchObject({ code: "EACCES" });

    Object.defineProperty(process, "platform", { ...platform, value: "win32" });
    setTimeout(() => chmodSync(workspace, 0o700), 250);
    (await beginInstall(skills)).dispose();
    expect(existsSync(workspace)).toBe(false);
  });
});

describe("recovery after an interrupted install (F32)", () => {
  async function recover(skills: string): Promise<string[]> {
    const tx = await beginInstall(skills);
    tx.dispose();
    return tx.notices;
  }

  it("keeps the previous version when it cannot tell whether the new one is complete", async () => {
    const { claudeDir, skills } = setup();
    writeFiles(claudeDir, {
      ".cc-kit/tx-abc/backup/alpha/SKILL.md": "previous",
      ".cc-kit/tx-abc/backup/gone/SKILL.md": "only copy",
      ".cc-kit/tx-abc/backup/.cc-kit  0a1b2c3d/SKILL.md": "half of a copy",
    });
    const notices = await recover(skills);
    expect(readFileSync(join(skills, "alpha/SKILL.md"), "utf8")).toBe("old alpha");
    expect(readFileSync(join(skills, "gone/SKILL.md"), "utf8")).toBe("only copy");
    const kept = join(claudeDir, ".cc-kit/kept-abc/backup");
    expect(readFileSync(join(kept, "alpha/SKILL.md"), "utf8")).toBe("previous");
    expect(readdirSync(kept)).toEqual(["alpha"]);
    expect(notices).toEqual([
      expect.stringMatching(/^restored .*gone from an interrupted install$/),
      expect.stringMatching(
        /^an earlier install was interrupted while replacing alpha\. The previous version is kept in .*kept-abc.*backup; delete/,
      ),
    ]);
    expect(await recover(skills)).toEqual([]);
    expect(readdirSync(join(claudeDir, ".cc-kit")).sort()).toEqual([".gitignore", "kept-abc"]);
  });

  it("silently deletes what a finished install left", async () => {
    const { claudeDir, skills } = setup();
    writeFiles(claudeDir, {
      ".cc-kit/done-abc/backup/alpha/SKILL.md": "previous",
      ".cc-kit/tx-def/staging/beta/SKILL.md": "never installed",
      ".cc-kit/lock-0123456789abcdef": "",
    });
    expect(await recover(skills)).toEqual([]);
    expect(existsSync(join(claudeDir, ".cc-kit"))).toBe(false);
    expect(readdirSync(skills)).toEqual(["alpha"]);
  });

  it("marks its folder as finished as soon as every skill is in place", async () => {
    const { claudeDir, skills } = setup();
    const tx = await beginInstall(skills);
    const folders = () => readdirSync(join(claudeDir, ".cc-kit")).filter((name) => /^[a-z]+-/.test(name));
    expect(folders()).toEqual([expect.stringMatching(/^tx-/)]);
    tx.commit(stage(tx.stagingDir, skills), { force: true });
    expect(folders()).toEqual([expect.stringMatching(/^done-/)]);
    tx.dispose();
    expect(existsSync(join(claudeDir, ".cc-kit"))).toBe(false);
  });
});

describe("moveSync between two devices (F32)", () => {
  /** Siblings share a device, nothing else does. */
  function crossDevice(log: string[], failAt?: number): typeof renameSync {
    return (from, to) => {
      if (dirname(String(from)) !== dirname(String(to))) {
        throw Object.assign(new Error("EXDEV"), { code: "EXDEV" });
      }
      log.push(`${existsSync(String(to)) ? "replaces" : "creates"} ${String(to)}`);
      if (log.length === failAt) {
        throw Object.assign(new Error("ENOSPC"), { code: "ENOSPC" });
      }
      renameSync(from, to);
    };
  }

  function setupMove() {
    const root = mkdtempSync(join(tmpdir(), "cc-kit-move-"));
    writeFiles(root, { "a/x/SKILL.md": "text", "a/x/docs/more.md": "more" });
    mkdirSync(join(root, "b"));
    return { root, from: join(root, "a/x"), to: join(root, "b/x") };
  }

  it("makes the target appear and the source disappear in one step each", () => {
    const { root, from, to } = setupMove();
    const log: string[] = [];
    moveSync(from, to, crossDevice(log));
    expect(log).toEqual([`creates ${to}`, expect.stringContaining(`creates ${join(root, "a", ".cc-kit ")}`)]);
    expect(readFileSync(join(to, "docs/more.md"), "utf8")).toBe("more");
    expect(readdirSync(join(root, "a"))).toEqual([]);
    expect(readdirSync(join(root, "b"))).toEqual(["x"]);
  });

  it("leaves the source alone and nothing behind when it fails", () => {
    const { root, from, to } = setupMove();
    expect(() => moveSync(from, to, crossDevice([], 1))).toThrow("ENOSPC");
    expect(readFileSync(join(from, "docs/more.md"), "utf8")).toBe("more");
    expect(readdirSync(join(root, "b"))).toEqual([]);
  });

  it("uses names that Claude Code does not load, and removes leftovers on the next run", async () => {
    const { root, from, to } = setupMove();
    const log: string[] = [];
    moveSync(from, to, crossDevice(log));
    const name = log[1]?.slice(`creates ${join(root, "a")}${sep}`.length) ?? "";
    expect(isLoadableName(name)).toBe(false);

    const { claudeDir, skills } = setup();
    writeFiles(skills, { [`${name}/SKILL.md`]: "half" });
    expect(listProjectSkills(dirname(claudeDir)).map((skill) => skill.name)).toEqual(["alpha"]);
    (await beginInstall(skills)).dispose();
    expect(readdirSync(skills)).toEqual(["alpha"]);
  });
});
