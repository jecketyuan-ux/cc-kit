import { dirname, isAbsolute } from "node:path";
import { displayPath } from "./fs.js";
import { actsUnasked, hasFindings, isUnusualHidden, type SkillScan } from "./scan.js";
import { printable, redactCredentials } from "./text.js";

export interface SkillReview extends SkillScan {
  name: string;
  dest: string;
  /** An existing skill at `dest` will be replaced (`--force`). */
  replaces: boolean;
  /** Files and folders of the source that are not installed, such as `.env`. */
  leftOut?: string[];
}

export interface InstallOrigin {
  kind: "local" | "pack" | "git";
  /** The argument as given to `skill add`, without credentials. */
  input: string;
  path?: string;
  /** Without credentials. */
  url?: string;
  ref?: string;
  subpath?: string;
  commit?: string;
}

export interface SkippedSkill {
  name: string;
  /** Where it is in the source. */
  path: string;
  reason: string;
  /** Path of the skill with the same name that is installed instead, if that is the reason. */
  usedInstead?: string;
}

export interface InstallReview {
  origin: InstallOrigin;
  skills: SkillReview[];
  /** Skills of the source that will not be installed. */
  skipped?: SkippedSkill[];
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
    return printable(redactCredentials(parts.join(", ")));
  }
  if (origin.kind === "pack") {
    return `cc-kit starter pack (${origin.path ? displayPath(origin.path) : printable(origin.input)})`;
  }
  if (!origin.path) {
    return printable(origin.input);
  }
  const shown = displayPath(origin.path);
  return isAbsolute(shown) || shown.startsWith("~") ? shown : `./${shown}`;
}

const MAX_LISTED_SKIPPED = 10;
const MAX_LISTED_SYMLINKS = 10;

/**
 * A line for each skill that is not installed, up to 10. Skills of one folder
 * whose names are taken share a line: some repositories hold whole sets of
 * variants.
 */
export function describeSkipped(skipped: SkippedSkill[]): string[] {
  const groups = new Map<string, SkippedSkill[]>();
  for (const skill of skipped) {
    const key = skill.usedInstead === undefined ? skill.path : dirname(skill.path);
    groups.set(key, [...(groups.get(key) ?? []), skill]);
  }
  const lines = [...groups].slice(0, MAX_LISTED_SKIPPED).map(([folder, skills]) =>
    printable(
      skills.length === 1
        ? skills.map(({ name, path, reason }) => `${name}${path === name ? "" : ` (${path})`}: ${reason}`).join()
        : `${skills.length} skills in ${folder}: others with the same names are used instead. To add one of these too, pass its path and --name.`,
    ),
  );
  const rest = [...groups.values()].slice(MAX_LISTED_SKIPPED).flat().length;
  return rest > 0 ? [...lines, `${rest} more`] : lines;
}

const DEFAULT_WIDTH = 100;
const MIN_WIDTH = 40;
const BLOCK_INDENT = "        | ";

/**
 * Human-readable review shown before confirmation. What runs or is allowed is
 * listed in full, and skills that act without being asked come first. `width`
 * is the width of the terminal: text from a skill is wrapped behind a `|` so
 * that its continuation cannot pass for a line of the review.
 */
export function formatReview(
  review: InstallReview,
  cwd: string = process.cwd(),
  width: number = DEFAULT_WIDTH,
): string {
  const { skills, skipped = [] } = review;
  const columns = Math.max(width, MIN_WIDTH);
  const brief = skills.length > 1 ? skills.filter((skill) => !hasDetails(skill)) : [];
  const detailed = skills.filter((skill) => !brief.includes(skill));
  const unasked = detailed.filter(actsUnasked);
  const rest = detailed.filter((skill) => !actsUnasked(skill));

  const lines = [
    `Review: ${skills.length} skill${skills.length === 1 ? "" : "s"} from ${describeOrigin(review.origin)}`,
    ...[...unasked, ...rest.filter(hasFindings), ...rest.filter((skill) => !hasFindings(skill))].flatMap((skill) =>
      describeSkill(skill, cwd, columns),
    ),
  ];
  if (brief.length > 0) {
    const names = brief.map((skill) => `${nameInList(skill.name)}${skill.replaces ? " (replaces existing)" : ""}`);
    lines.push(...labelledList(`  ${brief.length} without scripts, hooks or permissions:`, names, columns));
  }
  if (skipped.length > 0) {
    lines.push(...labelled(`  Not installed (${skipped.length}):`, describeSkipped(skipped), columns));
  }
  lines.push("");
  if (skills.length > 1) {
    lines.push(
      unasked.length > 0
        ? `${unasked.length} of ${skills.length} skills can run commands or skip permission prompts without being asked (listed first).`
        : `None of the ${skills.length} skills can run commands or skip permission prompts without being asked.`,
    );
  }
  lines.push(
    "This lists what the skills run and allow; it does not judge whether that is safe. Scripts and hooks run",
    "with your permissions, and allowed-tools skip Claude Code's permission prompts.",
    "Install only from sources you trust.",
  );
  return lines.join("\n");
}

function hasDetails(skill: SkillReview): boolean {
  const { hidden, large, symlinks, leftOut = [] } = skill;
  return hasFindings(skill) || [hidden, large, symlinks, leftOut].some((list) => list.length > 0);
}

function describeSkill(skill: SkillReview, cwd: string, width: number): string[] {
  const title = `${nameInList(skill.name)} → ${displayPath(skill.dest, cwd)}${skill.replaces ? " (replaces existing)" : ""}`;
  const lines = wrap(title, width - 4).map((row, index) => `${index === 0 ? "  " : "    "}${row}`);
  lines.push(`      ${skill.files} file${skill.files === 1 ? "" : "s"}, ${formatBytes(skill.bytes)}`);

  const texts = (label: string, items: string[]): void => {
    for (const item of items) {
      lines.push(...labelled(`    ${label}:`, item.split(/\r\n|\n/).map(printable), width));
    }
  };
  const list = (label: string, items: string[]): void => {
    if (items.length > 0) {
      lines.push(...labelledList(`    ${label}:`, items, width));
    }
  };

  texts("! runs when the skill loads", skill.inlineCommands);
  texts("! hook", skill.hooks);
  texts("! frontmatter that cannot be parsed", skill.unreadable);
  list("! allowed-tools (used without asking)", skill.allowedTools.map(printable));
  list("! scripts", skill.scripts.map(nameInList));
  list("! executable files", skill.executables.map(nameInList));
  list("! programs and archives (not readable as text)", skill.binaries.map(nameInList));
  list(`${skill.hidden.some(isUnusualHidden) ? "!" : " "} hidden`, skill.hidden.map(nameInList));
  list(
    "  large",
    skill.large.map(({ path, bytes }) => `${nameInList(path)} (${formatBytes(bytes)})`),
  );
  list("  left out", (skill.leftOut ?? []).map(nameInList));
  texts(
    "  symlink",
    skill.symlinks.slice(0, MAX_LISTED_SYMLINKS).map((link) => printable(`${link.path} → ${link.target}`)),
  );
  if (skill.symlinks.length > MAX_LISTED_SYMLINKS) {
    lines.push(`      … and ${skill.symlinks.length - MAX_LISTED_SYMLINKS} more symlinks`);
  }
  return lines;
}

/** A file or skill name as a list item, quoted if it could be taken for two items or for part of the review. */
function nameInList(name: string): string {
  const shown = printable(name);
  return /[,"→]|^ | $/.test(shown) ? `"${shown.replace(/"/g, '\\"')}"` : shown;
}

/** `label: text` on one line, or a marked block below the label when the text is too long or has several lines. */
function labelled(label: string, rows: string[], width: number): string[] {
  const line = `${label} ${rows[0] ?? ""}`;
  if (rows.length <= 1 && displayWidth(line) <= width) {
    return [line];
  }
  return [label, ...rows.flatMap((row) => wrap(row, width - BLOCK_INDENT.length)).map((row) => BLOCK_INDENT + row)];
}

function labelledList(label: string, items: string[], width: number): string[] {
  const rows: string[] = [];
  for (const [index, item] of items.entries()) {
    const text = index < items.length - 1 ? `${item},` : item;
    const last = rows.at(-1);
    if (last !== undefined && displayWidth(`${last} ${text}`) <= width - BLOCK_INDENT.length) {
      rows[rows.length - 1] = `${last} ${text}`;
    } else {
      rows.push(text);
    }
  }
  return labelled(label, rows, width);
}

/** Cut a line into rows of at most `width` columns, at spaces where possible. */
function wrap(text: string, width: number): string[] {
  const rows: string[] = [];
  let row = "";
  let used = 0;
  for (const ch of text) {
    const size = displayWidth(ch);
    if (used + size > width) {
      const space = row.lastIndexOf(" ");
      const cut = space > row.length / 2 ? space + 1 : row.length;
      rows.push(row.slice(0, cut));
      row = row.slice(cut);
      used = displayWidth(row);
    }
    row += ch;
    used += size;
  }
  return [...rows, row];
}

/** Terminal columns, counting everything beyond Latin letters as two. */
function displayWidth(text: string): number {
  let width = 0;
  for (const ch of text) {
    width += ch <= "ɏ" ? 1 : 2;
  }
  return width;
}

function formatBytes(bytes: number): string {
  if (bytes < 1_000) {
    return `${bytes} B`;
  }
  return bytes < 1_000_000 ? `${Math.round(bytes / 1_000)} KB` : `${(bytes / 1_000_000).toFixed(1)} MB`;
}
