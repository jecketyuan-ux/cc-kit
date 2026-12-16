import { chmodSync, mkdirSync, mkdtempSync, readFileSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { runDoctor } from "../src/commands/doctor.js";
import { isLoadableName, listProjectSkills } from "../src/lib/skills.js";
import { skillMd, writeFiles } from "./e2e/helpers.js";

const isWindows = process.platform === "win32";
const isRoot = process.getuid?.() === 0;

/** Folder names that Claude Code 2.1.347 loaded a skill from, and ones that it did not. */
const names = JSON.parse(
  readFileSync(new URL("./fixtures/claude-code-2.1.347-names.json", import.meta.url), "utf8"),
) as { loads: string[]; refuses: string[] };

describe("isLoadableName", () => {
  it.each(names.loads.map((name) => [JSON.stringify(name), name]))("accepts %s", (_shown, name) => {
    expect(isLoadableName(name)).toBe(true);
  });

  it.each(names.refuses.map((name) => [JSON.stringify(name), name]))("rejects %s", (_shown, name) => {
    expect(isLoadableName(name)).toBe(false);
  });

  it("rejects an empty name, which is what the root of a drive has", () => {
    expect(isLoadableName("")).toBe(false);
  });
});

function project(files: Record<string, string>): string {
  const cwd = mkdtempSync(join(tmpdir(), "cc-kit-skills-"));
  writeFiles(cwd, files);
  return cwd;
}

describe("listProjectSkills", () => {
  it("finds skills in hidden folders, which Claude Code loads too (F34)", () => {
    const cwd = project({ ".claude/skills/.hidden/SKILL.md": skillMd(".hidden", "not seen by ls") });
    expect(listProjectSkills(cwd).map((skill) => skill.name)).toEqual([".hidden"]);
  });

  it("reports a SKILL.md that cannot be read, and goes on with the others (F34)", () => {
    const cwd = project({ ".claude/skills/good/SKILL.md": skillMd("good", "fine") });
    const skills = join(cwd, ".claude/skills");
    const expected: Record<string, string> = { folder: "it is a folder" };
    mkdirSync(join(skills, "folder/SKILL.md"), { recursive: true });
    if (!isWindows) {
      expected.link = "it is a link to a missing file";
      mkdirSync(join(skills, "link"));
      symlinkSync("missing.md", join(skills, "link/SKILL.md"));
    }
    if (!isWindows && !isRoot) {
      expected.locked = "permission denied";
      writeFiles(skills, { "locked/SKILL.md": skillMd("locked", "x") });
      chmodSync(join(skills, "locked/SKILL.md"), 0o000);
    }

    const found = listProjectSkills(cwd);
    expect(found.filter((skill) => skill.valid).map((skill) => skill.name)).toEqual(["good"]);
    expect(Object.fromEntries(found.filter((skill) => !skill.valid).map((skill) => [skill.name, skill.diagnostics]))).toEqual(
      Object.fromEntries(
        Object.entries(expected).map(([name, reason]) => [
          name,
          [
            {
              severity: "error",
              code: "unreadable-skill",
              message: `SKILL.md cannot be read: ${reason}`,
              path: join(skills, name, "SKILL.md"),
            },
          ],
        ]),
      ),
    );
    expect(runDoctor({ cwd, packs: false }).ok).toBe(false);
  });

  it("reports a folder that Claude Code does not load", () => {
    const cwd = project({ ".claude/skills/synced/SKILL.md": skillMd("synced", "fine otherwise") });
    const [skill] = listProjectSkills(cwd);
    expect(skill).toMatchObject({ valid: false, description: "fine otherwise" });
    expect(skill?.diagnostics.map((diagnostic) => diagnostic.code)).toEqual(["folder-not-loaded"]);
  });
});
