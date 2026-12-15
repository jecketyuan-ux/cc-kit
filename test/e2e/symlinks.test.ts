import { existsSync, lstatSync, mkdirSync, readFileSync, readlinkSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { isWindows, Sandbox, skillMd, writeFiles } from "./helpers.js";

// Creating symlinks on Windows needs Developer Mode or admin rights; cover POSIX only.
describe.skipIf(isWindows)("symlinks (F12, F13)", () => {
  it("lists and checks skills that are symlinked into .claude/skills", () => {
    const sb = new Sandbox();
    const shared = join(sb.root, "shared", "linked-skill");
    writeFiles(shared, { "SKILL.md": skillMd("linked-skill", "lives elsewhere") });
    mkdirSync(sb.path(".claude/skills"), { recursive: true });
    symlinkSync(shared, sb.path(".claude/skills/linked-skill"), "dir");

    const list = sb.run(["skill", "list", "--project", "--json"]);
    expect(list.status, list.output).toBe(0);
    expect(JSON.parse(list.stdout).map((skill: { name: string }) => skill.name)).toContain("linked-skill");

    const doctor = sb.run(["doctor", "--no-packs"]);
    expect(doctor.stdout).toContain('skill "linked-skill" looks valid');
  });

  it("keeps a link inside the skill working after installing from git", () => {
    const sb = new Sandbox();
    const repo = sb.repo("acme/linked", { "SKILL.md": skillMd("linked", "has a link"), "docs/guide.md": "# Guide\n" });
    symlinkSync(join("docs", "guide.md"), join(repo, "GUIDE.md"));
    sb.commit(repo, {}, "add link");

    const result = sb.run(["skill", "add", "acme/linked", "--yes"]);
    expect(result.status, result.output).toBe(0);
    const link = sb.path(".claude/skills/linked/GUIDE.md");
    expect(readlinkSync(link)).toBe(join("docs", "guide.md"));
    expect(readFileSync(link, "utf8")).toBe("# Guide\n");
    expect(result.stderr).toContain("symlink: GUIDE.md → docs/guide.md");
    expect(sb.leftoverClones()).toEqual([]);
  });

  it("refuses a skill with a link that points outside it", () => {
    const sb = new Sandbox();
    const secret = join(sb.root, "secret.txt");
    writeFileSync(secret, "do not copy\n");
    const repo = sb.repo("acme/escape", { "SKILL.md": skillMd("escape", "bad link") });
    symlinkSync(secret, join(repo, "notes.txt"));
    sb.commit(repo, {}, "add link");

    const result = sb.run(["skill", "add", "acme/escape", "--yes"]);
    expect(result.status).toBe(1);
    expect(result.stderr).toContain('Symlink "notes.txt"');
    expect(result.stderr).toContain("points outside the skill directory");
    expect(sb.run(["skill", "list", "--project", "--json"]).stdout.trim()).toBe("[]");
    expect(sb.leftoverClones()).toEqual([]);
  });

  it("refuses a repository whose skill directory is a link out of the repository", () => {
    const sb = new Sandbox();
    const outside = join(sb.root, "outside", "evil");
    writeFiles(outside, { "SKILL.md": skillMd("evil", "outside the repo") });
    const repo = sb.repo("acme/linkdir", { "skills/good/SKILL.md": skillMd("good", "fine") });
    symlinkSync(outside, join(repo, "skills", "evil"), "dir");
    symlinkSync(join(sb.root, "outside"), join(repo, "escape"), "dir");
    sb.commit(repo, {}, "add links");

    const whole = sb.run(["skill", "add", "acme/linkdir", "--yes"]);
    expect(whole.status).toBe(1);
    expect(whole.stderr).toContain("resolves outside the repository");
    const viaPath = sb.run(["skill", "add", "acme/linkdir#escape", "--yes"]);
    expect(viaPath.status).toBe(1);
    expect(viaPath.stderr).toContain("resolves outside the repository");
    expect(existsSync(sb.path(".claude/skills"))).toBe(false);
    expect(sb.leftoverClones()).toEqual([]);
  });

  it("replaces a symlinked skill with --force without touching the link target", () => {
    const sb = new Sandbox();
    const target = join(sb.root, "elsewhere", "lk");
    writeFiles(target, { "SKILL.md": skillMd("lk", "original") });
    mkdirSync(sb.path(".claude/skills"), { recursive: true });
    symlinkSync(target, sb.path(".claude/skills/lk"), "dir");
    writeFiles(sb.project, { "new/lk/SKILL.md": skillMd("lk", "replacement") });

    const result = sb.run(["skill", "add", "./new/lk", "--force"]);
    expect(result.status, result.output).toBe(0);
    expect(lstatSync(sb.path(".claude/skills/lk")).isSymbolicLink()).toBe(false);
    expect(readFileSync(sb.path(".claude/skills/lk/SKILL.md"), "utf8")).toContain("replacement");
    expect(readFileSync(join(target, "SKILL.md"), "utf8")).toContain("original");
  });

  it("installs skills that a local source tree links in", () => {
    const sb = new Sandbox();
    writeFiles(sb.project, { "real/linked/SKILL.md": skillMd("linked", "linked into vendor/") });
    mkdirSync(sb.path("vendor"), { recursive: true });
    symlinkSync(sb.path("real/linked"), sb.path("vendor/linked"), "dir");

    const result = sb.run(["skill", "add", "./vendor"]);
    expect(result.status, result.output).toBe(0);
    expect(readFileSync(sb.path(".claude/skills/linked/SKILL.md"), "utf8")).toContain("linked into vendor/");
  });
});
