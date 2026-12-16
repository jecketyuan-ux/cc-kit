import { existsSync, readFileSync } from "node:fs";
import { basename, join } from "node:path";
import { validateSkillMarkdown } from "./frontmatter.js";
import { errorCode, errorMessage, isDirectory, listSubdirectories, pathExists } from "./fs.js";
import {
  SKILL_FILENAME,
  getPacksRoot,
  getPersonalSkillsDir,
  getProjectSkillsDir,
  getStarterPackDir,
} from "./paths.js";
import { TEMPORARY_PREFIX } from "./transaction.js";
import type { Diagnostic, SkillInfo, SkillScope } from "./types.js";

export function discoverSkills(dir: string, scope: SkillScope): SkillInfo[] {
  if (!isDirectory(dir)) {
    return [];
  }
  return listSubdirectories(dir)
    .filter((directory) => !basename(directory).startsWith(TEMPORARY_PREFIX))
    .map((directory) => readSkill(directory, scope))
    .filter((skill): skill is SkillInfo => skill != null);
}

/**
 * False for folder names that Claude Code 2.1 does not load a skill from. It
 * skips two reserved names, angle brackets, spaces at the ends or in a row, and
 * characters that cannot be seen. Joiners and the emoji variation selector are
 * fine where a script or an emoji needs them. The root of a drive has no name.
 */
export function isLoadableName(name: string): boolean {
  const visible = name.replace(
    /(?<=\p{Extended_Pictographic}|[0-9#*])\u{fe0f}|(?<=\p{M})[\u{200c}\u{200d}]|(?<=\p{Script=Arabic})\u{200c}(?=\p{Script=Arabic})/gu,
    "",
  );
  return (
    !/^(?:synced|anthropic-skills(?::.*)?)?$/i.test(name) &&
    !/^ | $| {2}|[<>]/.test(name) &&
    !/(?! )[\p{C}\p{Z}\p{Default_Ignorable_Code_Point}\u{2800}]/u.test(visible)
  );
}

const READ_FAILURES: Record<string, string> = {
  EACCES: "permission denied",
  EISDIR: "it is a folder",
  ENOENT: "it is a link to a missing file",
};

/** Read and check a skill folder. Problems, also with reading the file, end up in `diagnostics`. */
export function readSkill(directory: string, scope: SkillScope): SkillInfo | undefined {
  const name = basename(directory);
  const skillFile = join(directory, SKILL_FILENAME);
  if (!pathExists(skillFile)) {
    return undefined;
  }

  const diagnostics: Diagnostic[] = [];
  if (!isLoadableName(name)) {
    diagnostics.push({
      severity: "error",
      code: "folder-not-loaded",
      message: "Claude Code does not load a skill from a folder with this name; rename the folder",
      path: directory,
    });
  }
  let description: string | undefined;
  try {
    const { parsed, issues } = validateSkillMarkdown(readFileSync(skillFile, "utf8"), name);
    diagnostics.push(...issues.map((issue) => ({ ...issue, path: skillFile })));
    if (typeof parsed?.frontmatter.description === "string") {
      description = parsed.frontmatter.description.trim();
    }
  } catch (error) {
    const reason = READ_FAILURES[errorCode(error) ?? ""] ?? errorMessage(error);
    diagnostics.push({
      severity: "error",
      code: "unreadable-skill",
      message: `${SKILL_FILENAME} cannot be read: ${reason}`,
      path: skillFile,
    });
  }

  return {
    name,
    directory,
    skillFile,
    scope,
    description,
    valid: !diagnostics.some((diagnostic) => diagnostic.severity === "error"),
    diagnostics,
  };
}

export function listProjectSkills(cwd: string = process.cwd()): SkillInfo[] {
  return discoverSkills(getProjectSkillsDir(cwd), "project");
}

export function listPersonalSkills(): SkillInfo[] {
  return discoverSkills(getPersonalSkillsDir(), "personal");
}

export function listPackSkills(root: string = getPacksRoot()): SkillInfo[] {
  if (!isDirectory(root)) {
    return [];
  }
  const skills: SkillInfo[] = [];
  for (const packDir of listSubdirectories(root)) {
    skills.push(...discoverSkills(packDir, "pack"));
  }
  return skills;
}

export function findPackSkill(name: string): string | undefined {
  const direct = join(getStarterPackDir(), name);
  if (isDirectory(direct) && existsSync(join(direct, SKILL_FILENAME))) {
    return direct;
  }
  const packs = getPacksRoot();
  if (!isDirectory(packs)) {
    return undefined;
  }
  for (const packDir of listSubdirectories(packs)) {
    const candidate = join(packDir, name);
    if (isDirectory(candidate) && existsSync(join(candidate, SKILL_FILENAME))) {
      return candidate;
    }
  }
  return undefined;
}

export function skillDestination(
  name: string,
  options: { global?: boolean; cwd?: string },
): string {
  const base = options.global ? getPersonalSkillsDir() : getProjectSkillsDir(options.cwd);
  return join(base, name);
}
