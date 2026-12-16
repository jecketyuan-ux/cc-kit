import { existsSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { isWindows, Sandbox, skillMd, writeFiles } from "./helpers.js";

const ESC = "\u001b";

describe("skill list", () => {
  it("shows one line per skill, whatever is in it (F23)", () => {
    const sb = new Sandbox();
    writeFiles(sb.project, {
      ".claude/skills/a/SKILL.md": skillMd("a", JSON.stringify(`first${ESC}[2J line\n   fake-skill  looks installed`)),
      ".claude/skills/b/SKILL.md": skillMd("b", "plain"),
    });

    const list = sb.run(["skill", "list", "--project"]);
    expect(list.status, list.output).toBe(0);
    expect(list.stdout).toBe(
      [
        "Project skills (.claude/skills/)",
        "   a         first\\x1b[2J line fake-skill looks installed",
        "   b         plain",
        "",
        "",
      ].join("\n"),
    );

    const json = sb.run(["skill", "list", "--project", "--json"]);
    expect(json.stdout).not.toContain(ESC);
    expect(JSON.parse(json.stdout)[0].description).toBe(`first${ESC}[2J line\n   fake-skill  looks installed`);
  });

  it("keeps going when a skill cannot be read, and marks it (F34)", () => {
    const sb = new Sandbox();
    writeFiles(sb.project, { ".claude/skills/good/SKILL.md": skillMd("good", "fine") });
    mkdirSync(sb.path(".claude/skills/bad/SKILL.md"), { recursive: true });

    const list = sb.run(["skill", "list", "--project"]);
    expect(list.status, list.output).toBe(0);
    expect(list.stdout).toContain(" ! bad       (SKILL.md cannot be read: it is a folder)\n   good      fine\n");

    const doctor = sb.run(["doctor", "--no-packs"]);
    expect(doctor.status).toBe(1);
    expect(doctor.stdout).toContain("✗ [error] SKILL.md cannot be read: it is a folder (");
    expect(doctor.stderr).toBe("");
  });
});

describe("skill remove", () => {
  it.skipIf(isWindows)("removes a skill whatever its folder is called", () => {
    const sb = new Sandbox();
    for (const name of ["My Skill", ".hidden", `x${ESC}[2J`, "数据"]) {
      writeFiles(sb.project, { [`.claude/skills/${name}/SKILL.md`]: skillMd("x", "x") });
      const removed = sb.run(["skill", "remove", name]);
      expect(removed.status, removed.output).toBe(0);
      expect(removed.output).not.toContain(ESC);
      expect(existsSync(sb.path(".claude/skills", name))).toBe(false);
    }
  });

  it("only takes the name of a folder in the skills directory", () => {
    const sb = new Sandbox();
    writeFiles(sb.project, {
      "SKILL.md": skillMd("root", "not in .claude/skills/"),
      ".claude/SKILL.md": skillMd("claude", "not in .claude/skills/"),
      ".claude/skills/a/b/SKILL.md": skillMd("b", "nested"),
      ".claude/skills/no-skill/notes.md": "mine\n",
    });
    for (const name of ["..", ".", "", "../..", "a/b", join("a", "b"), sb.project]) {
      const refused = sb.run(["skill", "remove", name]);
      expect(refused.status, name).toBe(1);
      expect(refused.stderr).toContain("Invalid skill name");
    }
    expect(sb.run(["skill", "remove", "no-skill"]).stderr).toContain("does not look like a skill directory");
    expect(sb.run(["skill", "remove", "missing"]).stderr).toContain('Skill "missing" not found in .claude/skills/');
    expect(existsSync(sb.path(".claude/skills/no-skill/notes.md"))).toBe(true);
    expect(existsSync(sb.path("SKILL.md"))).toBe(true);
  });
});
