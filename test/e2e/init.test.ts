import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { Sandbox, writeFiles } from "./helpers.js";

describe("init --force (F3, F9)", () => {
  it("merges cc-kit hooks into settings.json, keeps every other setting, and is idempotent", () => {
    const sb = new Sandbox();
    const settingsPath = sb.path(".claude/settings.json");
    const original = {
      permissions: { allow: ["Bash(npm test)"] },
      env: { FOO: "1" },
      hooks: { Stop: [{ hooks: [{ type: "command", command: "say done" }] }] },
    };
    writeFiles(sb.project, { ".claude/settings.json": JSON.stringify(original, null, 2) });

    const first = sb.run(["init", "--force"]);
    expect(first.status, first.output).toBe(0);
    const merged = JSON.parse(readFileSync(settingsPath, "utf8"));
    expect(merged.permissions).toEqual(original.permissions);
    expect(merged.env).toEqual(original.env);
    expect(merged.hooks.Stop).toEqual(original.hooks.Stop);
    expect(merged.hooks.SessionStart).toHaveLength(1);
    expect(Object.keys(merged.hooks)).toEqual(["Stop", "SessionStart"]);
    expect(JSON.parse(readFileSync(`${settingsPath}.bak`, "utf8"))).toEqual(original);

    const second = sb.run(["init", "--force"]);
    expect(second.status, second.output).toBe(0);
    expect(JSON.parse(readFileSync(settingsPath, "utf8"))).toEqual(merged);
    expect(second.stdout).toMatch(/unchanged .*settings\.json/);
    expect(existsSync(`${settingsPath}.bak.1`)).toBe(false);
  });

  it("stops without changing anything when settings.json is not valid JSON", () => {
    const sb = new Sandbox();
    writeFiles(sb.project, { ".claude/settings.json": "{ not json", "CLAUDE.md": "# mine\n" });
    const result = sb.run(["init", "--force"]);
    expect(result.status).toBe(1);
    expect(result.stderr).toContain("is not valid JSON");
    expect(readFileSync(sb.path(".claude/settings.json"), "utf8")).toBe("{ not json");
    expect(readFileSync(sb.path("CLAUDE.md"), "utf8")).toBe("# mine\n");
    expect(existsSync(sb.path(".claude/skills/hello-cc-kit"))).toBe(false);
  });

  it("updates the existing root CLAUDE.md (with a backup) instead of adding .claude/CLAUDE.md", () => {
    const sb = new Sandbox();
    writeFiles(sb.project, { "CLAUDE.md": "# my notes\n" });
    const result = sb.run(["init", "--force"]);
    expect(result.status, result.output).toBe(0);
    expect(existsSync(sb.path(".claude/CLAUDE.md"))).toBe(false);
    expect(readFileSync(sb.path("CLAUDE.md.bak"), "utf8")).toBe("# my notes\n");
    expect(readFileSync(sb.path("CLAUDE.md"), "utf8")).toContain("# Project instructions");
  });

  it("leaves existing files alone without --force", () => {
    const sb = new Sandbox();
    writeFiles(sb.project, { "CLAUDE.md": "# my notes\n", ".claude/settings.json": "{}\n" });
    const result = sb.run(["init"]);
    expect(result.status, result.output).toBe(0);
    expect(readFileSync(sb.path("CLAUDE.md"), "utf8")).toBe("# my notes\n");
    expect(readFileSync(sb.path(".claude/settings.json"), "utf8")).toBe("{}\n");
    expect(existsSync(sb.path(".claude/CLAUDE.md"))).toBe(false);
    expect(existsSync(sb.path(".claude/skills/hello-cc-kit/SKILL.md"))).toBe(true);
  });
});

describe("a project with AGENTS.md (F25)", () => {
  it("keeps its instructions, gets the rest, and doctor is content", () => {
    const sb = new Sandbox();
    writeFiles(sb.project, { "AGENTS.md": "# Team rules\n" });
    const init = sb.run(["init"]);
    expect(init.status, init.output).toBe(0);
    expect(init.stdout).toContain(
      "• no CLAUDE.md written: Claude Code reads AGENTS.md here, and would stop doing so if there were a CLAUDE.md",
    );
    expect(readdirSync(sb.path(".claude")).sort()).toEqual(["settings.json", "skills"]);

    const doctor = sb.run(["doctor", "--no-packs"]);
    expect(doctor.status, doctor.output).toBe(0);
    expect(doctor.stdout).toContain("• [info] found project instructions (AGENTS.md)");
    expect(doctor.stdout).toContain("0 error(s), 0 warning(s).");
  });
});

describe("command output", () => {
  it("shows project paths relative to the current directory, each once", () => {
    const sb = new Sandbox();
    const init = sb.run(["init"]);
    expect(init.status, init.output).toBe(0);
    expect(init.stdout).toContain(`✓ created ${join(".claude", "CLAUDE.md")}`);

    const add = sb.run(["skill", "add", "pr-review"]);
    expect(add.status, add.output).toBe(0);
    expect(add.stdout).toContain(`✓ installed pr-review → ${join(".claude", "skills", "pr-review")} [project]`);

    const doctor = sb.run(["doctor", "--no-packs"]);
    expect(doctor.status, doctor.output).toBe(0);
    expect(doctor.stdout).toContain(`found project instructions (${join(".claude", "CLAUDE.md")})`);
    expect(doctor.stdout).not.toContain(sb.project);

    const remove = sb.run(["skill", "remove", "pr-review"]);
    expect(remove.status, remove.output).toBe(0);
    expect(remove.stdout.trim()).toBe(`✓ removed ${join(".claude", "skills", "pr-review")}`);
  });
});
