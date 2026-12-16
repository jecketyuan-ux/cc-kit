import { describe, expect, it } from "vitest";
import {
  FrontmatterParseError,
  parseSkillMarkdown,
  setFrontmatterName,
  validateFrontmatter,
  validateSkillMarkdown,
} from "../src/lib/frontmatter.js";

const VALID = `---
name: pr-review
description: Review a pull request against a checklist. Use when reviewing diffs.
---

# Body
`;

describe("parseSkillMarkdown", () => {
  it("parses YAML frontmatter and body", () => {
    const parsed = parseSkillMarkdown(VALID);
    expect(parsed.frontmatter.name).toBe("pr-review");
    expect(parsed.frontmatter.description).toContain("Review a pull request");
    expect(parsed.body).toContain("# Body");
  });

  it("rejects files without opening ---", () => {
    expect(() => parseSkillMarkdown("# just markdown\n")).toThrow(FrontmatterParseError);
  });

  it("rejects invalid YAML", () => {
    expect(() =>
      parseSkillMarkdown("---\nname: [unterminated\n---\n"),
    ).toThrow(FrontmatterParseError);
  });

  it("rejects empty frontmatter", () => {
    expect(() => parseSkillMarkdown("---\n---\nbody\n")).toThrow(/empty/i);
  });
});

describe("validateFrontmatter", () => {
  it("accepts a spec-compliant name and description", () => {
    expect(
      validateFrontmatter({ name: "pr-review", description: "Review PRs. Use when reviewing." }, "pr-review"),
    ).toEqual([]);
  });

  it("requires name and description", () => {
    const issues = validateFrontmatter({});
    expect(issues.map((i) => i.code)).toEqual(
      expect.arrayContaining(["missing-name", "missing-description"]),
    );
  });

  it("rejects uppercase and consecutive hyphens", () => {
    const issues = validateFrontmatter({
      name: "PR--Review",
      description: "ok description for testing name rules",
    });
    expect(issues.some((i) => i.code === "invalid-name")).toBe(true);
  });

  it("rejects a name that does not match the directory", () => {
    const issues = validateFrontmatter(
      { name: "pr-review", description: "Review PRs. Use when reviewing diffs." },
      "other-name",
    );
    expect(issues.some((i) => i.code === "name-mismatch")).toBe(true);
  });

  it("rejects a description over 1024 characters", () => {
    const issues = validateFrontmatter({
      name: "ok-name",
      description: "x".repeat(1025),
    });
    expect(issues.some((i) => i.code === "description-too-long")).toBe(true);
  });

  it("rejects a name over 64 characters", () => {
    const issues = validateFrontmatter({
      name: "a".repeat(65),
      description: "short description that is valid",
    });
    expect(issues.some((i) => i.code === "name-too-long")).toBe(true);
  });
});

describe("validateSkillMarkdown", () => {
  it("returns no issues for a valid skill file", () => {
    const { issues } = validateSkillMarkdown(VALID, "pr-review");
    expect(issues).toEqual([]);
  });

  it("surfaces parse errors as issues instead of throwing", () => {
    const { issues, parsed } = validateSkillMarkdown("no frontmatter here");
    expect(parsed).toBeUndefined();
    expect(issues[0]?.code).toBe("missing-frontmatter");
  });
});

describe("setFrontmatterName", () => {
  it("changes only the name and keeps comments, other fields and the body", () => {
    const source = "---\n# pinned upstream\nname: old-name # inline\ndescription: Keep me.\nlicense: MIT\n---\n\n# Body\n";
    const updated = setFrontmatterName(source, "new-name");
    expect(updated).toBe("---\n# pinned upstream\nname: new-name # inline\ndescription: Keep me.\nlicense: MIT\n---\n\n# Body\n");
  });

  it("adds a missing name and keeps CRLF line endings", () => {
    const updated = setFrontmatterName("---\r\ndescription: x\r\n---\r\nbody\r\n", "added");
    expect(updated).toBe("---\r\ndescription: x\r\nname: added\r\n---\r\nbody\r\n");
  });

  it("returns undefined when there is no usable frontmatter", () => {
    expect(setFrontmatterName("# no frontmatter\n", "x")).toBeUndefined();
    expect(setFrontmatterName("---\n- a\n- b\n---\n", "x")).toBeUndefined();
  });

  it("works on broken YAML and keeps a byte order mark", () => {
    expect(setFrontmatterName("---\nname: [old\ndescription: a: b\n---\nbody\n", "new")).toBe(
      '---\nname: "new"\ndescription: a: b\n---\nbody\n',
    );
    expect(setFrontmatterName("---\r\ndescription: a: b\r\n---\r\nbody\r\n", "new")).toBe(
      '---\r\nname: "new"\r\ndescription: a: b\r\n---\r\nbody\r\n',
    );
    expect(setFrontmatterName("\uFEFF---\nname: old\n---\nbody\n", "new")).toBe("\uFEFF---\nname: new\n---\nbody\n");
  });

  it("leaves the text alone when the name already matches", () => {
    expect(setFrontmatterName(VALID, "pr-review")).toBe(VALID);
    const broken = '---\nname: "x"\ndescription: a: b\n---\nbody\n';
    expect(setFrontmatterName(broken, "x")).toBe(broken);
  });
});

describe("severity", () => {
  const codes = (content: string, name = "x"): string[] =>
    validateSkillMarkdown(content, name).issues.map((issue) => `${issue.severity} ${issue.code}`);

  it("warns about a byte order mark and still reads the fields", () => {
    const { issues, parsed } = validateSkillMarkdown(`\uFEFF${VALID}`, "pr-review");
    expect(issues).toEqual([expect.objectContaining({ severity: "warning", code: "byte-order-mark" })]);
    expect(issues[0]?.message).toContain("without BOM");
    expect(parsed?.frontmatter.name).toBe("pr-review");
  });

  it("only warns about what Claude Code accepts", () => {
    expect(codes("# no frontmatter\n")).toEqual(["warning missing-frontmatter"]);
    expect(codes("---\n---\n# empty\n")).toEqual(["warning empty-frontmatter"]);
    expect(codes(`---\nname: Other Name\ndescription: ${"d".repeat(2000)}\n---\n`)).toEqual([
      "warning invalid-name",
      "warning name-mismatch",
      "warning description-too-long",
    ]);
  });

  it("warns about YAML that Claude Code repairs", () => {
    const { issues, parsed } = validateSkillMarkdown("---\nname: x\ndescription: Use when: asked\n---\n", "x");
    expect(issues.map((issue) => issue.code)).toEqual(["invalid-yaml"]);
    expect(issues[0]).toMatchObject({ severity: "warning", message: expect.stringContaining("Claude Code can still read it") });
    expect(parsed?.frontmatter.description).toBe("Use when: asked");
  });

  it.each([
    ["---\nname: x\ndescription: Use when: asked\n  for it\n---\n", "invalid-yaml"],
    ['---\nname: x\ndescription: "Review" a pull request\n---\n', "invalid-yaml"],
    ["---\n- name: x\n---\n", "frontmatter-not-mapping"],
    ["---\nname: x\ndescription: d\n\n# Never closed\n", "unclosed-frontmatter"],
    ["\n---\nname: x\ndescription: d\n---\n", "unclosed-frontmatter"],
    ["---\nname: x\ndescription: a --- b\nallowed-tools: Read\n---\n", "early-frontmatter-end"],
  ])("reports an error when Claude Code ignores fields: %j", (content, code) => {
    expect(codes(content)).toContain(`error ${code}`);
  });

  it("keeps text from the file out of YAML messages", () => {
    const { issues } = validateSkillMarkdown("---\nname: \u001b[2J[x\n\tdescription: d\n---\n", "x");
    expect(issues[0]?.code).toBe("invalid-yaml");
    expect(issues[0]?.message).not.toContain("\n");
    expect(issues[0]?.message).not.toContain("\u001b");
  });
});
