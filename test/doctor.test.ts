import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { printDoctorReport, runDoctor } from "../src/commands/doctor.js";
import { initProject } from "../src/commands/init.js";
import { addSkill, removeSkill } from "../src/commands/skill.js";
import { getStarterPackDir } from "../src/lib/paths.js";
import { formatDiagnostic } from "../src/lib/report.js";
import { skillMd, writeFiles } from "./e2e/helpers.js";

function tempProject(): string {
  return mkdtempSync(join(tmpdir(), "cc-kit-doctor-"));
}

describe("runDoctor", () => {
  it("does not warn about optional parts that a project does not use (F35)", () => {
    const empty = runDoctor({ cwd: tempProject(), packs: false });
    expect(empty.ok).toBe(true);
    expect(empty.diagnostics.map(({ severity, code }) => `${severity} ${code}`)).toEqual([
      "info missing-claude-dir",
      "info missing-claude-md",
      "info missing-settings",
      "info no-project-skills",
    ]);

    const cwd = tempProject();
    writeFiles(cwd, { "AGENTS.md": "# Rules\n", ".claude/settings.json": '{ "permissions": { "allow": ["Read"] } }' });
    expect(runDoctor({ cwd, packs: false }).diagnostics.map(({ severity, code }) => `${severity} ${code}`)).toEqual([
      "info agents-md-ok",
      "info no-project-skills",
    ]);
  });

  it("fails for a folder that does not exist (F35)", () => {
    expect(() => runDoctor({ cwd: join(tempProject(), "typo"), packs: false })).toThrow(/typo" is not a folder/);
  });

  it("passes after init", () => {
    const cwd = tempProject();
    initProject({ cwd });
    const report = runDoctor({ cwd, packs: false });
    expect(report.ok).toBe(true);
    expect(report.skills.some((s) => s.name === "hello-cc-kit" && s.valid)).toBe(true);
  });

  it("warns about a skill that breaks the spec but loads, and fails for one whose fields are ignored (F27)", () => {
    const cwd = tempProject();
    writeFiles(cwd, { ".claude/skills/terse/SKILL.md": "---\nname: terse\n---\n\n# No description\n" });
    const warned = runDoctor({ cwd, packs: false });
    expect(warned.ok).toBe(true);
    expect(warned.skills).toMatchObject([{ name: "terse", valid: true }]);
    expect(warned.diagnostics.filter((d) => d.severity === "warning").map((d) => d.code)).toEqual(["missing-description"]);
    expect(warned.diagnostics.some((d) => d.code === "skill-ok")).toBe(false);

    writeFiles(cwd, { ".claude/skills/broken/SKILL.md": '---\nname: broken\ndescription: "unclosed\n---\n\n# Text\n' });
    const failed = runDoctor({ cwd, packs: false });
    expect(failed.ok).toBe(false);
    expect(failed.diagnostics.filter((d) => d.severity === "error").map((d) => d.code)).toEqual(["invalid-yaml"]);
    expect(failed.skills.some((s) => s.name === "broken" && !s.valid)).toBe(true);
  });

  it("sums up skills as ok, with warnings, and broken", () => {
    const cwd = tempProject();
    writeFiles(cwd, {
      ".claude/skills/fine/SKILL.md": skillMd("fine", "fine"),
      ".claude/skills/terse/SKILL.md": skillMd("terse", undefined),
      ".claude/skills/synced/SKILL.md": skillMd("synced", "fine otherwise"),
    });
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    printDoctorReport(runDoctor({ cwd, packs: false }));
    const lines = log.mock.calls.map(([line]) => line);
    log.mockRestore();
    expect(lines).toContain("Checked 3 skill(s): 1 ok, 1 with warnings, 1 broken.");
    expect(lines).toContain(
      "Claude Code loads a skill in spite of warnings about its SKILL.md; they are deviations from the Agent Skills spec.",
    );
  });

  it("fails on invalid hooks JSON shape", () => {
    const cwd = tempProject();
    initProject({ cwd });
    writeFileSync(
      join(cwd, ".claude", "settings.json"),
      JSON.stringify({ hooks: { PreToolUse: "not-an-array" } }),
      "utf8",
    );
    const report = runDoctor({ cwd, packs: false });
    expect(report.ok).toBe(false);
    expect(report.diagnostics.some((d) => d.code === "hook-event-not-array")).toBe(true);
  });

  it("does not overwrite CLAUDE.md without --force", () => {
    const cwd = tempProject();
    initProject({ cwd });
    const path = join(cwd, ".claude", "CLAUDE.md");
    writeFileSync(path, "# keep me\n", "utf8");
    const again = initProject({ cwd });
    expect(again.skipped.some((p) => p.endsWith("CLAUDE.md"))).toBe(true);
    expect(readUtf8(path)).toBe("# keep me\n");
  });
});

describe("skill add/remove", () => {
  it("installs a starter pack skill into the project and removes it", async () => {
    const cwd = tempProject();
    initProject({ cwd });
    const source = join(getStarterPackDir(), "pr-review");
    const added = await addSkill(source, { cwd });
    expect(added.installed[0]?.name).toBe("pr-review");
    expect(runDoctor({ cwd, packs: false }).ok).toBe(true);

    const dest = removeSkill("pr-review", { cwd });
    expect(dest).toContain("pr-review");
    expect(runDoctor({ cwd, packs: false }).skills.some((s) => s.name === "pr-review")).toBe(
      false,
    );
  });
});

describe("formatDiagnostic", () => {
  it("shows a path below cwd relative to it, once", () => {
    const cwd = tempProject();
    const line = formatDiagnostic(
      { severity: "info", code: "claude-md-ok", message: "found project memory", path: join(cwd, ".claude", "CLAUDE.md") },
      cwd,
    );
    expect(line).toBe(`• [info] found project memory (${join(".claude", "CLAUDE.md")})`);
    expect(formatDiagnostic({ severity: "warning", code: "x", message: "no path" }, cwd)).toBe("! [warning] no path");
  });
});

function readUtf8(path: string): string {
  return readFileSync(path, "utf8");
}
