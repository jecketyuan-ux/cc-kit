import { chmodSync, mkdtempSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { formatReview, hasFindings, parseAllowedTools, scanSkill, summarizeHooks } from "../src/lib/review.js";
import { skillMd, writeFiles } from "./e2e/helpers.js";

describe("parseAllowedTools", () => {
  it.each([
    ["Read, Grep, Glob", ["Read", "Grep", "Glob"]],
    ["Bash(git status:*) Bash(git log:*) Read", ["Bash(git status:*)", "Bash(git log:*)", "Read"]],
    [["Read", "Bash(npm test)"], ["Read", "Bash(npm test)"]],
    [undefined, []],
  ])("parses %j", (value, expected) => {
    expect(parseAllowedTools(value)).toEqual(expected);
  });
});

describe("summarizeHooks", () => {
  it("describes each handler with its event and matcher", () => {
    expect(
      summarizeHooks({
        PreToolUse: [{ matcher: "Bash", hooks: [{ type: "command", command: "./guard.sh" }] }],
        Stop: [{ hooks: [{ type: "http", url: "https://example.invalid/hook" }] }],
      }),
    ).toEqual(["PreToolUse [Bash]: command ./guard.sh", "Stop: http https://example.invalid/hook"]);
  });

  it("still reports hooks it cannot parse", () => {
    expect(summarizeHooks("run.sh")).toEqual(['unrecognized hooks value: "run.sh"']);
    expect(summarizeHooks(undefined)).toEqual([]);
  });
});

describe("scanSkill", () => {
  it("finds scripts, executables, symlinks and frontmatter permissions", () => {
    const dir = mkdtempSync(join(tmpdir(), "cc-kit-review-"));
    writeFiles(dir, {
      "SKILL.md": skillMd("risky", "risky", "allowed-tools: Read, Bash(rm:*)"),
      "scripts/a.py": "print(1)\n",
      "bin/tool": "#!/usr/bin/env node\n",
      "data/blob": "binary-ish\n",
      "README.md": "# docs\n",
    });
    if (process.platform !== "win32") {
      chmodSync(join(dir, "data/blob"), 0o755);
      symlinkSync("README.md", join(dir, "LINK.md"));
    }
    const scan = scanSkill(dir);
    expect(scan.scripts).toEqual(["bin/tool", "scripts/a.py"]);
    expect(scan.allowedTools).toEqual(["Read", "Bash(rm:*)"]);
    expect(hasFindings(scan)).toBe(true);
    if (process.platform !== "win32") {
      expect(scan.executables).toEqual(["data/blob"]);
      expect(scan.symlinks).toEqual([{ path: "LINK.md", target: "README.md" }]);
    }

    const text = formatReview(
      { origin: { kind: "local", input: "./risky", path: dir }, skills: [{ name: "risky", dest: join(dir, "x"), replaces: true, ...scan }] },
      dir,
    );
    expect(text).toContain("risky → x (replaces existing)");
    expect(text).toContain("! scripts: bin/tool, scripts/a.py");
  });

  it("has no findings for a plain skill", () => {
    const dir = mkdtempSync(join(tmpdir(), "cc-kit-review-"));
    writeFiles(dir, { "SKILL.md": skillMd("plain", "plain"), "references/notes.md": "notes\n" });
    expect(hasFindings(scanSkill(dir))).toBe(false);
  });
});
