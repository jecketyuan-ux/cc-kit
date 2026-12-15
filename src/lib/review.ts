import { closeSync, openSync, readdirSync, readFileSync, readlinkSync, readSync, statSync } from "node:fs";
import { extname, isAbsolute, join } from "node:path";
import { displayPath } from "./fs.js";
import { parseSkillMarkdown } from "./frontmatter.js";
import { SKILL_FILENAME } from "./paths.js";

const SCRIPT_EXTENSIONS = new Set([
  ".sh",
  ".bash",
  ".zsh",
  ".fish",
  ".ps1",
  ".psm1",
  ".py",
  ".js",
  ".mjs",
  ".cjs",
  ".ts",
  ".mts",
  ".cts",
  ".rb",
  ".pl",
  ".php",
  ".lua",
  ".bat",
  ".cmd",
  ".vbs",
  ".exe",
  ".dll",
  ".so",
  ".dylib",
]);

export interface SkillScan {
  files: number;
  /** Files that look runnable: known script/binary extension or a `#!` line. */
  scripts: string[];
  /** Other files with an executable bit (POSIX only). */
  executables: string[];
  symlinks: { path: string; target: string }[];
  /** Entries of frontmatter `allowed-tools` (tools Claude may use without asking). */
  allowedTools: string[];
  /** One line per handler declared in frontmatter `hooks`. */
  hooks: string[];
}

export interface SkillReview extends SkillScan {
  name: string;
  dest: string;
  /** An existing skill at `dest` will be replaced (`--force`). */
  replaces: boolean;
}

export interface InstallOrigin {
  kind: "local" | "pack" | "git";
  /** The argument as given to `skill add`. */
  input: string;
  path?: string;
  url?: string;
  ref?: string;
  subpath?: string;
  commit?: string;
}

export interface InstallReview {
  origin: InstallOrigin;
  skills: SkillReview[];
}

export function hasFindings(scan: SkillScan): boolean {
  return (
    scan.scripts.length > 0 || scan.executables.length > 0 || scan.allowedTools.length > 0 || scan.hooks.length > 0
  );
}

/** Inspect a skill directory without following symlinks. */
export function scanSkill(dir: string): SkillScan {
  const scan: SkillScan = { files: 0, scripts: [], executables: [], symlinks: [], allowedTools: [], hooks: [] };
  const checkExecBit = process.platform !== "win32";

  const walk = (abs: string, rel: string): void => {
    const entries = readdirSync(abs, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name));
    for (const entry of entries) {
      const childAbs = join(abs, entry.name);
      const childRel = rel ? `${rel}/${entry.name}` : entry.name;
      if (entry.isSymbolicLink()) {
        scan.symlinks.push({ path: childRel, target: readlinkSync(childAbs) });
      } else if (entry.isDirectory()) {
        walk(childAbs, childRel);
      } else if (entry.isFile()) {
        scan.files += 1;
        if (SCRIPT_EXTENSIONS.has(extname(entry.name).toLowerCase()) || startsWithShebang(childAbs)) {
          scan.scripts.push(childRel);
        } else if (checkExecBit && (statSync(childAbs).mode & 0o111) !== 0) {
          scan.executables.push(childRel);
        }
      }
    }
  };
  walk(dir, "");

  try {
    const { frontmatter } = parseSkillMarkdown(readFileSync(join(dir, SKILL_FILENAME), "utf8"));
    scan.allowedTools = parseAllowedTools(frontmatter["allowed-tools"]);
    scan.hooks = summarizeHooks(frontmatter.hooks);
  } catch {
    // Invalid frontmatter is reported by validation, not here.
  }
  return scan;
}

function startsWithShebang(path: string): boolean {
  const buffer = Buffer.alloc(2);
  let fd: number | undefined;
  try {
    fd = openSync(path, "r");
    return readSync(fd, buffer, 0, 2, 0) === 2 && buffer.toString("latin1") === "#!";
  } catch {
    return false;
  } finally {
    if (fd !== undefined) {
      closeSync(fd);
    }
  }
}

/** Accepts a YAML list or a comma/space separated string; keeps `Bash(git log:*)` intact. */
export function parseAllowedTools(value: unknown): string[] {
  if (value == null) {
    return [];
  }
  if (Array.isArray(value)) {
    return value.map((item) => String(item).trim()).filter(Boolean);
  }
  if (typeof value !== "string") {
    return [JSON.stringify(value)];
  }
  const tools: string[] = [];
  let depth = 0;
  let current = "";
  for (const ch of value) {
    if (ch === "(") {
      depth += 1;
    } else if (ch === ")") {
      depth = Math.max(0, depth - 1);
    }
    if (depth === 0 && (ch === "," || /\s/.test(ch))) {
      if (current.trim()) {
        tools.push(current.trim());
      }
      current = "";
    } else {
      current += ch;
    }
  }
  if (current.trim()) {
    tools.push(current.trim());
  }
  return tools;
}

export function summarizeHooks(value: unknown): string[] {
  if (value == null) {
    return [];
  }
  if (typeof value !== "object" || Array.isArray(value)) {
    return [`unrecognized hooks value: ${truncate(JSON.stringify(value))}`];
  }
  const lines: string[] = [];
  for (const [event, groups] of Object.entries(value as Record<string, unknown>)) {
    if (!Array.isArray(groups)) {
      lines.push(`${event}: ${truncate(JSON.stringify(groups))}`);
      continue;
    }
    for (const group of groups) {
      const record = (group ?? {}) as Record<string, unknown>;
      const matcher = typeof record.matcher === "string" && record.matcher ? ` [${record.matcher}]` : "";
      const handlers = Array.isArray(record.hooks) ? record.hooks : [group];
      for (const handler of handlers) {
        lines.push(`${event}${matcher}: ${describeHandler(handler)}`);
      }
    }
  }
  return lines;
}

function describeHandler(handler: unknown): string {
  if (handler == null || typeof handler !== "object") {
    return truncate(JSON.stringify(handler));
  }
  const record = handler as Record<string, unknown>;
  const type = typeof record.type === "string" ? record.type : "handler";
  const detail = [record.command, record.url, record.tool, record.name, record.prompt].find(
    (field) => typeof field === "string",
  );
  return detail === undefined ? truncate(JSON.stringify(record)) : `${type} ${truncate(String(detail))}`;
}

function truncate(text: string, max = 120): string {
  const single = text.replace(/\s+/g, " ").trim();
  return single.length > max ? `${single.slice(0, max - 1)}…` : single;
}

export function describeOrigin(origin: InstallOrigin): string {
  if (origin.kind === "git") {
    const parts = [origin.url ?? origin.input];
    if (origin.subpath) {
      parts.push(`path ${origin.subpath}`);
    }
    if (origin.ref) {
      parts.push(`ref ${origin.ref}`);
    }
    if (origin.commit) {
      parts.push(`commit ${origin.commit.slice(0, 12)}`);
    }
    return parts.join(", ");
  }
  if (origin.kind === "pack") {
    return `cc-kit starter pack (${origin.path ? displayPath(origin.path) : origin.input})`;
  }
  if (!origin.path) {
    return origin.input;
  }
  const shown = displayPath(origin.path);
  return isAbsolute(shown) || shown.startsWith("~") ? shown : `./${shown}`;
}

const MAX_LISTED = 10;

function listSome(items: string[]): string {
  if (items.length <= MAX_LISTED) {
    return items.join(", ");
  }
  return `${items.slice(0, MAX_LISTED).join(", ")}, … and ${items.length - MAX_LISTED} more`;
}

/** Human-readable review shown before confirmation. */
export function formatReview(review: InstallReview, cwd: string = process.cwd()): string {
  const count = review.skills.length;
  const lines = [`Review: ${count} skill${count === 1 ? "" : "s"} from ${describeOrigin(review.origin)}`];
  for (const skill of review.skills) {
    lines.push(`  ${skill.name} → ${displayPath(skill.dest, cwd)}${skill.replaces ? " (replaces existing)" : ""}`);
    lines.push(`      ${skill.files} file${skill.files === 1 ? "" : "s"}`);
    if (skill.scripts.length > 0) {
      lines.push(`    ! scripts: ${listSome(skill.scripts)}`);
    }
    if (skill.executables.length > 0) {
      lines.push(`    ! executable files: ${listSome(skill.executables)}`);
    }
    if (skill.allowedTools.length > 0) {
      lines.push(`    ! allowed-tools (used without asking): ${skill.allowedTools.join(", ")}`);
    }
    for (const hook of skill.hooks) {
      lines.push(`    ! hook: ${hook}`);
    }
    for (const link of skill.symlinks.slice(0, MAX_LISTED)) {
      lines.push(`      symlink: ${link.path} → ${link.target}`);
    }
    if (skill.symlinks.length > MAX_LISTED) {
      lines.push(`      … and ${skill.symlinks.length - MAX_LISTED} more symlinks`);
    }
  }
  lines.push(
    "",
    "Skills act with your permissions: scripts and hooks run code, and allowed-tools skip Claude Code's permission prompts.",
    "Install only from sources you trust.",
  );
  return lines.join("\n");
}
