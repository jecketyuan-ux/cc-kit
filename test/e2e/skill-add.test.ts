import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { hostname } from "node:os";
import { dirname, join } from "node:path";
import { describe, expect, it } from "vitest";
import { Sandbox, skillMd, writeFiles } from "./helpers.js";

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

  it("explains a name mismatch and how to fix it", () => {
    const sb = new Sandbox();
    writeFiles(sb.project, { "downloads/helper-main/SKILL.md": skillMd("helper", "downloaded zip") });
    const result = sb.run(["skill", "add", "./downloads/helper-main"]);
    expect(result.status).toBe(1);
    expect(result.stderr).toContain("--name helper");
    expect(existsSync(sb.path(".claude/skills/helper-main"))).toBe(false);
  });
});

describe("skill add: all or nothing (F2, F6, F17)", () => {
  it("keeps the installed skill when a --force replacement is invalid", () => {
    const sb = new Sandbox();
    writeFiles(sb.project, {
      "good/foo/SKILL.md": skillMd("foo", "the good one"),
      "bad/foo/SKILL.md": skillMd("foo", undefined),
    });
    expect(sb.run(["skill", "add", "./good/foo"]).status).toBe(0);

    const result = sb.run(["skill", "add", "./bad/foo", "--force"]);
    expect(result.status).toBe(1);
    expect(result.stderr).toContain("missing required field `description`");
    expect(readFileSync(sb.path(".claude/skills/foo/SKILL.md"), "utf8")).toContain("the good one");
    expect(existsSync(sb.path(".claude/.cc-kit"))).toBe(false);
  });

  it("installs nothing when one skill of a multi-skill repository is invalid, and a fixed retry works", () => {
    const sb = new Sandbox();
    const repo = sb.repo("acme/multi", {
      "skills/alpha/SKILL.md": skillMd("alpha", "fine"),
      "skills/beta/SKILL.md": skillMd("beta", undefined),
    });

    const broken = sb.run(["skill", "add", "acme/multi", "--yes"]);
    expect(broken.status).toBe(1);
    expect(broken.stderr).toContain('1 of 2 skills in "acme/multi" is invalid, so nothing was installed');
    expect(broken.stderr).toContain("beta (skills/beta)");
    expect(existsSync(sb.path(".claude/skills/alpha"))).toBe(false);

    sb.commit(repo, { "skills/beta/SKILL.md": skillMd("beta", "fixed") });
    const retry = sb.run(["skill", "add", "acme/multi", "--yes"]);
    expect(retry.status, retry.output).toBe(0);
    expect(readdirSync(sb.path(".claude/skills")).sort()).toEqual(["alpha", "beta"]);
  });

  it("lists every invalid skill in a repository and how to install the valid ones", () => {
    const sb = new Sandbox();
    sb.repo("acme/mixed", {
      "skills/fine/SKILL.md": skillMd("fine", "valid"),
      "skills/long/SKILL.md": skillMd("long", "x".repeat(1100)),
      "skills/odd/SKILL.md": skillMd("odd-name", "name does not match"),
    });
    const result = sb.run(["skill", "add", "acme/mixed", "--yes"]);
    expect(result.status).toBe(1);
    expect(result.stderr).toContain('2 of 3 skills in "acme/mixed" are invalid, so nothing was installed');
    expect(result.stderr).toContain("long (skills/long)");
    expect(result.stderr).toContain("odd (skills/odd)");
    expect(result.stderr).toContain("cc-kit skill add acme/mixed#skills/fine");
    expect(existsSync(sb.path(".claude/skills"))).toBe(false);

    const suggested = sb.run(["skill", "add", "acme/mixed#skills/fine", "--yes"]);
    expect(suggested.status, suggested.output).toBe(0);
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
    sb.repo("acme/broken", { "SKILL.md": skillMd("broken", undefined) });

    expect(sb.run(["skill", "add", "acme/one", "--yes"]).status).toBe(0);
    expect(sb.run(["skill", "add", "acme/one#no/such/path", "--yes"]).status).toBe(1);
    expect(sb.run(["skill", "add", "acme/broken", "--yes"]).status).toBe(1);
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

  it("runs parallel installs into one project one after another", async () => {
    const sb = new Sandbox();
    const names = ["p1", "p2", "p3", "p4", "p5", "p6"];
    writeFiles(sb.project, Object.fromEntries(names.map((name) => [`${name}/SKILL.md`, skillMd(name, "parallel")])));
    const results = await Promise.all(names.map((name) => sb.runAsync(["skill", "add", `./${name}`])));
    for (const result of results) {
      expect(result.status, result.output).toBe(0);
    }
    expect(readdirSync(sb.path(".claude/skills")).sort()).toEqual(names);
    expect(existsSync(sb.path(".claude/.cc-kit"))).toBe(false);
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

describe("deferred to v0.3.0", () => {
  it.todo("F7: length limits such as a 1,068-character description warn instead of blocking installs");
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
