import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readlinkSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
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
  it.skipIf(!posix)("includes symlinked directories and skips files, dangling links and dot directories", () => {
    const root = temp();
    mkdirSync(join(root, "real"));
    mkdirSync(join(root, ".hidden"));
    writeFileSync(join(root, "file.txt"), "");
    symlinkSync(join(root, "real"), join(root, "linked"));
    symlinkSync(join(root, "missing"), join(root, "dangling"));
    expect(listSubdirectories(root)).toEqual([join(root, "linked"), join(root, "real")]);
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
