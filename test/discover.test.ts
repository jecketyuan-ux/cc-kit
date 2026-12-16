import { mkdirSync, mkdtempSync, realpathSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative, sep } from "node:path";
import { describe, expect, it } from "vitest";
import { findSkillsInTree } from "../src/lib/discover.js";
import { writeFiles } from "./e2e/helpers.js";

const isWindows = process.platform === "win32";

/** A folder with a SKILL.md at each path. The text after ` = ` is its content; by default it is unique. */
function tree(skills: string[]): string {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "cc-kit-discover-")));
  for (const entry of skills) {
    const [path = "", content = path] = entry.split(" = ");
    writeFiles(root, { [join(path, "SKILL.md")]: content });
  }
  return root;
}

function find(root: string, options?: Parameters<typeof findSkillsInTree>[1]) {
  const { dirs, duplicates } = findSkillsInTree(root, options);
  const shown = (dir: string): string => relative(root, dir).split(sep).join("/") || ".";
  return {
    found: dirs.map(shown),
    duplicates: duplicates.map(({ dir, usedInstead }) => `${shown(dir)} < ${shown(usedInstead)}`),
  };
}

/**
 * Where popular repositories keep their skills (December 2026), cut down to a
 * few folders each: `[folders with a SKILL.md, skills to find, duplicates to report]`.
 */
const layouts: Record<string, [string[], string[], string[]?]> = {
  "anthropics/skills": [
    ["skills/algorithmic-art", "skills/brand-guidelines", "template"],
    ["skills/algorithmic-art", "skills/brand-guidelines", "template"],
  ],
  "wshobson/agents": [
    ["plugins/python-development/skills/async-python-patterns", "plugins/ui-design/skills/design-system-patterns"],
    ["plugins/python-development/skills/async-python-patterns", "plugins/ui-design/skills/design-system-patterns"],
  ],
  "ComposioHQ/awesome-claude-skills": [
    ["artifacts-builder", "document-skills/docx", "composio-skills/gmail-automation"],
    ["artifacts-builder", "composio-skills/gmail-automation", "document-skills/docx"],
  ],
  "shanraisshan/claude-code-best-practice": [
    [
      ".claude/skills/agent-browser",
      ".claude/skills/presentation/presentation-styling",
      "agent-teams/.claude/skills/time-fetcher",
    ],
    [
      ".claude/skills/agent-browser",
      ".claude/skills/presentation/presentation-styling",
      "agent-teams/.claude/skills/time-fetcher",
    ],
  ],
  // A skill may hold other skills as examples or parts.
  "github/awesome-copilot": [
    ["skills/qdrant-scaling", "skills/qdrant-scaling/minimize-latency", ".github/skills/make-skill"],
    [".github/skills/make-skill", "skills/qdrant-scaling"],
  ],
  // A skill at the root is the whole source.
  "blader/humanizer": [[". = same", "skills/humanizer = same"], ["."]],
  "virgiliojr94/book-to-skill": [[".", "docs/articles/fixtures/fidelity-gate/skill"], ["."]],
  // Broken and malicious samples for tests.
  "NVIDIA/SkillSpector": [
    ["skills/skill-inspector", "tests/fixtures/malicious_skill", "tests/fixtures/e2_shell_env_harvest"],
    ["skills/skill-inspector"],
  ],
  "yusufkaraaslan/Skill_Seekers": [
    ["skills/skill-seekers", "distribution/claude-plugin/skills/skill-builder", "tests/golden/react/react"],
    ["distribution/claude-plugin/skills/skill-builder", "skills/skill-seekers"],
  ],
  // The same skill for several agents.
  "DietrichGebert/ponytail": [
    ["skills/ponytail", "skills/ponytail-audit", ".openclaw/skills/ponytail", ".openclaw/skills/ponytail-audit"],
    ["skills/ponytail", "skills/ponytail-audit"],
  ],
  "OthmanAdi/planning-with-files": [
    [
      ".agents/skills/planning-with-files",
      ".codex/skills/planning-with-files",
      ".gemini/skills/planning-with-files",
      "skills/i18n/planning-with-files-de",
      "skills/planning-with-files",
    ],
    ["skills/i18n/planning-with-files-de", "skills/planning-with-files"],
  ],
  "alibaba/open-code-review": [
    [
      "plugins/open-code-review/codex/skills/open-code-review = same",
      "plugins/open-code-review/skills/open-code-review = same",
      "skills/open-code-review = same",
    ],
    ["skills/open-code-review"],
  ],
  "wanshuiyin/Auto-claude-code-research-in-sleep": [
    ["skills/novelty-check", "skills/skills-codex/novelty-check", "skills/skills-codex-gemini-review/novelty-check"],
    ["skills/novelty-check"],
    [
      "skills/skills-codex-gemini-review/novelty-check < skills/novelty-check",
      "skills/skills-codex/novelty-check < skills/novelty-check",
    ],
  ],
  // Not a real one: no copy in a plain folder, so the one for Claude Code wins.
  "a repository with hidden folders only": [
    [".agents/skills/a", ".claude/skills/a", ".cursor/skills/a", ".cursor/skills/only-cursor"],
    [".claude/skills/a", ".cursor/skills/only-cursor"],
  ],
};

describe("findSkillsInTree", () => {
  it.each(Object.entries(layouts))("finds the skills of %s (F26)", (_name, [skills, found, duplicates = []]) => {
    expect(find(tree(skills))).toEqual({ found, duplicates });
  });

  it("searches 6 levels below the source", () => {
    const root = tree(["1/2/3/4/5/six", "1/2/3/4/5/6/seven"]);
    expect(find(root).found).toEqual(["1/2/3/4/5/six"]);
    expect(find(join(root, "1")).found).toEqual(["2/3/4/5/6/seven", "2/3/4/5/six"]);
  });

  it.each(["test", "Tests", "__tests__", "fixtures", "__fixtures__", "testdata", "node_modules", "site-packages", "__pycache__", ".git"])(
    "passes over %s/, unless it is the source",
    (folder) => {
      const root = tree([`${folder}/skills/sample`, "real"]);
      expect(find(root).found).toEqual(["real"]);
      expect(find(join(root, folder)).found).toEqual(["skills/sample"]);
    },
  );

  it("treats names that differ only in case or Unicode form as the same", () => {
    const root = tree(["a/café", "b/café", "b/CAFÉ"]);
    const { found, duplicates } = find(root);
    expect(found).toEqual(["a/café"]);
    // On a file system that ignores case or form, the two in b/ are one folder.
    expect(duplicates.length).toBeGreaterThan(0);
  });

  it("leaves out the folder that is installed into", () => {
    const root = tree([".claude/skills/installed", "skills/new"]);
    expect(find(root, { exclude: join(root, ".claude/skills") }).found).toEqual(["skills/new"]);
  });

  it("finds nothing in an empty or missing folder", () => {
    const root = tree([]);
    expect(find(root)).toEqual({ found: [], duplicates: [] });
    expect(find(join(root, "missing"))).toEqual({ found: [], duplicates: [] });
  });
});

describe.skipIf(isWindows)("findSkillsInTree and links", () => {
  it("follows links, each folder once, and survives loops", () => {
    const root = tree(["skills/a", "elsewhere/b"]);
    symlinkSync(root, join(root, "skills/loop"), "dir");
    symlinkSync(join(root, "elsewhere"), join(root, "skills/linked"), "dir");
    symlinkSync("missing", join(root, "skills/dangling"));
    expect(find(root)).toEqual({ found: ["elsewhere/b", "skills/a"], duplicates: [] });
    expect(find(join(root, "skills")).found).toEqual(["a", "linked/b"]);
  });

  it("uses the real folder rather than a link to it", () => {
    const root = tree(["skills/a"]);
    mkdirSync(join(root, ".claude/skills"), { recursive: true });
    symlinkSync("../../skills/a", join(root, ".claude/skills/a"), "dir");
    expect(find(root, { checkoutRoot: root })).toEqual({ found: ["skills/a"], duplicates: [] });
  });

  it("does not leave a checkout", () => {
    const outside = tree(["deep/outside"]);
    const root = tree(["skills/a"]);
    symlinkSync(outside, join(root, "out"), "dir");
    expect(find(root, { checkoutRoot: root }).found).toEqual(["skills/a"]);
    expect(find(root).found).toEqual(["out/deep/outside", "skills/a"]);

    symlinkSync(join(outside, "deep/outside"), join(root, "skills/b"), "dir");
    expect(() => find(root, { checkoutRoot: root })).toThrow(
      'Skill folder "skills/b" is a link that resolves outside the repository',
    );
  });
});
