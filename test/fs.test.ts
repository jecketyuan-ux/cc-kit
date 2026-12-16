import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, relative, sep } from "node:path";
import { describe, expect, it } from "vitest";
import { backupFile, copySkillTree, listSubdirectories, UnsafeSymlinkError } from "../src/lib/fs.js";
import { writeFiles } from "./e2e/helpers.js";

const posix = process.platform !== "win32";

function temp(): string {
  return mkdtempSync(join(tmpdir(), "cc-kit-fs-"));
}

describe("copySkillTree", () => {
  it("copies files, keeps modes, and skips .git and node_modules", () => {
    const root = temp();
    const src = join(root, "skill");
    writeFiles(src, {
      "SKILL.md": "skill",
      "scripts/run.sh": "#!/bin/sh\n",
      ".git/HEAD": "ref",
      "node_modules/x/index.js": "",
      ".hidden": "kept",
    });
    if (posix) {
      chmodSync(join(src, "scripts/run.sh"), 0o755);
    }
    copySkillTree(src, join(root, "out"));
    expect(readFileSync(join(root, "out/SKILL.md"), "utf8")).toBe("skill");
    expect(readFileSync(join(root, "out/.hidden"), "utf8")).toBe("kept");
    expect(existsSync(join(root, "out/.git"))).toBe(false);
    expect(existsSync(join(root, "out/node_modules"))).toBe(false);
    if (posix) {
      expect(statSync(join(root, "out/scripts/run.sh")).mode & 0o111).not.toBe(0);
    }
  });

  it("leaves out dependencies, caches, secrets and local settings, and says so (F30)", () => {
    const root = temp();
    const src = join(root, "skill");
    const kept = [
      ".env.example",
      ".envrc",
      ".gitignore",
      "SKILL.md",
      "docs/.claude/settings.json",
      "docs/env.md",
      "templates/.claude-plugin/plugin.json",
    ];
    const leftOut = [
      ".claude/skills/other/SKILL.md",
      ".claude-plugin/plugin.json",
      ".env",
      ".env.local",
      "docs/.claude/settings.local.json",
      "scripts/.ENV",
      "scripts/.venv/bin/activate",
      "scripts/__pycache__/x.cpython-313.pyc",
      "scripts/my-env/pyvenv.cfg",
      "scripts/node_modules/x/index.js",
    ];
    writeFiles(src, Object.fromEntries([...kept, ...leftOut, ".git/HEAD", "docs/.DS_Store"].map((path) => [path, path])));

    expect(copySkillTree(src, join(root, "out"))).toEqual([
      ".claude-plugin/",
      ".claude/",
      ".env",
      ".env.local",
      "docs/.claude/settings.local.json",
      "scripts/.ENV",
      "scripts/.venv/",
      "scripts/__pycache__/",
      "scripts/my-env/",
      "scripts/node_modules/",
    ]);
    expect(
      readdirSync(join(root, "out"), { recursive: true, withFileTypes: true })
        .filter((entry) => entry.isFile())
        .map((entry) => relative(join(root, "out"), join(entry.parentPath, entry.name)).split(sep).join("/"))
        .sort(),
    ).toEqual(kept);
  });

  it.skipIf(!posix)("drops links to what it leaves out (F30)", () => {
    const root = temp();
    const src = join(root, "skill");
    writeFiles(src, { "SKILL.md": "skill", ".env": "KEY=1", "node_modules/.bin/x": "", "docs/a.md": "a" });
    symlinkSync("../.env", join(src, "docs/config"));
    symlinkSync("config", join(src, "docs/config-again"));
    symlinkSync("node_modules", join(src, "modules"));
    symlinkSync("docs/a.md", join(src, "a.md"));
    expect(copySkillTree(src, join(root, "out"))).toEqual([
      ".env",
      "docs/config",
      "docs/config-again",
      "modules",
      "node_modules/",
    ]);
    expect(readdirSync(join(root, "out")).sort()).toEqual(["SKILL.md", "a.md", "docs"]);
    expect(readdirSync(join(root, "out/docs"))).toEqual(["a.md"]);
  });

  it.skipIf(!posix)("recreates links inside the skill as relative links", () => {
    const root = temp();
    const src = join(root, "skill");
    writeFiles(src, { "SKILL.md": "skill", "docs/guide.md": "guide" });
    symlinkSync(join("docs", "guide.md"), join(src, "relative.md"));
    symlinkSync(join(src, "docs", "guide.md"), join(src, "absolute.md"));
    symlinkSync("docs", join(src, "docs-link"));

    copySkillTree(src, join(root, "out"));
    expect(readlinkSync(join(root, "out/relative.md"))).toBe(join("docs", "guide.md"));
    expect(readlinkSync(join(root, "out/absolute.md"))).toBe(join("docs", "guide.md"));
    expect(readFileSync(join(root, "out/docs-link/guide.md"), "utf8")).toBe("guide");
  });

  it.skipIf(!posix)("rejects links that leave the skill or point at nothing", () => {
    const root = temp();
    writeFileSync(join(root, "outside.txt"), "secret");
    const escaping = join(root, "escaping");
    writeFiles(escaping, { "SKILL.md": "skill" });
    symlinkSync(join("..", "outside.txt"), join(escaping, "leak.txt"));
    expect(() => copySkillTree(escaping, join(root, "out1"))).toThrow(UnsafeSymlinkError);
    expect(() => copySkillTree(escaping, join(root, "out1b"))).toThrow(/points outside the skill directory/);

    const dangling = join(root, "dangling");
    writeFiles(dangling, { "SKILL.md": "skill" });
    symlinkSync("missing.md", join(dangling, "broken.md"));
    expect(() => copySkillTree(dangling, join(root, "out2"))).toThrow(/points to a missing file/);
  });
});

describe("listSubdirectories", () => {
  it.skipIf(!posix)("includes hidden and symlinked directories, and skips files and dangling links", () => {
    const root = temp();
    mkdirSync(join(root, "real"));
    mkdirSync(join(root, ".hidden"));
    writeFileSync(join(root, "file.txt"), "");
    symlinkSync(join(root, "real"), join(root, "linked"));
    symlinkSync(join(root, "missing"), join(root, "dangling"));
    expect(listSubdirectories(root)).toEqual([join(root, ".hidden"), join(root, "linked"), join(root, "real")]);
  });
});

describe("backupFile", () => {
  it("never overwrites an earlier backup", () => {
    const root = temp();
    const file = join(root, "settings.json");
    writeFileSync(file, "one");
    expect(backupFile(file)).toBe(`${file}.bak`);
    writeFileSync(file, "two");
    expect(backupFile(file)).toBe(`${file}.bak.1`);
    expect(readFileSync(`${file}.bak`, "utf8")).toBe("one");
    expect(readFileSync(`${file}.bak.1`, "utf8")).toBe("two");
  });
});
