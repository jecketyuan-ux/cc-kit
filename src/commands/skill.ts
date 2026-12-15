import { existsSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { basename, dirname, isAbsolute, join, relative, sep } from "node:path";
import { NAME_PATTERN, parseSkillMarkdown, setFrontmatterName } from "../lib/frontmatter.js";
import { copySkillTree, displayPath, pathExists, removeDirectory, UnsafeSymlinkError } from "../lib/fs.js";
import { getPersonalSkillsDir, getProjectSkillsDir, SKILL_FILENAME } from "../lib/paths.js";
import {
  describeOrigin,
  hasFindings,
  type InstallOrigin,
  type InstallReview,
  type SkillReview,
  scanSkill,
} from "../lib/review.js";
import { type MaterializedSource, materializeSource, parseSkillSource } from "../lib/source.js";
import {
  listPackSkills,
  listPersonalSkills,
  listProjectSkills,
  readSkill,
  skillDestination,
} from "../lib/skills.js";
import { beginInstall, type PlannedInstall } from "../lib/transaction.js";

export interface SkillListOptions {
  cwd?: string;
  global?: boolean;
  project?: boolean;
  json?: boolean;
}

export function listSkills(options: SkillListOptions = {}): void {
  const cwd = options.cwd ?? process.cwd();
  const showProject = !options.global || options.project;
  const showPersonal = !options.project || options.global;
  // Default: both. --global only personal. --project only project.
  const project = options.project ? true : options.global ? false : showProject;
  const personal = options.global ? true : options.project ? false : showPersonal;

  const rows = [
    ...(project ? listProjectSkills(cwd) : []),
    ...(personal ? listPersonalSkills() : []),
  ];

  if (options.json) {
    console.log(JSON.stringify(rows, null, 2));
    return;
  }

  if (project) {
    printSkillSection("Project skills (.claude/skills/)", listProjectSkills(cwd));
  }
  if (personal) {
    printSkillSection("Personal skills (~/.claude/skills/)", listPersonalSkills());
  }

  if (project && !options.global && !options.project) {
    const packs = listPackSkills();
    if (packs.length > 0) {
      printSkillSection("Bundled starter pack (cc-kit skill add <name>)", packs);
    }
  }

  if (rows.length === 0 && !options.json) {
    console.log("No installed skills found.");
  }
}

function printSkillSection(title: string, skills: ReturnType<typeof listProjectSkills>): void {
  console.log(title);
  if (skills.length === 0) {
    console.log("  (none)");
    console.log("");
    return;
  }
  const width = Math.max(...skills.map((s) => s.name.length), 8);
  for (const skill of skills) {
    const flag = skill.valid ? " " : "!";
    const desc = skill.description ?? "(missing description)";
    console.log(` ${flag} ${skill.name.padEnd(width)}  ${desc}`);
  }
  console.log("");
}

export interface SkillAddOptions {
  cwd?: string;
  global?: boolean;
  /** Install a single skill under this name; the installed SKILL.md `name` is rewritten to match. */
  name?: string;
  /** Replace existing skills with the same name. The old copy is restored if the install fails. */
  force?: boolean;
  /** Install without asking. `onReview` is still called. */
  yes?: boolean;
  /** Abort before anything is moved into place. */
  signal?: AbortSignal;
  /** Called with the review whenever confirmation is required, including with `yes`. */
  onReview?: (review: InstallReview) => void;
  /** Status messages for slow steps: fetching a git source, waiting for another install. */
  onProgress?: (message: string) => void;
  /**
   * Ask the user. Needed for git sources and for skills that ship scripts,
   * executables, hooks, or allowed-tools, unless `yes` is set.
   */
  confirm?: (review: InstallReview) => boolean | Promise<boolean>;
}

export interface SkillAddResult {
  installed: { name: string; dest: string; replaced: boolean }[];
  origin: InstallOrigin;
  /** Things the user should know, such as skills restored from an interrupted install. */
  notices: string[];
}

export class ConfirmationRequiredError extends Error {
  readonly review: InstallReview;

  constructor(review: InstallReview) {
    super(
      `Installing from ${describeOrigin(review.origin)} needs confirmation. Review it, then pass \`yes: true\` (CLI: --yes) or a \`confirm\` callback.`,
    );
    this.name = "ConfirmationRequiredError";
    this.review = review;
  }
}

export class InstallCancelledError extends Error {
  readonly interrupted: boolean;

  constructor(message: string, interrupted = false) {
    super(message);
    this.name = "InstallCancelledError";
    this.interrupted = interrupted;
  }
}

/**
 * Install one or more skills. The source is copied into a staging area,
 * validated and reviewed there, and only then moved into place, so a failed
 * or cancelled install leaves existing skills untouched.
 */
export async function addSkill(source: string, options: SkillAddOptions = {}): Promise<SkillAddResult> {
  const cwd = options.cwd ?? process.cwd();
  const force = Boolean(options.force);
  if (options.name !== undefined) {
    assertSkillName(options.name);
  }
  throwIfAborted(options.signal);

  const spec = parseSkillSource(source, cwd);
  if (spec.kind === "git") {
    options.onProgress?.(`Fetching ${spec.url}${spec.ref ? ` at ${spec.ref}` : ""}…`);
  }
  const materialized = materializeSource(spec);
  try {
    const origin = originOf(materialized);
    const candidates = planInstallNames(materialized, options.name);
    const skillsDir = options.global ? getPersonalSkillsDir() : getProjectSkillsDir(cwd);
    if (!force) {
      assertNoConflicts(candidates, skillsDir);
    }

    const tx = await beginInstall(skillsDir, {
      onWait: () => options.onProgress?.("Waiting for another cc-kit install into this directory to finish…"),
    });
    try {
      const planned: PlannedInstall[] = [];
      const reviews: SkillReview[] = [];
      const invalid: InvalidSkill[] = [];
      for (const candidate of candidates) {
        const staged = join(tx.stagingDir, candidate.name);
        try {
          // Never copy the destination's own Claude config (workspace, installed skills, local settings).
          copySkillTree(candidate.dir, staged, { exclude: [dirname(skillsDir)] });
        } catch (error) {
          if (!(error instanceof UnsafeSymlinkError)) {
            throw error;
          }
          invalid.push({ ...candidate, details: `  - ${error.message}` });
          continue;
        }
        if (options.name !== undefined) {
          rewriteName(staged, candidate.name);
        }
        const problem = checkStagedSkill(staged, candidate.name, Boolean(options.global));
        if (problem) {
          invalid.push({ ...candidate, ...problem });
          continue;
        }
        const dest = join(skillsDir, candidate.name);
        planned.push({ name: candidate.name, staged, dest });
        reviews.push({ name: candidate.name, dest, replaces: pathExists(dest), ...scanSkill(staged) });
      }
      if (invalid.length > 0) {
        throw new Error(describeInvalid(invalid, candidates, materialized));
      }

      const review: InstallReview = { origin, skills: reviews };
      if (origin.kind === "git" || reviews.some(hasFindings)) {
        options.onReview?.(review);
        if (!options.yes) {
          if (!options.confirm) {
            throw new ConfirmationRequiredError(review);
          }
          if (!(await options.confirm(review))) {
            throw new InstallCancelledError("Cancelled; nothing was installed.");
          }
        }
      }

      // Let a pending Ctrl-C reach its handler before the point of no return.
      await new Promise<void>((resolve) => setImmediate(resolve));
      throwIfAborted(options.signal);
      tx.commit(planned, { force });

      return {
        installed: reviews.map((item) => ({ name: item.name, dest: item.dest, replaced: item.replaces })),
        origin,
        notices: tx.notices,
      };
    } finally {
      tx.dispose();
    }
  } finally {
    materialized.cleanup();
  }
}

function throwIfAborted(signal: AbortSignal | undefined): void {
  if (signal?.aborted) {
    throw new InstallCancelledError("Interrupted; nothing was installed.", true);
  }
}

function originOf(materialized: MaterializedSource): InstallOrigin {
  const { source } = materialized;
  if (source.kind === "git") {
    return {
      kind: "git",
      input: source.input,
      url: source.url,
      ref: source.ref,
      subpath: source.subpath,
      commit: materialized.commit,
    };
  }
  return { kind: source.kind, input: source.input, path: source.path };
}

function planInstallNames(materialized: MaterializedSource, override?: string): { dir: string; name: string }[] {
  const { skillDirs, source } = materialized;
  if (skillDirs.length === 0) {
    throw new Error(`No SKILL.md found in "${source.input}"`);
  }
  if (override !== undefined && skillDirs.length > 1) {
    throw new Error(
      `--name needs a single skill, but "${source.input}" contains ${skillDirs.length} (${skillDirs.map((dir) => basename(dir)).join(", ")}). Point at one of them, e.g. owner/repo#path/to/skill.`,
    );
  }
  const seen = new Map<string, string>();
  return skillDirs.map((dir) => {
    const name = override ?? defaultInstallName(dir, materialized);
    assertSkillName(name, override === undefined);
    const previous = seen.get(name);
    if (previous !== undefined) {
      throw new Error(
        `"${source.input}" contains two skills named "${name}" (${previous} and ${dir}). Install them one at a time with a path, e.g. owner/repo#path/to/skill.`,
      );
    }
    seen.set(name, dir);
    return { dir, name };
  });
}

/**
 * A skill's directory name, except for a skill at the root of a cloned
 * repository: the checkout directory has a random name, so use the
 * frontmatter `name`, then the repository name.
 */
function defaultInstallName(dir: string, materialized: MaterializedSource): string {
  const { source, checkoutRoot } = materialized;
  if (source.kind !== "git" || !checkoutRoot || realpathSync(dir) !== checkoutRoot) {
    return basename(dir);
  }
  const fromFrontmatter = readFrontmatterName(dir);
  if (fromFrontmatter && NAME_PATTERN.test(fromFrontmatter)) {
    return fromFrontmatter;
  }
  if (NAME_PATTERN.test(source.repoName)) {
    return source.repoName;
  }
  throw new Error(
    `Cannot name the skill at the root of ${source.url}: its SKILL.md has no valid \`name\` and "${source.repoName}" is not a valid skill name. Pass --name <name>.`,
  );
}

function readFrontmatterName(dir: string): string | undefined {
  try {
    const { frontmatter } = parseSkillMarkdown(readFileSync(join(dir, SKILL_FILENAME), "utf8"));
    return typeof frontmatter.name === "string" ? frontmatter.name.trim() : undefined;
  } catch {
    return undefined;
  }
}

function rewriteName(stagedDir: string, name: string): void {
  const file = join(stagedDir, SKILL_FILENAME);
  const content = readFileSync(file, "utf8");
  const updated = setFrontmatterName(content, name);
  if (updated !== undefined && updated !== content) {
    writeFileSync(file, updated, "utf8");
  }
}

interface Candidate {
  dir: string;
  name: string;
}

interface InvalidSkill extends Candidate {
  /** One `  - problem` line per problem. */
  details: string;
  hint?: string;
}

function assertNoConflicts(candidates: Candidate[], skillsDir: string): void {
  const existing = candidates.filter((candidate) => pathExists(join(skillsDir, candidate.name)));
  const [first] = existing;
  if (!first) {
    return;
  }
  if (existing.length === 1) {
    throw new Error(
      `Skill "${first.name}" already exists at ${displayPath(join(skillsDir, first.name))}. Pass --force to replace it.`,
    );
  }
  throw new Error(
    `${existing.length} of these skills already exist in ${displayPath(skillsDir)}: ${existing.map((c) => c.name).join(", ")}. Pass --force to replace them.`,
  );
}

function checkStagedSkill(stagedDir: string, name: string, global: boolean): Omit<InvalidSkill, keyof Candidate> | undefined {
  const skill = readSkill(stagedDir, global ? "personal" : "project");
  if (!skill) {
    return { details: `  - no ${SKILL_FILENAME} found` };
  }
  if (skill.valid) {
    return undefined;
  }
  const details = skill.diagnostics.map((d) => `  - ${d.message}`).join("\n");
  if (!skill.diagnostics.some((d) => d.code === "name-mismatch")) {
    return { details };
  }
  const declared = readFrontmatterName(stagedDir);
  const hint =
    declared && NAME_PATTERN.test(declared)
      ? `Pass --name ${declared} to install it under its declared name, or --name ${name} to keep "${name}" and rewrite the frontmatter.`
      : `Pass --name ${name} to rewrite the frontmatter name.`;
  return { details, hint };
}

function describeInvalid(invalid: InvalidSkill[], candidates: Candidate[], materialized: MaterializedSource): string {
  const [first] = invalid;
  if (candidates.length === 1 && first) {
    return `Refusing to install invalid skill "${first.name}":\n${first.details}${first.hint ? `\n${first.hint}` : ""}`;
  }
  const lines = [
    `${invalid.length} of ${candidates.length} skills in "${materialized.source.input}" ${invalid.length === 1 ? "is" : "are"} invalid, so nothing was installed:`,
  ];
  for (const item of invalid) {
    lines.push(`  ${item.name} (${sourceRelativePath(item.dir, materialized)}):`);
    lines.push(...item.details.split("\n").map((line) => `  ${line}`));
  }
  const valid = candidates.find((candidate) => !invalid.some((item) => item.dir === candidate.dir));
  if (valid) {
    lines.push(`To install the others, add them one at a time, e.g. cc-kit skill add ${suggestSource(valid.dir, materialized)}`);
  }
  return lines.join("\n");
}

/** Where a skill sits inside its source: repository path for git, display path for local. */
function sourceRelativePath(dir: string, materialized: MaterializedSource): string {
  if (materialized.checkoutRoot) {
    return relative(materialized.checkoutRoot, realpathSync(dir)).split(sep).join("/") || ".";
  }
  return displayPath(dir);
}

/** A `skill add` argument that installs just `dir` from the same source. */
function suggestSource(dir: string, materialized: MaterializedSource): string {
  const { source } = materialized;
  if (source.kind === "git") {
    const github = /^https:\/\/github\.com\/([^/]+)\/([^/]+?)(?:\.git)?$/i.exec(source.url);
    const base = github ? `${github[1]}/${github[2]}` : source.url;
    return `${base}#${source.ref ? `${source.ref}:` : ""}${sourceRelativePath(dir, materialized)}`;
  }
  const shown = displayPath(dir);
  const path = isAbsolute(shown) || shown.startsWith("~") ? shown : `./${shown}`;
  return /\s/.test(path) ? `"${path}"` : path;
}

export function printAddResult(result: SkillAddResult, global: boolean): void {
  const scope = global ? "personal" : "project";
  for (const notice of result.notices) {
    console.log(`! ${notice}`);
  }
  for (const item of result.installed) {
    const replaced = item.replaced ? " (replaced the previous version)" : "";
    console.log(`✓ installed ${item.name} → ${displayPath(item.dest)} [${scope}]${replaced}`);
  }
  console.log(`  from ${describeOrigin(result.origin)}`);
}

export interface SkillRemoveOptions {
  cwd?: string;
  global?: boolean;
}

export function removeSkill(name: string, options: SkillRemoveOptions = {}): string {
  assertSkillName(name);
  const dest = skillDestination(name, options);
  if (!existsSync(dest)) {
    const scope = options.global ? "~/.claude/skills/" : ".claude/skills/";
    throw new Error(`Skill "${name}" not found in ${scope}`);
  }
  if (!existsSync(join(dest, SKILL_FILENAME))) {
    throw new Error(`${dest} does not look like a skill directory (missing SKILL.md)`);
  }
  removeDirectory(dest);
  return dest;
}

function assertSkillName(name: string, derived = false): void {
  if (!NAME_PATTERN.test(name)) {
    const hint = derived ? " Pass --name <name> to install it under a valid name." : "";
    throw new Error(`Invalid skill name "${name}". Use lowercase letters, numbers, and single hyphens.${hint}`);
  }
}
