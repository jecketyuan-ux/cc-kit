import { existsSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { basename, dirname, isAbsolute, join, relative, sep } from "node:path";
import { NAME_PATTERN, readFrontmatter, setFrontmatterName } from "../lib/frontmatter.js";
import {
  copySkillTree,
  displayPath,
  errorCode,
  errorMessage,
  pathExists,
  removeDirectory,
  UnsafeSymlinkError,
} from "../lib/fs.js";
import { getPersonalSkillsDir, getProjectSkillsDir, SKILL_FILENAME } from "../lib/paths.js";
import {
  describeOrigin,
  describeSkipped,
  type InstallOrigin,
  type InstallReview,
  type SkillReview,
  type SkippedSkill,
} from "../lib/review.js";
import { hasFindings, scanSkill } from "../lib/scan.js";
import {
  isLoadableName,
  listPackSkills,
  listPersonalSkills,
  listProjectSkills,
  readSkill,
  skillDestination,
} from "../lib/skills.js";
import { type MaterializedSource, materializeSource, parseSkillSource } from "../lib/source.js";
import { oneLine, printable, printableJson } from "../lib/text.js";
import { beginInstall, type PlannedInstall } from "../lib/transaction.js";
import type { SkillInfo } from "../lib/types.js";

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
    console.log(printableJson(rows));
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
  const width = Math.max(...skills.map((skill) => printable(skill.name).length), 8);
  for (const skill of skills) {
    const flag = skill.valid ? " " : "!";
    const problem = skill.diagnostics.find((diagnostic) => diagnostic.severity === "error")?.message;
    const description = skill.description ?? `(${problem ?? "missing description"})`;
    console.log(` ${flag} ${printable(skill.name).padEnd(width)}  ${oneLine(description)}`);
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
  /** Skills of the source that were not installed, and why. */
  skipped: SkippedSkill[];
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
 * Install one or more skills. The source is copied into a staging area and
 * reviewed there, and only then moved into place, so a failed or cancelled
 * install leaves existing skills untouched. A skill that Claude Code would not
 * load, or that links to files outside itself, is skipped; the others are
 * installed.
 */
export async function addSkill(source: string, options: SkillAddOptions = {}): Promise<SkillAddResult> {
  const cwd = options.cwd ?? process.cwd();
  const force = Boolean(options.force);
  if (options.name !== undefined && !NAME_PATTERN.test(options.name)) {
    throw new Error(
      `Invalid skill name "${printable(options.name)}". Use lowercase letters, numbers, and single hyphens.`,
    );
  }
  throwIfAborted(options.signal);

  const skillsDir = options.global ? getPersonalSkillsDir() : getProjectSkillsDir(cwd);
  const spec = parseSkillSource(source, cwd);
  if (spec.kind === "git") {
    options.onProgress?.(printable(`Fetching ${spec.displayUrl}${spec.ref ? ` at ${spec.ref}` : ""}…`));
  }
  const materialized = await orInterrupted(materializeSource(spec, { signal: options.signal, skillsDir }), options.signal);
  try {
    const origin = originOf(materialized);
    const { candidates, skipped } = planInstallNames(materialized, options.name);
    if (!force) {
      assertNoConflicts(candidates, skillsDir);
    }

    const onWait = (): void =>
      options.onProgress?.("Waiting for another cc-kit install into this directory to finish…");
    const tx = await orInterrupted(beginInstall(skillsDir, { signal: options.signal, onWait }), options.signal);
    try {
      const planned: PlannedInstall[] = [];
      const reviews: SkillReview[] = [];
      const infos: SkillInfo[] = [];
      for (const candidate of candidates) {
        const staged = join(tx.stagingDir, candidate.name);
        const dest = join(skillsDir, candidate.name);
        let leftOut: string[];
        try {
          // Never copy the folder that holds the staging area.
          leftOut = copySkillTree(candidate.dir, staged, { exclude: [dirname(skillsDir)] });
        } catch (error) {
          if (!(error instanceof UnsafeSymlinkError) && errorCode(error) !== "EACCES") {
            throw error;
          }
          skipped.push(skip(candidate, materialized, printable(errorMessage(error))));
          continue;
        }
        if (options.name !== undefined) {
          rewriteName(staged, candidate.name);
        }
        planned.push({ name: candidate.name, staged, dest });
        reviews.push({ name: candidate.name, dest, replaces: pathExists(dest), leftOut, ...scanSkill(staged) });
        const info = readSkill(staged, options.global ? "personal" : "project");
        if (info) {
          infos.push(info);
        }
      }
      if (planned.length === 0) {
        throw new Error(describeNothingToInstall(skipped, spec.input));
      }

      const needsReview = origin.kind === "git" || reviews.some(hasFindings);
      if (needsReview) {
        const review: InstallReview = { origin, skills: reviews, skipped };
        options.onReview?.(review);
        if (!options.yes) {
          if (!options.confirm) {
            throw new ConfirmationRequiredError(review);
          }
          const accepted = await options.confirm(review);
          throwIfAborted(options.signal);
          if (!accepted) {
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
        skipped,
        notices: [
          ...tx.notices,
          ...(needsReview ? [] : describeLeftOut(reviews)),
          ...describeDeviations(infos, Boolean(options.global)),
        ],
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

/** Wait for a step that `signal` can stop, and report that as an interrupt, whatever error the step gives. */
async function orInterrupted<T>(step: Promise<T>, signal: AbortSignal | undefined): Promise<T> {
  try {
    return await step;
  } catch (error) {
    throwIfAborted(signal);
    throw error;
  }
}

function originOf(materialized: MaterializedSource): InstallOrigin {
  const { source } = materialized;
  if (source.kind === "git") {
    return {
      kind: "git",
      input: source.input,
      url: source.displayUrl,
      ref: source.ref,
      subpath: source.subpath,
      commit: materialized.commit,
    };
  }
  return { kind: source.kind, input: source.input, path: source.path };
}

interface Candidate {
  dir: string;
  name: string;
}

/** Decide under which name each skill is installed, and which ones cannot be. */
function planInstallNames(
  materialized: MaterializedSource,
  override?: string,
): { candidates: Candidate[]; skipped: SkippedSkill[] } {
  const { found, source } = materialized;
  if (found.dirs.length === 0) {
    throw new Error(
      `No SKILL.md found in "${source.input}". cc-kit looks 6 folders deep and skips dependencies and test folders; a path to the skill, such as owner/repo#path/to/skill, reaches any folder.`,
    );
  }
  if (override !== undefined && found.dirs.length > 1) {
    throw new Error(
      `--name needs a single skill, but "${source.input}" contains ${found.dirs.length} (${listNames(found.dirs.map((dir) => basename(dir)))}). Point at one of them, e.g. owner/repo#path/to/skill.`,
    );
  }
  const candidates: Candidate[] = [];
  const skipped: SkippedSkill[] = [];
  for (const dir of found.dirs) {
    const candidate = { dir, name: override ?? defaultInstallName(dir, materialized) };
    if (isLoadableName(candidate.name)) {
      candidates.push(candidate);
    } else {
      const command = suggestCommand(dir, materialized);
      skipped.push(
        skip(
          candidate,
          materialized,
          `Claude Code does not load a skill from a folder with this name. Install it under another one: ${command}`,
        ),
      );
    }
  }
  for (const { dir, usedInstead: other } of found.duplicates) {
    const usedInstead = pathInSource(other, materialized);
    const reason = `${usedInstead} has the same name and is used instead. To add this one too: ${suggestCommand(dir, materialized)}`;
    skipped.push({ ...skip({ dir, name: basename(dir) }, materialized, reason), usedInstead });
  }
  return { candidates, skipped };
}

function skip({ dir, name }: Candidate, materialized: MaterializedSource, reason: string): SkippedSkill {
  return { name, path: pathInSource(dir, materialized), reason };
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
  if (isPathSegment(source.repoName) && isLoadableName(source.repoName)) {
    return source.repoName;
  }
  throw new Error(
    `Cannot name the skill at the root of ${source.displayUrl}: its SKILL.md has no valid \`name\` and "${printable(source.repoName)}" cannot be used as a folder name. Pass --name <name>.`,
  );
}

function readFrontmatterName(dir: string): string | undefined {
  const { readings } = readFrontmatter(readFileSync(join(dir, SKILL_FILENAME), "utf8"));
  const name = readings[0]?.frontmatter.name;
  return typeof name === "string" ? name.trim() : undefined;
}

function rewriteName(stagedDir: string, name: string): void {
  const file = join(stagedDir, SKILL_FILENAME);
  const content = readFileSync(file, "utf8");
  const updated = setFrontmatterName(content, name);
  if (updated !== undefined && updated !== content) {
    writeFileSync(file, updated, "utf8");
  }
}

function assertNoConflicts(candidates: Candidate[], skillsDir: string): void {
  const existing = candidates.filter((candidate) => pathExists(join(skillsDir, candidate.name)));
  const [first] = existing;
  if (!first) {
    return;
  }
  if (existing.length === 1) {
    throw new Error(
      `Skill "${printable(first.name)}" already exists at ${displayPath(join(skillsDir, first.name))}. Pass --force to replace it.`,
    );
  }
  throw new Error(
    `${existing.length} of these skills already exist in ${displayPath(skillsDir)}: ${existing.map((candidate) => printable(candidate.name)).join(", ")}. Pass --force to replace them.`,
  );
}

function describeNothingToInstall(skipped: SkippedSkill[], input: string): string {
  const [first] = skipped;
  if (first && skipped.length === 1) {
    return `Cannot install "${printable(first.name)}" from "${input}": ${first.reason}`;
  }
  const lines = describeSkipped(skipped).map((line) => `  ${line}`);
  return [`None of the ${skipped.length} skills in "${input}" can be installed:`, ...lines].join("\n");
}

function describeLeftOut(reviews: SkillReview[]): string[] {
  return reviews
    .filter(({ leftOut = [] }) => leftOut.length > 0)
    .map(({ name, leftOut = [] }) => `${printable(name)}: left out ${listNames(leftOut)}`);
}

/** Breaking the spec does not stop an install, because Claude Code loads the skill anyway. Say so once. */
function describeDeviations(skills: SkillInfo[], global: boolean): string[] {
  const messages = ({ name, diagnostics }: SkillInfo): string =>
    `${printable(name)}: ${diagnostics.map((diagnostic) => diagnostic.message).join("; ")}`;
  const notices = skills.filter((skill) => !skill.valid).map(messages);
  const deviating = skills.filter((skill) => skill.valid && skill.diagnostics.length > 0);
  if (skills.length === 1) {
    return [...notices, ...deviating.map((skill) => `${messages(skill)}. Claude Code loads the skill anyway.`)];
  }
  if (deviating.length > 0) {
    notices.push(
      `${deviating.length} of ${skills.length} skills break a rule of the Agent Skills spec. Claude Code loads them anyway; cc-kit doctor${global ? " --global" : ""} lists the details.`,
    );
  }
  return notices;
}

function listNames(names: string[]): string {
  const shown = names.slice(0, 10).map(printable).join(", ");
  return names.length > 10 ? `${shown}, … ${names.length - 10} more` : shown;
}

/** Where a skill sits inside its source, separated by `/`. */
function pathInSource(dir: string, { source, checkoutRoot }: MaterializedSource): string {
  const path =
    source.kind === "git" ? relative(checkoutRoot ?? "", realpathSync(dir)) : relative(source.path, dir);
  return printable(path.split(sep).join("/")) || ".";
}

/** The command that installs just `dir` from the same source, under a name to be chosen. */
function suggestCommand(dir: string, materialized: MaterializedSource): string {
  const { source } = materialized;
  let argument: string;
  if (source.kind === "git") {
    const github = /^https:\/\/github\.com\/([^/]+)\/([^/]+?)(?:\.git)?$/i.exec(source.url);
    const base = github ? `${github[1]}/${github[2]}` : source.displayUrl;
    argument = `${base}#${source.ref ? `${source.ref}:` : ""}${pathInSource(dir, materialized)}`;
  } else {
    const shown = displayPath(dir);
    argument = isAbsolute(shown) || shown.startsWith("~") ? shown : `./${shown}`;
  }
  return `cc-kit skill add ${/\s/.test(argument) ? `"${argument}"` : argument} --name <name>`;
}

export function printAddResult(result: SkillAddResult, global: boolean): void {
  const scope = global ? "personal" : "project";
  for (const notice of result.notices) {
    console.log(`! ${printable(notice)}`);
  }
  for (const item of result.installed) {
    const replaced = item.replaced ? " (replaced the previous version)" : "";
    console.log(`✓ installed ${printable(item.name)} → ${displayPath(item.dest)} [${scope}]${replaced}`);
  }
  for (const line of describeSkipped(result.skipped)) {
    console.log(`• skipped ${line}`);
  }
  console.log(`  from ${describeOrigin(result.origin)}`);
}

export interface SkillRemoveOptions {
  cwd?: string;
  global?: boolean;
}

export function removeSkill(name: string, options: SkillRemoveOptions = {}): string {
  if (!isPathSegment(name)) {
    throw new Error(`Invalid skill name "${printable(name)}": pass the name of a folder in the skills directory`);
  }
  const dest = skillDestination(name, options);
  if (!existsSync(dest)) {
    const scope = options.global ? "~/.claude/skills/" : ".claude/skills/";
    throw new Error(`Skill "${printable(name)}" not found in ${scope}`);
  }
  if (!existsSync(join(dest, SKILL_FILENAME))) {
    throw new Error(`${displayPath(dest)} does not look like a skill directory (missing SKILL.md)`);
  }
  removeDirectory(dest);
  return dest;
}

/** True for a plain file name: not empty, not `.` or `..`, and without a separator. */
function isPathSegment(name: string): boolean {
  return name !== "" && name !== "." && name !== ".." && !name.includes("/") && basename(name) === name;
}
