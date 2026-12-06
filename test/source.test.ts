import { mkdirSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { parseSkillSource } from "../src/lib/source.js";

function project(): string {
  return mkdtempSync(join(tmpdir(), "cc-kit-source-"));
}

describe("parseSkillSource", () => {
  it("treats ./ and ../ paths as local only, even when they do not exist", () => {
    const cwd = project();
    mkdirSync(join(cwd, "my-skill"));
    expect(parseSkillSource("./my-skill", cwd)).toMatchObject({ kind: "local", path: join(cwd, "my-skill") });
    expect(() => parseSkillSource("./missing", cwd)).toThrow(/does not exist/);
    expect(() => parseSkillSource("../missing/x", cwd)).toThrow(/does not exist/);
  });

  it("prefers an existing dir/subdir over owner/repo shorthand", () => {
    const cwd = project();
    mkdirSync(join(cwd, "tools", "x"), { recursive: true });
    expect(parseSkillSource("tools/x", cwd)).toMatchObject({ kind: "local", path: join(cwd, "tools", "x") });
    expect(parseSkillSource("tools/y", cwd)).toMatchObject({ kind: "git", url: "https://github.com/tools/y.git" });
  });

  it("resolves bare names to starter pack skills and lists them when unknown", () => {
    expect(parseSkillSource("pr-review", project())).toMatchObject({ kind: "pack", name: "pr-review" });
    expect(() => parseSkillSource("no-such-pack", project())).toThrow(
      /Starter pack: commit-message, pr-review, typescript-hygiene/,
    );
  });

  it.each([
    ["owner/repo", { url: "https://github.com/owner/repo.git", ref: undefined, subpath: undefined, repoName: "repo" }],
    ["owner/repo#skills/x", { ref: undefined, subpath: "skills/x" }],
    ["owner/repo#v1.2:skills/x", { ref: "v1.2", subpath: "skills/x" }],
    ["owner/repo#v1.2:", { ref: "v1.2", subpath: undefined }],
    ["owner/repo#feature/x:skills/x/SKILL.md", { ref: "feature/x", subpath: "skills/x" }],
    ["github:owner/repo#main:skills/x/", { url: "https://github.com/owner/repo.git", ref: "main", subpath: "skills/x" }],
    ["https://github.com/owner/repo", { url: "https://github.com/owner/repo.git", ref: undefined }],
    ["https://github.com/owner/repo.git", { url: "https://github.com/owner/repo.git" }],
    ["https://github.com/owner/repo/tree/main/skills/x", { ref: "main", subpath: "skills/x" }],
    ["https://github.com/owner/repo/tree/main", { ref: "main", subpath: undefined }],
    ["https://github.com/owner/repo/blob/v2/skills/x/SKILL.md?plain=1", { ref: "v2", subpath: "skills/x" }],
    ["https://github.com/owner/repo/tree/main/skills/x#dev:other", { ref: "dev", subpath: "other" }],
    ["git@github.com:owner/repo.git#dev:a/b", { url: "git@github.com:owner/repo.git", ref: "dev", subpath: "a/b" }],
    ["https://gitlab.com/group/repo.git#x", { url: "https://gitlab.com/group/repo.git", subpath: "x" }],
    ["file:///srv/git/team-skills.git", { url: "file:///srv/git/team-skills.git", repoName: "team-skills" }],
  ])("parses %s as git", (input, expected) => {
    expect(parseSkillSource(input, project())).toMatchObject({ kind: "git", ...expected });
  });

  it("rejects refs that look like options, paths that leave the repository, and other GitHub pages", () => {
    const cwd = project();
    expect(() => parseSkillSource("owner/repo#--upload-pack=evil:", cwd)).toThrow(/Invalid git ref/);
    expect(() => parseSkillSource("owner/repo#main:../../etc", cwd)).toThrow(/not allowed/);
    expect(() => parseSkillSource("https://github.com/owner/repo/issues/1", cwd)).toThrow(/Unsupported GitHub URL/);
    expect(() => parseSkillSource("github:just-owner", cwd)).toThrow(/Invalid GitHub source/);
  });

  it("treats Windows-style paths as local", () => {
    const cwd = project();
    expect(() => parseSkillSource("C:\\skills\\x", cwd)).toThrow(/does not exist/);
    expect(() => parseSkillSource("skills\\x", cwd)).toThrow(/does not exist/);
  });

  it("rejects an empty source", () => {
    expect(() => parseSkillSource("  ", project())).toThrow(/must not be empty/);
  });
});
