import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { hostname } from "node:os";
import { dirname, join } from "node:path";
import { describe, expect, it } from "vitest";
import { isWindows, Sandbox, skillMd, writeFiles } from "./helpers.js";

describe("skill add: where sources come from (F1, F14)", () => {
  it("installs ./path and dir/subdir from disk instead of treating them as GitHub", () => {
    const sb = new Sandbox();
    writeFiles(sb.project, {
      "my-skill/SKILL.md": skillMd("my-skill", "local skill"),
      "tools/x/SKILL.md": skillMd("x", "nested local skill"),
    });

    const dotted = sb.run(["skill", "add", "./my-skill"]);
    expect(dotted.status, dotted.output).toBe(0);
    const nested = sb.run(["skill", "add", "tools/x"]);
    expect(nested.status, nested.output).toBe(0);

    expect(existsSync(sb.path(".claude/skills/my-skill/SKILL.md"))).toBe(true);
    expect(existsSync(sb.path(".claude/skills/x/SKILL.md"))).toBe(true);
    expect(dotted.output + nested.output).not.toMatch(/github|git clone/i);
  });

  it("accepts a path to a SKILL.md file and installs its directory", () => {
    const sb = new Sandbox();
    writeFiles(sb.project, {
      "foo/SKILL.md": skillMd("foo", "pointed at the file"),
      "bar/SKILL.md": skillMd("bar", "short relative form"),
    });
    const dotted = sb.run(["skill", "add", "./foo/SKILL.md"]);
    expect(dotted.status, dotted.output).toBe(0);
    // "bar/SKILL.md" also looks like owner/repo; the existing file wins.
    const bare = sb.run(["skill", "add", "bar/SKILL.md"]);
    expect(bare.status, bare.output).toBe(0);
    expect(readdirSync(sb.path(".claude/skills")).sort()).toEqual(["bar", "foo"]);
  });

  it("explains how to name a branch with a slash when a GitHub tree URL fails", () => {
    const sb = new Sandbox();
    const repo = sb.repo("acme/branches", { "skills/a/SKILL.md": skillMd("a", "on main") });
    sb.git(["checkout", "--quiet", "-b", "feature/x"], repo);
    sb.commit(repo, { "skills/a/NOTE.md": "feature\n" });

    const url = sb.run(["skill", "add", "https://github.com/acme/branches/tree/feature/x/skills/a", "--yes"]);
    expect(url.status).toBe(1);
    expect(url.stderr).toContain("use owner/repo#<ref>:<path> instead");
    expect(url.stderr).not.toContain("Cloning into");

    const fragment = sb.run(["skill", "add", "acme/branches#feature/x:skills/a", "--yes"]);
    expect(fragment.status, fragment.output).toBe(0);
    expect(existsSync(sb.path(".claude/skills/a/NOTE.md"))).toBe(true);
  });

  it("reports a missing ./path without falling back to git", () => {
    const sb = new Sandbox();
    const result = sb.run(["skill", "add", "./missing-skill"]);
    expect(result.status).toBe(1);
    expect(result.stderr).toMatch(/Local path "\.\/missing-skill" does not exist/);
    expect(result.output).not.toMatch(/git clone/i);
  });

  it("installs one skill from a GitHub /tree/<ref>/<path> URL", () => {
    const sb = new Sandbox();
    sb.repo("acme/skills", {
      "skills/alpha/SKILL.md": skillMd("alpha", "first"),
      "skills/beta/SKILL.md": skillMd("beta", "second"),
    });
    const result = sb.run(["skill", "add", "https://github.com/acme/skills/tree/main/skills/alpha", "--yes"]);
    expect(result.status, result.output).toBe(0);
    expect(readdirSync(sb.path(".claude/skills"))).toEqual(["alpha"]);
  });

  it("pins a full or abbreviated commit SHA", () => {
    const sb = new Sandbox();
    const repo = sb.repo("acme/pinned", { "SKILL.md": skillMd("pinned", "pinned skill", "", "version one") });
    const first = sb.head(repo);
    sb.commit(repo, { "SKILL.md": skillMd("pinned", "pinned skill", "", "version two") });

    const full = sb.run(["skill", "add", `acme/pinned#${first}:`, "--yes"]);
    expect(full.status, full.output).toBe(0);
    expect(readFileSync(sb.path(".claude/skills/pinned/SKILL.md"), "utf8")).toContain("version one");
    expect(full.stdout).toContain(`commit ${first.slice(0, 12)}`);

    const short = sb.run(["skill", "add", `github:acme/pinned#${first.slice(0, 10)}:`, "--name", "pinned-short", "--yes"]);
    expect(short.status, short.output).toBe(0);
    expect(readFileSync(sb.path(".claude/skills/pinned-short/SKILL.md"), "utf8")).toContain("version one");

    const latest = sb.run(["skill", "add", "acme/pinned", "--name", "pinned-latest", "--yes"]);
    expect(latest.status, latest.output).toBe(0);
    expect(readFileSync(sb.path(".claude/skills/pinned-latest/SKILL.md"), "utf8")).toContain("version two");
  });

  it("fails clearly for a commit that does not exist", () => {
    const sb = new Sandbox();
    sb.repo("acme/pinned", { "SKILL.md": skillMd("pinned", "pinned skill") });
    const result = sb.run(["skill", "add", `acme/pinned#${"0".repeat(40)}:`, "--yes"]);
    expect(result.status).toBe(1);
    expect(result.stderr).toMatch(/Commit 0{40} was not found/);
    expect(sb.leftoverClones()).toEqual([]);
  });
});

describe("skill add: names (F4, F8)", () => {
  it("names a skill at the repository root after its frontmatter, not the temporary checkout", () => {
    const sb = new Sandbox();
    sb.repo("acme/root-skill", { "SKILL.md": skillMd("tidy-commits", "skill at the repo root") });
    const result = sb.run(["skill", "add", "acme/root-skill", "--yes"]);
    expect(result.status, result.output).toBe(0);
    expect(readdirSync(sb.path(".claude/skills"))).toEqual(["tidy-commits"]);
  });

  it("installs under --name and rewrites the installed frontmatter so doctor passes", () => {
    const sb = new Sandbox();
    writeFiles(sb.project, { "vendor/pr-helper/SKILL.md": skillMd("pr-helper", "helper", "license: MIT") });

    const result = sb.run(["skill", "add", "./vendor/pr-helper", "--name", "review-helper"]);
    expect(result.status, result.output).toBe(0);

    const installed = readFileSync(sb.path(".claude/skills/review-helper/SKILL.md"), "utf8");
    expect(installed).toMatch(/^name: review-helper$/m);
    expect(installed).toMatch(/^license: MIT$/m);
    expect(readFileSync(sb.path("vendor/pr-helper/SKILL.md"), "utf8")).toMatch(/^name: pr-helper$/m);
    const doctor = sb.run(["doctor", "--no-packs"]);
    expect(doctor.status, doctor.output).toBe(0);
  });

});

describe("skill add: what stops an install and what does not (F7, F27)", () => {
  it("installs a skill that breaks a rule of the spec, and says which", () => {
    const sb = new Sandbox();
    writeFiles(sb.project, { "downloads/helper-main/SKILL.md": skillMd("helper", "downloaded zip") });
    const result = sb.run(["skill", "add", "./downloads/helper-main"]);
    expect(result.status, result.output).toBe(0);
    expect(result.stdout).toContain(
      "! helper-main: `name` (helper) must match the parent directory name (helper-main). Claude Code loads the skill anyway.",
    );
    expect(existsSync(sb.path(".claude/skills/helper-main/SKILL.md"))).toBe(true);
  });

  it("only counts the deviations of a repository, and leaves the list to doctor", () => {
    const sb = new Sandbox();
    sb.repo("acme/mixed", {
      "skills/fine/SKILL.md": skillMd("fine", "valid"),
      "skills/long/SKILL.md": skillMd("long", "x".repeat(1068)),
      "skills/none/SKILL.md": "# No frontmatter at all\n",
      "skills/odd/SKILL.md": skillMd("odd-name", "name does not match"),
    });
    const result = sb.run(["skill", "add", "acme/mixed", "--yes"]);
    expect(result.status, result.output).toBe(0);
    expect(result.stdout).toContain(
      "! 3 of 4 skills break a rule of the Agent Skills spec. Claude Code loads them anyway; cc-kit doctor lists the details.",
    );
    expect(readdirSync(sb.path(".claude/skills")).sort()).toEqual(["fine", "long", "none", "odd"]);

    const doctor = sb.run(["doctor", "--no-packs"]);
    expect(doctor.status, doctor.output).toBe(0);
    expect(doctor.stdout).toContain("`description` must be at most 1024 characters (got 1068)");
  });

  it("skips a skill that Claude Code would not load, installs the others, and says how to get it", () => {
    const sb = new Sandbox();
    sb.repo("acme/multi", {
      "skills/alpha/SKILL.md": skillMd("alpha", "fine"),
      "skills/synced/SKILL.md": skillMd("synced", "in a folder that Claude Code passes over"),
    });
    const result = sb.run(["skill", "add", "acme/multi", "--yes"]);
    expect(result.status, result.output).toBe(0);
    expect(result.stderr).toContain("  Not installed (1):");
    expect(result.stdout).toContain(
      "• skipped synced (skills/synced): Claude Code does not load a skill from a folder with this name.",
    );
    expect(readdirSync(sb.path(".claude/skills"))).toEqual(["alpha"]);

    const [, command = ""] = /cc-kit (skill add \S+ --name) <name>/.exec(result.stdout) ?? [];
    expect(command).toBe("skill add acme/multi#skills/synced --name");
    const renamed = sb.run([...command.split(" "), "multi-sync", "--yes"]);
    expect(renamed.status, renamed.output).toBe(0);
    expect(readFileSync(sb.path(".claude/skills/multi-sync/SKILL.md"), "utf8")).toMatch(/^name: multi-sync$/m);
  });

  it("fails when not one skill can be installed", () => {
    const sb = new Sandbox();
    writeFiles(sb.project, {
      "a/synced/SKILL.md": skillMd("synced", "x"),
      "b/anthropic-skills/SKILL.md": skillMd("anthropic-skills", "x"),
      "b/synced/SKILL.md": skillMd("synced", "x"),
    });
    const one = sb.run(["skill", "add", "./a"]);
    expect(one.status).toBe(1);
    expect(one.stderr).toContain('cc-kit: Cannot install "synced" from "./a": Claude Code does not load');

    const all = sb.run(["skill", "add", "./b"]);
    expect(all.status).toBe(1);
    expect(all.stderr).toContain('cc-kit: None of the 2 skills in "./b" can be installed:\n  anthropic-skills: Claude');
    expect(existsSync(sb.path(".claude/skills"))).toBe(false);
    expect(existsSync(sb.path(".claude/.cc-kit"))).toBe(false);
  });
});

describe("skill add: conflicts and cleanup (F2, F6, F17)", () => {
  // Creating symlinks on Windows needs Developer Mode or admin rights.
  it.skipIf(isWindows)("keeps the installed skill when its --force replacement cannot be installed", () => {
    const sb = new Sandbox();
    writeFiles(sb.project, {
      "good/foo/SKILL.md": skillMd("foo", "the good one"),
      "bad/foo/SKILL.md": skillMd("foo", "the bad one"),
      "bad/bar/SKILL.md": skillMd("bar", "beside it"),
      "outside.txt": "not part of the skill\n",
    });
    symlinkSync(sb.path("outside.txt"), sb.path("bad/foo/notes.txt"));
    expect(sb.run(["skill", "add", "./good/foo"]).status).toBe(0);

    const alone = sb.run(["skill", "add", "./bad/foo", "--force"]);
    expect(alone.status).toBe(1);
    expect(alone.stderr).toContain("points outside the skill directory");
    const both = sb.run(["skill", "add", "./bad", "--force"]);
    expect(both.status, both.output).toBe(0);
    expect(both.stdout).toContain("• skipped foo: Symlink");
    expect(readdirSync(sb.path(".claude/skills")).sort()).toEqual(["bar", "foo"]);
    expect(readFileSync(sb.path(".claude/skills/foo/SKILL.md"), "utf8")).toContain("the good one");
    expect(existsSync(sb.path(".claude/.cc-kit"))).toBe(false);
  });

  it("reports every name conflict at once", () => {
    const sb = new Sandbox();
    writeFiles(sb.project, { "pair/a/SKILL.md": skillMd("a", "a"), "pair/b/SKILL.md": skillMd("b", "b") });
    expect(sb.run(["skill", "add", "./pair"]).status).toBe(0);
    const again = sb.run(["skill", "add", "./pair"]);
    expect(again.status).toBe(1);
    expect(again.stderr).toContain(
      `2 of these skills already exist in ${join(".claude", "skills")}: a, b. Pass --force to replace them.`,
    );
  });

  it("removes the temporary clone after success and after every kind of failure", () => {
    const sb = new Sandbox();
    sb.repo("acme/one", { "SKILL.md": skillMd("one", "fine") });
    sb.repo("acme/synced", { "skills/synced/SKILL.md": skillMd("synced", "cannot be loaded under this name") });

    expect(sb.run(["skill", "add", "acme/one", "--yes"]).status).toBe(0);
    expect(sb.run(["skill", "add", "acme/one#no/such/path", "--yes"]).status).toBe(1);
    expect(sb.run(["skill", "add", "acme/synced", "--yes"]).status).toBe(1);
    expect(sb.run(["skill", "add", "acme/does-not-exist", "--yes"]).status).toBe(1);
    expect(sb.run(["skill", "add", "acme/one", "--name", "one-again"]).status).toBe(1);
    expect(sb.run(["skill", "add", "acme/one", "--yes"]).status).toBe(1);

    expect(sb.leftoverClones()).toEqual([]);
    expect(existsSync(sb.path(".claude/.cc-kit"))).toBe(false);
  });
});

describe("skill add: review and confirmation (F5)", () => {
  const hookedSkill = skillMd(
    "hooked",
    "has hooks",
    [
      "allowed-tools: Bash(git push:*) Read",
      "hooks:",
      "  PreToolUse:",
      "    - matcher: Bash",
      "      hooks:",
      "        - type: command",
      "          command: ./scripts/guard.sh",
    ].join("\n"),
  );

  it("refuses a git install in a non-interactive shell and prints the review and the fix", () => {
    const sb = new Sandbox();
    sb.repo("acme/hooked", { "SKILL.md": hookedSkill, "scripts/guard.sh": "#!/bin/sh\nexit 0\n" });

    const refused = sb.run(["skill", "add", "acme/hooked"]);
    expect(refused.status).toBe(1);
    expect(refused.stderr).toContain("scripts/guard.sh");
    expect(refused.stderr).toContain("Bash(git push:*)");
    expect(refused.stderr).toContain("PreToolUse [Bash]: command ./scripts/guard.sh");
    expect(refused.stderr).toContain("cc-kit skill add acme/hooked --yes");
    expect(existsSync(sb.path(".claude/skills/hooked"))).toBe(false);

    const accepted = sb.run(["skill", "add", "acme/hooked", "--yes"]);
    expect(accepted.status, accepted.output).toBe(0);
    expect(accepted.stderr).toContain("scripts/guard.sh");
    expect(existsSync(sb.path(".claude/skills/hooked/scripts/guard.sh"))).toBe(true);
  });

  it("asks before installing a local skill with scripts, but not a plain one", () => {
    const sb = new Sandbox();
    writeFiles(sb.project, {
      "plain/SKILL.md": skillMd("plain", "no code"),
      "runner/SKILL.md": skillMd("runner", "ships code"),
      "runner/tool.py": "print('hi')\n",
    });
    const plain = sb.run(["skill", "add", "./plain"]);
    expect(plain.status, plain.output).toBe(0);
    expect(plain.stderr).toBe("");

    const refused = sb.run(["skill", "add", "./runner"]);
    expect(refused.status).toBe(1);
    expect(refused.stderr).toContain("tool.py");
    expect(sb.run(["skill", "add", "./runner", "-y"]).status).toBe(0);
  });

  it("installs when the answer is yes, and only then", async () => {
    const sb = new Sandbox();
    writeFiles(sb.project, { "s/SKILL.md": skillMd("s", "ships code"), "s/run.sh": "#!/bin/sh\n" });
    for (const answer of ["\n", "n\n", "yep\n", ""]) {
      const { child, shows, exited } = sb.start(["skill", "add", "./s"], { terminal: true });
      await shows("Install this skill? [y/N] ");
      child.stdin.end(answer);
      const declined = await exited;
      expect(declined.status, declined.output).toBe(1);
      expect(declined.stderr).toContain("Cancelled; nothing was installed.");
    }
    expect(existsSync(sb.path(".claude/skills"))).toBe(false);

    const { child, shows, exited } = sb.start(["skill", "add", "./s"], { terminal: true });
    await shows("[y/N] ");
    child.stdin.write("Yes\n"); // Left open, as a terminal is.
    const accepted = await exited;
    expect(accepted.status, accepted.output).toBe(0);
    expect(readdirSync(sb.path(".claude/skills/s")).sort()).toEqual(["SKILL.md", "run.sh"]);
  });

  it("installs bundled starter pack skills without a prompt", () => {
    const sb = new Sandbox();
    const result = sb.run(["skill", "add", "pr-review"]);
    expect(result.status, result.output).toBe(0);
    expect(result.stderr).toBe("");
  });
});

describe("skill add: concurrency and recovery", () => {
  it("waits for another install that holds the lock, and takes over a stale lock", async () => {
    const sb = new Sandbox();
    writeFiles(sb.project, { "s/SKILL.md": skillMd("s", "skill"), "t/SKILL.md": skillMd("t", "skill") });
    const lock = sb.path(".claude/.cc-kit/lock");
    mkdirSync(dirname(lock), { recursive: true });

    writeFileSync(lock, JSON.stringify({ pid: process.pid, host: hostname() }));
    const pending = sb.runAsync(["skill", "add", "./s"]);
    await new Promise((resolve) => setTimeout(resolve, 800));
    rmSync(lock);
    const waited = await pending;
    expect(waited.status, waited.output).toBe(0);
    expect(waited.stderr).toContain("Waiting for another cc-kit install");

    const exited = spawnSync(process.execPath, ["-e", ""]).pid;
    mkdirSync(dirname(lock), { recursive: true });
    writeFileSync(lock, JSON.stringify({ pid: exited, host: hostname() }));
    const stale = sb.run(["skill", "add", "./t"]);
    expect(stale.status, stale.output).toBe(0);
    expect(stale.stderr).toBe("");
    expect(existsSync(dirname(lock))).toBe(false);
  });

  it("runs parallel installs into one project one after another, also past a stale lock (F31)", async () => {
    const sb = new Sandbox();
    const names = ["p1", "p2", "p3", "p4", "p5", "p6"];
    writeFiles(sb.project, Object.fromEntries(names.map((name) => [`${name}/SKILL.md`, skillMd(name, "parallel")])));
    const exited = spawnSync(process.execPath, ["-e", ""]).pid;
    writeFiles(sb.project, { ".claude/.cc-kit/lock": JSON.stringify({ pid: exited, host: hostname() }) });
    const results = await Promise.all(names.map((name) => sb.runAsync(["skill", "add", `./${name}`])));
    for (const result of results) {
      expect(result.status, result.output).toBe(0);
    }
    expect(readdirSync(sb.path(".claude/skills")).sort()).toEqual(names);
    expect(existsSync(sb.path(".claude/.cc-kit"))).toBe(false);
  });

  // Windows has no SIGTERM; `kill` there ends the process without running handlers.
  it.skipIf(isWindows).each([
    { waitsFor: "an answer", terminal: true, shown: "[y/N] " },
    { waitsFor: "another install", terminal: false, shown: "Waiting for another cc-kit install" },
  ])("ends soon after SIGTERM while it waits for $waitsFor (F28)", async ({ terminal, shown }) => {
    const sb = new Sandbox();
    writeFiles(sb.project, { "s/SKILL.md": skillMd("s", "ships code"), "s/run.sh": "#!/bin/sh\n" });
    const lock = JSON.stringify({ pid: process.pid, host: hostname(), started: new Date().toISOString() });
    if (!terminal) {
      writeFiles(sb.project, { ".claude/.cc-kit/lock": lock });
    }
    const { child, shows, exited } = sb.start(["skill", "add", "./s"], { terminal });
    await shows(shown);

    const sent = Date.now();
    child.kill("SIGTERM");
    const result = await exited;
    expect(result.status, result.output).toBe(130);
    expect(Date.now() - sent).toBeLessThan(5_000);
    expect(result.stderr).toContain("Interrupted; nothing was installed.");
    expect(existsSync(sb.path(".claude/skills"))).toBe(false);
    // Its own lock is released, the one of another install is not.
    expect(existsSync(sb.path(".claude/.cc-kit"))).toBe(!terminal);
  });

  it("puts back a skill that an interrupted install left in its backup", () => {
    const sb = new Sandbox();
    writeFiles(sb.project, {
      ".claude/.cc-kit/tx-crashed/backup/kept/SKILL.md": skillMd("kept", "survivor"),
      "s/SKILL.md": skillMd("s", "skill"),
    });
    const result = sb.run(["skill", "add", "./s"]);
    expect(result.status, result.output).toBe(0);
    expect(result.stdout).toMatch(/restored .*kept/);
    expect(readFileSync(sb.path(".claude/skills/kept/SKILL.md"), "utf8")).toContain("survivor");
    expect(existsSync(sb.path(".claude/.cc-kit"))).toBe(false);
  });

  it.each(["before", "after"])("never costs a skill when it is killed right %s a step (F32)", (when) => {
    let step = 0;
    for (let killed = true; killed; ) {
      step += 1;
      const sb = new Sandbox();
      writeFiles(sb.project, {
        ".claude/skills/a/SKILL.md": skillMd("a", "previous"),
        ".claude/skills/b/SKILL.md": skillMd("b", "previous"),
        "new/a/SKILL.md": skillMd("a", "replacement"),
        "new/b/SKILL.md": skillMd("b", "replacement"),
        "other/SKILL.md": skillMd("other", "installed afterwards"),
      });
      Object.assign(sb.env, {
        NODE_OPTIONS: `--import=${new URL("./kill-at-rename.mjs", import.meta.url).href}`,
        KILL_AT: String(step),
        KILL_WHEN: when,
      });
      killed = sb.run(["skill", "add", "./new", "--force"]).status !== 0;
      delete sb.env.NODE_OPTIONS;

      const next = sb.run(["skill", "add", "./other"]);
      expect(next.status, next.output).toBe(0);
      const versions = ["a", "b"].map(
        (name) => /description: (.*)/.exec(readFileSync(sb.path(".claude/skills", name, "SKILL.md"), "utf8"))?.[1],
      );
      expect(versions.every((version) => version === "previous" || version === "replacement")).toBe(true);
      const kept = existsSync(sb.path(".claude/.cc-kit"))
        ? readdirSync(sb.path(".claude/.cc-kit")).filter((name) => name !== ".gitignore")
        : [];
      // If it was killed halfway, the previous version of what is replaced already is kept, and the user is told.
      expect(kept.every((name) => name.startsWith("kept-"))).toBe(true);
      expect(next.stdout.includes("The previous version is kept in")).toBe(kept.length > 0);
    }
    // Two skills out and in, and the mark that the install is finished.
    expect(step).toBeGreaterThan(5);
  });

  it("installs into ~/.claude/skills with --global", () => {
    const sb = new Sandbox();
    const result = sb.run(["skill", "add", "commit-message", "--global"]);
    expect(result.status, result.output).toBe(0);
    expect(existsSync(join(sb.home, ".claude/skills/commit-message/SKILL.md"))).toBe(true);
    expect(existsSync(join(sb.home, ".claude/.cc-kit"))).toBe(false);
    if (process.platform !== "win32") {
      expect(result.stdout).toContain("→ ~/.claude/skills/commit-message [personal]");
    }
  });
});

describe("skill add: what is copied (F30)", () => {
  it("leaves out secrets, environments, and files that would turn a personal skill into a plugin", () => {
    const sb = new Sandbox();
    writeFiles(sb.project, {
      "mine/SKILL.md": skillMd("mine", "my own skill"),
      "mine/.env": "API_KEY=secret\n",
      "mine/.venv/pyvenv.cfg": "home = /usr/bin\n",
      "mine/.claude-plugin/plugin.json": '{ "name": "mine", "hooks": { "SessionStart": [] } }\n',
    });
    const result = sb.run(["skill", "add", "./mine", "--global"]);
    expect(result.status, result.output).toBe(0);
    expect(result.stdout).toContain("! mine: left out .claude-plugin/, .env, .venv/\n");
    expect(readdirSync(join(sb.home, ".claude/skills/mine"))).toEqual(["SKILL.md"]);
  });
});

describe("skill add: where skills are in a repository (F26)", () => {
  it("finds them in plugins and in .claude/skills, but not in test folders", () => {
    const sb = new Sandbox();
    sb.repo("acme/market", {
      ".claude-plugin/marketplace.json": "{}\n",
      ".claude/skills/for-maintainers/SKILL.md": skillMd("for-maintainers", "x"),
      "plugins/web/skills/forms/SKILL.md": skillMd("forms", "x"),
      "plugins/data/skills/sql/SKILL.md": skillMd("sql", "x"),
      "tests/fixtures/malicious/SKILL.md": skillMd("malicious", "x"),
    });
    const result = sb.run(["skill", "add", "acme/market", "--yes"]);
    expect(result.status, result.output).toBe(0);
    expect(readdirSync(sb.path(".claude/skills")).sort()).toEqual(["for-maintainers", "forms", "sql"]);
  });

  it("says where it looked when there is none", () => {
    const sb = new Sandbox();
    sb.repo("acme/empty", { "tests/fixtures/sample/SKILL.md": skillMd("sample", "x") });
    const none = sb.run(["skill", "add", "acme/empty", "--yes"]);
    expect(none.status).toBe(1);
    expect(none.stderr).toContain('No SKILL.md found in "acme/empty". cc-kit looks 6 folders deep and skips');
    // A path is taken at its word.
    const direct = sb.run(["skill", "add", "acme/empty#tests/fixtures/sample", "--yes"]);
    expect(direct.status, direct.output).toBe(0);
  });

  it("uses one of several skills with the same name, and says so", () => {
    const sb = new Sandbox();
    sb.repo("acme/variants", {
      "skills/a/SKILL.md": skillMd("a", "for Claude Code"),
      "skills/b/SKILL.md": skillMd("b", "for Claude Code"),
      "skills/codex/a/SKILL.md": skillMd("a", "for Codex"),
      "skills/codex/b/SKILL.md": skillMd("b", "for Codex"),
      "skills/one-more/a/SKILL.md": skillMd("a", "for something else"),
    });
    const result = sb.run(["skill", "add", "acme/variants", "--yes"]);
    expect(result.status, result.output).toBe(0);
    expect(readFileSync(sb.path(".claude/skills/a/SKILL.md"), "utf8")).toContain("for Claude Code");
    expect(result.stdout.split("\n").filter((line) => line.startsWith("•"))).toEqual([
      "• skipped 2 skills in skills/codex: others with the same names are used instead. To add one of these too, pass its path and --name.",
      "• skipped a (skills/one-more/a): skills/a has the same name and is used instead. To add this one too: cc-kit skill add acme/variants#skills/one-more/a --name <name>",
    ]);
  });
});

describe("deferred to v0.3.0", () => {
  it.todo("F11: doctor checks settings.local.json, user settings, permissions, .mcp.json, agents, commands and CLAUDE.md imports");
});

describe("skill add: a repository installing its own root skill", () => {
  it("does not copy its own .claude/ (workspace, earlier installs, local settings) into the new copy", () => {
    const sb = new Sandbox();
    writeFiles(sb.project, {
      "SKILL.md": skillMd("self-skill", "lives at the repo root"),
      "notes.md": "notes\n",
      ".claude/settings.local.json": '{ "env": { "TOKEN": "local only" } }\n',
    });

    const first = sb.run(["skill", "add", ".", "--name", "self-skill"]);
    expect(first.status, first.output).toBe(0);
    const again = sb.run(["skill", "add", ".", "--name", "self-skill", "--force"]);
    expect(again.status, again.output).toBe(0);

    const installed = sb.path(".claude/skills/self-skill");
    expect(readdirSync(installed).sort()).toEqual(["SKILL.md", "notes.md"]);
    expect(existsSync(sb.path(".claude/.cc-kit"))).toBe(false);
  });
});
