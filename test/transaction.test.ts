import { existsSync, mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, sep } from "node:path";
import { describe, expect, it } from "vitest";
import { beginInstall, type MoveFn, moveSync } from "../src/lib/transaction.js";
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
