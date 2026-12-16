import { mkdirSync, mkdtempSync, realpathSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative, sep } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { findInstructions } from "../src/lib/instructions.js";
import { writeFiles } from "./e2e/helpers.js";

/**
 * Seen with Claude Code 2.1.347, started in `home/code/p` or below it, with
 * HOME set to `home`. Each case: the files, which one has the instructions, and
 * where Claude Code was started.
 */
const cases: Record<string, [Record<string, string>, string | undefined, string?]> = {
  "AGENTS.md alone": [{ "AGENTS.md": "a" }, "AGENTS.md"],
  "AGENTS.md in .claude/": [{ ".claude/AGENTS.md": "a" }, ".claude/AGENTS.md"],
  "CLAUDE.md beside it": [{ "AGENTS.md": "a", "CLAUDE.md": "c" }, "CLAUDE.md"],
  "CLAUDE.md in .claude/": [{ "AGENTS.md": "a", ".claude/CLAUDE.md": "c" }, ".claude/CLAUDE.md"],
  "a CLAUDE.md with only blank lines": [{ "AGENTS.md": "a", "CLAUDE.md": "  \n\n" }, "AGENTS.md"],
  "a CLAUDE.md with only a comment": [{ "AGENTS.md": "a", "CLAUDE.md": "<!-- nothing yet -->\n" }, "AGENTS.md"],
  "started in a package": [{ "AGENTS.md": "a", "pkg/x.txt": "" }, "AGENTS.md", "pkg"],
  "a package with its own CLAUDE.md": [{ "AGENTS.md": "a", "pkg/CLAUDE.md": "c" }, "pkg/CLAUDE.md", "pkg"],
  "AGENTS.md above the project": [{ "../AGENTS.md": "a" }, "../AGENTS.md"],
  "the user's own ~/.claude/CLAUDE.md": [{ "AGENTS.md": "a", "../../.claude/CLAUDE.md": "u" }, "AGENTS.md"],
  "only the user's own ~/.claude/CLAUDE.md": [{ "../../.claude/CLAUDE.md": "u" }, undefined],
  // In these two, Claude Code skips AGENTS.md, but only for this user: everyone
  // else who has the project still gets it.
  "CLAUDE.md in the home folder": [{ "AGENTS.md": "a", "../../CLAUDE.md": "h" }, "AGENTS.md"],
  "CLAUDE.local.md": [{ "AGENTS.md": "a", "CLAUDE.local.md": "l" }, "AGENTS.md"],
};

afterEach(() => {
  vi.unstubAllEnvs();
});

function setup(files: Record<string, string>): string {
  const home = join(realpathSync(mkdtempSync(join(tmpdir(), "cc-kit-instructions-"))), "home");
  const project = join(home, "code", "p");
  mkdirSync(project, { recursive: true });
  writeFiles(project, files);
  vi.stubEnv("HOME", home);
  vi.stubEnv("CLAUDE_CONFIG_DIR", "");
  return project;
}

describe("findInstructions (F25)", () => {
  it.each(Object.entries(cases))("%s", (_name, [files, expected, cwd = ""]) => {
    const project = setup(files);
    const found = findInstructions(join(project, cwd));
    expect(found && relative(project, found).split(sep).join("/")).toBe(expected);
  });

  it.skipIf(process.platform === "win32")("takes a CLAUDE.md that is a link to AGENTS.md for a CLAUDE.md", () => {
    const project = setup({ "AGENTS.md": "a" });
    symlinkSync("AGENTS.md", join(project, "CLAUDE.md"));
    expect(findInstructions(project)).toBe(join(project, "CLAUDE.md"));
  });
});
