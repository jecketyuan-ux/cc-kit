import { execSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { initProject, mergeHooksIntoSettings } from "../src/commands/init.js";
import { DEFAULT_CLAUDE_MD } from "../src/templates/claude-md.js";
import { DEFAULT_SETTINGS_JSON } from "../src/templates/settings.js";
import { writeFiles } from "./e2e/helpers.js";

function project(files: Record<string, string> = {}): string {
  const cwd = mkdtempSync(join(tmpdir(), "cc-kit-init-"));
  writeFiles(cwd, files);
  return cwd;
}

const text = (...path: string[]): string => readFileSync(join(...path), "utf8");

describe("initProject keeps AGENTS.md in use (F25)", () => {
  describe.each([false, true])("force: %s", (force) => {
    it.each(["AGENTS.md", ".claude/AGENTS.md"])("writes no CLAUDE.md next to %s", (path) => {
      const cwd = project({ [path]: "# Team rules\n" });
      const result = initProject({ cwd, force });
      expect(existsSync(join(cwd, "CLAUDE.md"))).toBe(false);
      expect(existsSync(join(cwd, ".claude/CLAUDE.md"))).toBe(false);
      expect(text(cwd, path)).toBe("# Team rules\n");
      expect(result.notices).toEqual([expect.stringMatching(/^no CLAUDE\.md written: Claude Code reads .*AGENTS\.md/)]);
      expect(existsSync(join(cwd, ".claude/settings.json"))).toBe(true);
      expect(existsSync(join(cwd, ".claude/skills/hello-cc-kit/SKILL.md"))).toBe(true);
    });

    it("writes no CLAUDE.md in a package of a repository with AGENTS.md", () => {
      const cwd = project({ "AGENTS.md": "# Team rules\n", "packages/web/package.json": "{}" });
      initProject({ cwd: join(cwd, "packages/web"), force });
      expect(existsSync(join(cwd, "packages/web/.claude/CLAUDE.md"))).toBe(false);
    });

    it("leaves a CLAUDE.md without text alone while AGENTS.md is in use", () => {
      const cwd = project({ "AGENTS.md": "# Team rules\n", "CLAUDE.md": "\n" });
      initProject({ cwd, force });
      expect(text(cwd, "CLAUDE.md")).toBe("\n");
      expect(existsSync(join(cwd, ".claude/CLAUDE.md"))).toBe(false);
    });

    it.each(["@AGENTS.md\n", "# Claude\n\nSee @./AGENTS.md.\n", "@../AGENTS.md"])(
      "leaves a CLAUDE.md that imports AGENTS.md alone: %j",
      (contents) => {
        const path = contents.includes("..") ? ".claude/CLAUDE.md" : "CLAUDE.md";
        const cwd = project({ "AGENTS.md": "# Team rules\n", [path]: contents });
        const result = initProject({ cwd, force });
        expect(text(cwd, path)).toBe(contents);
        expect(result.notices).toEqual([expect.stringMatching(/^kept .*CLAUDE\.md as it is: it brings in AGENTS\.md/)]);
      },
    );

    it.skipIf(process.platform === "win32")("does not write through a CLAUDE.md that is a link to AGENTS.md", () => {
      const cwd = project({ "AGENTS.md": "# Team rules\n" });
      symlinkSync("AGENTS.md", join(cwd, "CLAUDE.md"));
      const result = initProject({ cwd, force });
      expect(text(cwd, "AGENTS.md")).toBe("# Team rules\n");
      expect(result.notices).toHaveLength(1);
      expect(result.backups).toEqual([]);
    });
  });

  it("still writes CLAUDE.md where there is no AGENTS.md, or where it is not in use anyway", () => {
    const empty = project();
    expect(initProject({ cwd: empty }).notices).toEqual([]);
    expect(text(empty, ".claude/CLAUDE.md")).toBe(DEFAULT_CLAUDE_MD);

    const both = project({ "AGENTS.md": "a", "CLAUDE.md": "# Ours\n", "packages/web/package.json": "{}" });
    initProject({ cwd: join(both, "packages/web") });
    expect(text(both, "packages/web/.claude/CLAUDE.md")).toBe(DEFAULT_CLAUDE_MD);
    initProject({ cwd: both, force: true });
    expect(text(both, "CLAUDE.md")).toBe(DEFAULT_CLAUDE_MD);
    expect(text(both, "CLAUDE.md.bak")).toBe("# Ours\n");
  });
});

describe("the sample hook (F36)", () => {
  it("only uses SessionStart, whose output reaches Claude, and states facts", () => {
    const { hooks } = JSON.parse(DEFAULT_SETTINGS_JSON);
    expect(Object.keys(hooks)).toEqual(["SessionStart"]);
    const { type, command } = hooks.SessionStart[0].hooks[0];
    expect(type).toBe("command");
    expect(execSync(command, { encoding: "utf8" }).trim().replace(/^"|"$/g, "")).toBe(
      "[cc-kit] Project skills: .claude/skills/. Hooks: .claude/settings.json. To check changes to either: npx @jecket_ai/cc-kit doctor",
    );
  });
});

describe("mergeHooksIntoSettings", () => {
  it("adds cc-kit hooks and keeps all other keys in order", () => {
    const existing = `${JSON.stringify({ model: "opus", hooks: { Stop: [] }, permissions: { deny: ["Read(.env)"] } }, null, 2)}\n`;
    const merged = JSON.parse(mergeHooksIntoSettings(existing, DEFAULT_SETTINGS_JSON));
    expect(Object.keys(merged)).toEqual(["model", "hooks", "permissions"]);
    expect(merged.permissions).toEqual({ deny: ["Read(.env)"] });
    expect(Object.keys(merged.hooks)).toEqual(["Stop", "SessionStart"]);
  });

  it("returns the text unchanged when the hooks are already there", () => {
    const once = mergeHooksIntoSettings("{}", DEFAULT_SETTINGS_JSON);
    expect(mergeHooksIntoSettings(once, DEFAULT_SETTINGS_JSON)).toBe(once);
    expect(mergeHooksIntoSettings(DEFAULT_SETTINGS_JSON, DEFAULT_SETTINGS_JSON)).toBe(DEFAULT_SETTINGS_JSON);
  });

  it("adds a group when the same command is registered under a different matcher", () => {
    const template = JSON.parse(DEFAULT_SETTINGS_JSON);
    const handler = template.hooks.SessionStart[0].hooks[0];
    const existing = JSON.stringify({ hooks: { SessionStart: [{ matcher: "resume", hooks: [handler] }] } });
    const merged = JSON.parse(mergeHooksIntoSettings(existing, DEFAULT_SETTINGS_JSON));
    expect(merged.hooks.SessionStart).toHaveLength(2);
  });

  it("treats a template without hooks as nothing to merge and rejects malformed templates", () => {
    expect(mergeHooksIntoSettings('{"a": 1}', "{}")).toBe('{"a": 1}');
    expect(() => mergeHooksIntoSettings("{}", "{ nope")).toThrow(/hooks template is not valid JSON/);
    expect(() => mergeHooksIntoSettings("{}", '{"hooks": []}')).toThrow(/`hooks` is an object/);
    expect(() => mergeHooksIntoSettings("{}", '{"hooks": {"Stop": {}}}')).toThrow(/"hooks.Stop" must be an array/);
  });

  it("refuses input it cannot merge safely", () => {
    expect(() => mergeHooksIntoSettings("{ nope", DEFAULT_SETTINGS_JSON)).toThrow(/not valid JSON/);
    expect(() => mergeHooksIntoSettings("[]", DEFAULT_SETTINGS_JSON)).toThrow(/JSON object/);
    expect(() => mergeHooksIntoSettings('{"hooks": []}', DEFAULT_SETTINGS_JSON)).toThrow(/"hooks" .* is not an object/);
    expect(() => mergeHooksIntoSettings('{"hooks": {"SessionStart": {}}}', DEFAULT_SETTINGS_JSON)).toThrow(
      /"hooks.SessionStart" .* is not an array/,
    );
  });
});
