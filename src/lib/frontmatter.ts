import { type Document, isMap, parseDocument } from "yaml";
import { errorMessage } from "./fs.js";
import { printable } from "./text.js";
import type { FrontmatterIssue, ParsedSkillMarkdown, Severity, SkillFrontmatter } from "./types.js";

/** Frontmatter that ends at a line holding nothing but `---`, as YAML tools read it. */
const FRONTMATTER_RE = /^\uFEFF?---[ \t]*\r?\n(?:([\s\S]*?)\r?\n)??---[ \t]*(?:\r?\n|$)/;
const OPENING_RE = /^\uFEFF?---[^\S\n]*\n/;

export const NAME_PATTERN = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
export const NAME_MAX_LENGTH = 64;
export const DESCRIPTION_MAX_LENGTH = 1024;
export const COMPATIBILITY_MAX_LENGTH = 500;

interface FrontmatterBlock {
  raw: string;
  body: string;
}

export function extractFrontmatterBlock(content: string): FrontmatterBlock | null {
  const match = FRONTMATTER_RE.exec(content);
  return match ? { raw: match[1] ?? "", body: content.slice(match[0].length) } : null;
}

/**
 * The frontmatter as Claude Code finds it: up to the first `---` after the
 * opening line, even in the middle of a line.
 */
export function extractClaudeFrontmatter(content: string): FrontmatterBlock | null {
  const opening = OPENING_RE.exec(content);
  if (!opening) {
    return null;
  }
  const start = opening[0].length;
  const end = content.indexOf("---", start);
  return end === -1 ? null : { raw: content.slice(start, end), body: content.slice(end + 3) };
}

export function parseSkillMarkdown(content: string): ParsedSkillMarkdown {
  const extracted = extractFrontmatterBlock(content);
  if (!extracted) {
    throw new FrontmatterParseError(
      "SKILL.md must start with YAML frontmatter delimited by --- lines",
      "missing-frontmatter",
    );
  }
  return {
    frontmatter: toFrontmatter(parseYaml(extracted.raw)),
    body: extracted.body,
    rawFrontmatter: extracted.raw,
  };
}

function toFrontmatter(value: unknown): SkillFrontmatter {
  if (value == null) {
    throw new FrontmatterParseError("YAML frontmatter is empty", "empty-frontmatter");
  }
  if (typeof value !== "object" || Array.isArray(value)) {
    throw new FrontmatterParseError(
      "YAML frontmatter must be a mapping of keys to values",
      "frontmatter-not-mapping",
    );
  }
  return value as SkillFrontmatter;
}

/** Like `parse` from yaml, but never prints warnings, which would quote the file. */
function parseYaml(raw: string, options: { uniqueKeys?: boolean } = {}): unknown {
  let doc: Document.Parsed;
  try {
    doc = parseDocument(raw, { logLevel: "error", merge: true, ...options });
    const [problem] = doc.errors;
    if (problem) {
      throw problem;
    }
    return doc.toJS();
  } catch (error) {
    // Later lines of the message quote the file around the error.
    const [summary = ""] = errorMessage(error).split("\n");
    throw new FrontmatterParseError(`Invalid YAML frontmatter: ${printable(summary.replace(/:$/, ""))}`, "invalid-yaml");
  }
}

/**
 * Parse as tolerantly as Claude Code 2.1 does. It accepts duplicate keys (the
 * last one wins) and tabs in nested values. When that is not enough, it tries
 * again with the special characters of top-level `key: value` lines quoted.
 * Values that start with a quotation mark or continue on the next line are not
 * repaired, and then no field is read at all, not even `description`.
 */
function parseLikeClaude(raw: string): unknown {
  const text = raw.replace(/\r\n?/g, "\n").replace(/^[ \t]+/gm, (indent) => indent.replace(/\t/g, "  "));
  try {
    return parseYaml(text, { uniqueKeys: false });
  } catch {
    return parseYaml(text.split("\n").map(quoteSpecialValue).join("\n"), { uniqueKeys: false });
  }
}

function quoteSpecialValue(line: string): string {
  const [, key, value] = /^([A-Za-z_-]+):\s+(.+)$/.exec(line) ?? [];
  if (!key || !value || /^(["']).*\1$/.test(value) || !/[{}[\]*&#!|>%@`]|: /.test(value)) {
    return line;
  }
  return `${key}: ${JSON.stringify(value)}`;
}

/** One way to read the frontmatter of a file. */
export interface FrontmatterReading {
  frontmatter: SkillFrontmatter;
  raw: string;
}

/**
 * Every reading of the frontmatter that Claude Code or a strict YAML tool can
 * come to. They differ for broken YAML, duplicate keys, and a `---` inside a
 * value; a review has to show what any of them would act on.
 */
export function readFrontmatter(content: string): { readings: FrontmatterReading[]; blocks: FrontmatterBlock[] } {
  const blocks = [extractClaudeFrontmatter(content), extractFrontmatterBlock(content)].filter(
    (block, index, all) => block !== null && all.findIndex((other) => other?.raw === block.raw) === index,
  ) as FrontmatterBlock[];
  const readings: FrontmatterReading[] = [];
  for (const { raw } of blocks) {
    for (const parse of [parseLikeClaude, parseYaml]) {
      try {
        readings.push({ frontmatter: toFrontmatter(parse(raw)), raw });
      } catch {
        // Not readable this way.
      }
    }
  }
  return { readings, blocks };
}

export class FrontmatterParseError extends Error {
  readonly code: string;

  constructor(message: string, code: string) {
    super(message);
    this.name = "FrontmatterParseError";
    this.code = code;
  }
}

function asNonEmptyString(value: unknown): string | undefined {
  if (typeof value !== "string") {
    return undefined;
  }
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

/**
 * Check frontmatter against the Agent Skills spec. All of these are warnings:
 * Claude Code loads the skill anyway, uses the folder name for a missing or
 * different `name`, and the first line of text for a missing `description`.
 */
export function validateFrontmatter(
  frontmatter: SkillFrontmatter,
  directoryName?: string,
): FrontmatterIssue[] {
  const issues: FrontmatterIssue[] = [];
  const warn = (code: string, message: string): void => {
    issues.push({ severity: "warning", code, message });
  };

  const name = asNonEmptyString(frontmatter.name);
  if (frontmatter.name == null || frontmatter.name === "") {
    warn("missing-name", "frontmatter is missing required field `name`");
  } else if (typeof frontmatter.name !== "string") {
    warn("invalid-name-type", "`name` must be a string");
  } else if (!name) {
    warn("empty-name", "`name` must be a non-empty string");
  } else {
    if (name.length > NAME_MAX_LENGTH) {
      warn("name-too-long", `\`name\` must be at most ${NAME_MAX_LENGTH} characters (got ${name.length})`);
    }
    if (!NAME_PATTERN.test(name)) {
      warn(
        "invalid-name",
        "`name` must be lowercase letters, numbers, and single hyphens (no leading, trailing, or consecutive hyphens)",
      );
    }
    if (directoryName && name !== directoryName) {
      warn(
        "name-mismatch",
        `\`name\` (${printable(name)}) must match the parent directory name (${printable(directoryName)})`,
      );
    }
  }

  const description = asNonEmptyString(frontmatter.description);
  if (frontmatter.description == null || frontmatter.description === "") {
    warn("missing-description", "frontmatter is missing required field `description`");
  } else if (typeof frontmatter.description !== "string") {
    warn("invalid-description-type", "`description` must be a string");
  } else if (!description) {
    warn("empty-description", "`description` must be a non-empty string");
  } else if (description.length > DESCRIPTION_MAX_LENGTH) {
    warn(
      "description-too-long",
      `\`description\` must be at most ${DESCRIPTION_MAX_LENGTH} characters (got ${description.length})`,
    );
  }

  if (frontmatter.compatibility != null) {
    if (typeof frontmatter.compatibility !== "string") {
      warn("invalid-compatibility-type", "`compatibility` must be a string");
    } else if (frontmatter.compatibility.length > COMPATIBILITY_MAX_LENGTH) {
      warn("compatibility-too-long", `\`compatibility\` must be at most ${COMPATIBILITY_MAX_LENGTH} characters`);
    }
  }

  if (
    frontmatter.metadata != null &&
    (typeof frontmatter.metadata !== "object" || Array.isArray(frontmatter.metadata))
  ) {
    warn("invalid-metadata-type", "`metadata` must be a mapping of string keys to values");
  }

  return issues;
}

/**
 * Check a whole SKILL.md. `error` means that Claude Code ignores fields the
 * author wrote; everything else that breaks the spec is a `warning`.
 */
export function validateSkillMarkdown(
  content: string,
  directoryName?: string,
): { parsed?: ParsedSkillMarkdown; issues: FrontmatterIssue[] } {
  const issues: FrontmatterIssue[] = [];
  const report = (severity: Severity, code: string, message: string): void => {
    issues.push({ severity, code, message });
  };
  if (content.charCodeAt(0) === 0xfeff) {
    report(
      "warning",
      "byte-order-mark",
      "SKILL.md starts with a byte order mark (BOM), which some tools cannot read; save it as UTF-8 without BOM",
    );
  }

  const block = extractClaudeFrontmatter(content);
  if (!block) {
    if (/^\s*---/.test(content)) {
      report(
        "error",
        "unclosed-frontmatter",
        "frontmatter not found although SKILL.md has a ---: the first line must be exactly ---, and a second --- must close the block. Claude Code ignores every field in it",
      );
    } else {
      report("warning", "missing-frontmatter", "SKILL.md must start with YAML frontmatter delimited by --- lines");
    }
    return { issues };
  }

  const asWritten = extractFrontmatterBlock(content);
  if (asWritten && asWritten.raw.length > block.raw.length) {
    report(
      "error",
      "early-frontmatter-end",
      "a --- inside the frontmatter ends it there for Claude Code, which ignores every field after it",
    );
  }

  let frontmatter: SkillFrontmatter;
  try {
    frontmatter = toFrontmatter(parseYaml(block.raw));
  } catch (error) {
    if (!(error instanceof FrontmatterParseError)) {
      throw error;
    }
    if (error.code === "empty-frontmatter") {
      report("warning", error.code, error.message);
      return { issues };
    }
    try {
      frontmatter = toFrontmatter(parseLikeClaude(block.raw));
      report("warning", error.code, `${error.message}. Claude Code can still read it; other tools may not`);
    } catch {
      report("error", error.code, `${error.message}. Claude Code ignores every field in it, including \`description\``);
      return { issues };
    }
  }
  issues.push(...validateFrontmatter(frontmatter, directoryName));
  return { parsed: { frontmatter, body: block.body, rawFrontmatter: block.raw }, issues };
}

/**
 * Return `content` with the frontmatter `name` set to `name`, a name that
 * follows the spec, keeping the rest of the file as is. Returns undefined when
 * there is no frontmatter or it is not a mapping.
 */
export function setFrontmatterName(content: string, name: string): string | undefined {
  const extracted = extractFrontmatterBlock(content) ?? extractClaudeFrontmatter(content);
  if (!extracted) {
    return undefined;
  }
  const eol = content.includes("\r\n") ? "\r\n" : "\n";
  const doc = parseDocument(extracted.raw, { logLevel: "error" });
  let yaml: string;
  if (doc.errors.length > 0) {
    // Broken YAML cannot be written back; replace the line, or add one.
    const line = `name: ${JSON.stringify(name)}`;
    const current = /^name[^\S\n]*:.*$/gm;
    const isNamed = extracted.raw.search(current) !== -1;
    yaml = `${isNamed ? extracted.raw.replace(current, line) : `${line}${eol}${extracted.raw}`}${eol}`;
  } else if (!isMap(doc.contents)) {
    return undefined;
  } else if (doc.get("name") === name) {
    return content;
  } else {
    doc.set("name", name);
    yaml = doc.toString({ lineWidth: 0 }).replace(/\r?\n/g, eol);
  }
  const bom = content.startsWith("\uFEFF") ? "\uFEFF" : "";
  return `${bom}---${eol}${yaml}---${eol}${extracted.body}`;
}
