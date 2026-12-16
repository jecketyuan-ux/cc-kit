import { closeSync, openSync, readdirSync, readFileSync, readlinkSync, readSync, statSync } from "node:fs";
import { extname, join } from "node:path";
import { extractClaudeFrontmatter, readFrontmatter } from "./frontmatter.js";
import { isFile } from "./fs.js";
import { SKILL_FILENAME } from "./paths.js";
import { printable } from "./text.js";

const SCRIPT_EXTENSIONS = new Set(
  (
    ".sh .bash .zsh .fish .ksh .command .ps1 .psm1 .bat .cmd .vbs " +
    ".py .pyw .js .jsx .mjs .cjs .ts .tsx .mts .cts .rb .pl .php .lua .r .go .java .cs .swift"
  ).split(" "),
);

const BINARY_EXTENSIONS = new Set(
  (
    ".exe .com .msi .dll .so .dylib .node .wasm .a .o .pyc .pyo .class .jar .whl .egg " +
    ".zip .tar .gz .tgz .bz2 .xz .zst .7z .rar"
  ).split(" "),
);

/** First bytes (hex) of programs and archives, so that renaming one does not hide it. */
const BINARY_SIGNATURES = [
  "7f454c46", // ELF
  "4d5a", // Windows executable
  "cffaedfe", // Mach-O, 64-bit
  "cefaedfe", // Mach-O, 32-bit
  "cafebabe", // Java class, universal Mach-O
  "0061736d", // WebAssembly
  "03f30d0a", // Python 2.7 bytecode
  "504b0304", // zip, and so .jar, .whl and Office documents
  "1f8b", // gzip
  "425a68", // bzip2
  "fd377a58", // xz
  "28b52ffd", // zstd
  "377abcaf", // 7z
  "52617221", // rar
];
/** Python 3 bytecode: a version number, CR LF, flags. */
const PYTHON_BYTECODE = /^..0[b-f]0d0a0[0-3]000000/;
const SHEBANG = "2321";

const LARGE_FILE_BYTES = 5_000_000;

/** Hidden files that are normal in a repository and do nothing by themselves. */
const COMMON_HIDDEN_FILES = new Set(
  ".editorconfig .gitattributes .gitignore .gitkeep .npmignore .prettierignore .prettierrc .skillignore".split(" "),
);

/** What is in a skill and what it can do. The strings are raw: escape them before printing. */
export interface SkillScan {
  files: number;
  /** Total size of the files. */
  bytes: number;
  /** Commands in the text that Claude Code runs while it loads the skill: !`…` and ```! blocks. */
  inlineCommands: string[];
  /** One entry per handler declared in frontmatter `hooks`. */
  hooks: string[];
  /** Entries of frontmatter `allowed-tools` (tools Claude may use without asking). */
  allowedTools: string[];
  /** Frontmatter that could not be parsed, as written. */
  unreadable: string[];
  /** Files that look runnable: known script extension or a `#!` line. */
  scripts: string[];
  /** Other files with an executable bit (POSIX only). */
  executables: string[];
  /** Programs, bytecode and archives: content that cannot be read as text. */
  binaries: string[];
  /** Files and folders (these with a trailing `/`) that a directory listing hides. */
  hidden: string[];
  /** Files of 5 MB and more. */
  large: { path: string; bytes: number }[];
  symlinks: { path: string; target: string }[];
}

/** Something takes effect without Claude deciding to use it and without a question to the user. */
export function actsUnasked(scan: SkillScan): boolean {
  return [scan.inlineCommands, scan.hooks, scan.allowedTools, scan.unreadable].some((list) => list.length > 0);
}

export function isUnusualHidden(path: string): boolean {
  return !COMMON_HIDDEN_FILES.has(path.slice(path.lastIndexOf("/") + 1));
}

/** Something a user should look at before installing. */
export function hasFindings(scan: SkillScan): boolean {
  return (
    actsUnasked(scan) ||
    [scan.scripts, scan.executables, scan.binaries].some((list) => list.length > 0) ||
    scan.hidden.some(isUnusualHidden)
  );
}

/** Inspect a skill directory without following symlinks. */
export function scanSkill(dir: string): SkillScan {
  const scan: SkillScan = {
    files: 0,
    bytes: 0,
    inlineCommands: [],
    hooks: [],
    allowedTools: [],
    unreadable: [],
    scripts: [],
    executables: [],
    binaries: [],
    hidden: [],
    large: [],
    symlinks: [],
  };

  const scanFile = (abs: string, rel: string): void => {
    const { size, mode } = statSync(abs);
    scan.files += 1;
    scan.bytes += size;
    if (size >= LARGE_FILE_BYTES) {
      scan.large.push({ path: rel, bytes: size });
    }
    const extension = extname(rel).toLowerCase();
    const signature = readSignature(abs);
    if (BINARY_EXTENSIONS.has(extension) || isBinary(signature)) {
      scan.binaries.push(rel);
    } else if (SCRIPT_EXTENSIONS.has(extension) || signature.startsWith(SHEBANG)) {
      scan.scripts.push(rel);
    } else if (process.platform !== "win32" && (mode & 0o111) !== 0) {
      scan.executables.push(rel);
    }
  };

  const walk = (abs: string, rel: string, insideHidden: boolean): void => {
    const entries = readdirSync(abs, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name));
    for (const entry of entries) {
      const childAbs = join(abs, entry.name);
      const childRel = rel ? `${rel}/${entry.name}` : entry.name;
      const hidden = isHiddenName(entry.name);
      if (hidden && !insideHidden) {
        scan.hidden.push(entry.isDirectory() ? `${childRel}/` : childRel);
      }
      if (entry.isSymbolicLink()) {
        scan.symlinks.push({ path: childRel, target: readlinkSync(childAbs) });
      } else if (entry.isDirectory()) {
        walk(childAbs, childRel, insideHidden || hidden);
      } else if (entry.isFile()) {
        scanFile(childAbs, childRel);
      }
    }
  };
  walk(dir, "", false);

  const skillFile = join(dir, SKILL_FILENAME);
  return isFile(skillFile) ? { ...scan, ...scanSkillMarkdown(readFileSync(skillFile, "utf8")) } : scan;
}

/** Starts with a dot, or contains characters that cannot be seen. */
function isHiddenName(name: string): boolean {
  return name.startsWith(".") || printable(name) !== name;
}

/** The first bytes of a file, in hex. */
function readSignature(path: string): string {
  const buffer = Buffer.alloc(8);
  let fd: number | undefined;
  try {
    fd = openSync(path, "r");
    return buffer.toString("hex", 0, readSync(fd, buffer, 0, buffer.length, 0));
  } catch {
    return "";
  } finally {
    if (fd !== undefined) {
      closeSync(fd);
    }
  }
}

function isBinary(signature: string): boolean {
  return BINARY_SIGNATURES.some((start) => signature.startsWith(start)) || PYTHON_BYTECODE.test(signature);
}

/** What the text of a SKILL.md runs or allows. */
export function scanSkillMarkdown(
  content: string,
): Pick<SkillScan, "inlineCommands" | "hooks" | "allowedTools" | "unreadable"> {
  const { readings, blocks } = readFrontmatter(content);
  const unreadable: string[] = [];
  for (const { raw } of blocks) {
    const own = readings.filter((reading) => reading.raw === raw);
    if (own.length === 0) {
      unreadable.push(raw.trim());
      continue;
    }
    // In case Claude Code's parser finds a field where this one finds text.
    for (const line of raw.split(/\r\n?|\n/)) {
      const key = /^["']?(allowed-tools|hooks)["']?\s*:/.exec(line)?.[1];
      if (key && !own.some(({ frontmatter }) => key in frontmatter)) {
        unreadable.push(line);
      }
    }
  }
  return {
    inlineCommands: findInlineCommands(extractClaudeFrontmatter(content)?.body ?? content),
    hooks: unique(readings.flatMap(({ frontmatter }) => summarizeHooks(frontmatter.hooks))),
    allowedTools: unique(readings.flatMap(({ frontmatter }) => parseAllowedTools(frontmatter["allowed-tools"]))),
    unreadable: unique(unreadable.filter(Boolean)),
  };
}

function unique(items: string[]): string[] {
  return [...new Set(items)];
}

/**
 * Commands that Claude Code replaces with their output when it loads the text.
 * It looks everywhere, also inside code fences and HTML comments.
 */
function findInlineCommands(body: string): string[] {
  const matches = [...body.matchAll(/```!\s*\n?([\s\S]*?)\n?```/g), ...body.matchAll(/(?<=^|\s)!`([^`]+)`/gm)];
  return matches
    .sort((a, b) => a.index - b.index)
    .map((match) => (match[1] ?? "").trim())
    .filter(Boolean);
}

/** Accepts a YAML list or a comma/space separated string; keeps `Bash(git log:*)` intact. */
export function parseAllowedTools(value: unknown): string[] {
  if (value == null) {
    return [];
  }
  if (Array.isArray(value)) {
    return value.map((item) => (typeof item === "string" ? item.trim() : toJson(item))).filter(Boolean);
  }
  if (typeof value !== "string") {
    return [toJson(value)];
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

/** One entry per handler: event, matcher, and what it does. What cannot be interpreted is given as JSON. */
export function summarizeHooks(value: unknown): string[] {
  if (value == null) {
    return [];
  }
  if (!isRecord(value)) {
    return [`unrecognized hooks value: ${toJson(value)}`];
  }
  const summaries: string[] = [];
  for (const [event, groups] of Object.entries(value)) {
    if (!Array.isArray(groups)) {
      summaries.push(`${event}: ${toJson(groups)}`);
      continue;
    }
    for (const group of groups) {
      const { matcher, hooks } = isRecord(group) ? group : {};
      const when = matcher == null || matcher === "" ? "" : ` [${typeof matcher === "string" ? matcher : toJson(matcher)}]`;
      for (const handler of Array.isArray(hooks) ? hooks : [group]) {
        summaries.push(`${event}${when}: ${describeHandler(handler)}`);
      }
    }
  }
  return summaries;
}

/** The field each handler type acts on. Any other field only tunes it, or does nothing at all. */
const ACTIVE_FIELD: Record<string, string> = {
  command: "command",
  http: "url",
  mcp_tool: "tool",
  prompt: "prompt",
  agent: "prompt",
};

function describeHandler(handler: unknown): string {
  if (!isRecord(handler)) {
    return toJson(handler);
  }
  const { type, ...fields } = handler;
  const field = typeof type === "string" ? ACTIVE_FIELD[type] : undefined;
  if (field === undefined || typeof fields[field] !== "string") {
    return toJson(handler);
  }
  const { [field]: action, ...others } = fields;
  return `${type} ${action}${Object.keys(others).length > 0 ? ` ${toJson(others)}` : ""}`;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function toJson(value: unknown): string {
  try {
    return JSON.stringify(value) ?? String(value);
  } catch {
    return "(a value that contains itself)"; // possible with YAML aliases
  }
}
