import { type Dirent, readdirSync, readFileSync, realpathSync } from "node:fs";
import { basename, join, relative, sep } from "node:path";
import { errorCode, isDirectory, isFile, isInside } from "./fs.js";
import { PROJECT_CLAUDE_DIR, SKILL_FILENAME } from "./paths.js";
import { printable } from "./text.js";
import { WORKSPACE_DIRNAME } from "./transaction.js";

const MAX_DEPTH = 6;
const MAX_FOLDERS = 20_000;

/** Dependencies, and sample data: test folders often hold skills that are broken or malicious on purpose. */
const SKIPPED_FOLDERS = new Set([
  ".git",
  "node_modules",
  "site-packages",
  "__pycache__",
  WORKSPACE_DIRNAME,
  "test",
  "tests",
  "__tests__",
  "fixtures",
  "__fixtures__",
  "testdata",
]);

export interface FoundSkills {
  /** Folders that contain a SKILL.md, one per folder name, sorted by path. */
  dirs: string[];
  /** Skills left out because one in `dirs` has the same folder name and a different SKILL.md. */
  duplicates: { dir: string; usedInstead: string }[];
}

export interface FindOptions {
  /** Folder to leave out, such as the skills folder that is installed into. */
  exclude?: string;
  /** Resolved root of a checkout. Links that lead out of it are not followed. */
  checkoutRoot?: string;
}

/**
 * Find the skills in a folder: the folder itself, or every skill up to 6
 * levels below it, also in hidden folders such as `.claude/skills/`.
 */
export function findSkillsInTree(root: string, { exclude, checkoutRoot }: FindOptions = {}): FoundSkills {
  if (isSkill(root)) {
    return { dirs: [root], duplicates: [] };
  }
  if (!isDirectory(root)) {
    return { dirs: [], duplicates: [] };
  }
  const visited = new Set([realpathSync(root)]);
  if (exclude !== undefined && isDirectory(exclude)) {
    visited.add(realpathSync(exclude));
  }
  const found: string[] = [];
  let level = [root];
  for (let depth = 1; depth <= MAX_DEPTH && level.length > 0; depth++) {
    const next: string[] = [];
    for (const dir of level.flatMap(subfolders)) {
      const resolved = realpathSync(dir);
      const leavesCheckout = checkoutRoot !== undefined && !isInside(checkoutRoot, resolved);
      if (visited.has(resolved)) {
        continue;
      }
      if (isSkill(dir)) {
        if (leavesCheckout) {
          throw new Error(`Skill folder "${printable(relative(root, dir))}" is a link that resolves outside the repository`);
        }
        found.push(dir);
      } else if (!leavesCheckout) {
        visited.add(resolved);
        next.push(dir);
        if (visited.size > MAX_FOLDERS) {
          throw new Error(
            "The source has more than 20,000 folders. Point at the one that holds the skills, e.g. owner/repo#path/to/skills or ./path/to/skills.",
          );
        }
      }
    }
    level = next;
  }
  return pickOnePerName(root, found);
}

function isSkill(dir: string): boolean {
  return isFile(join(dir, SKILL_FILENAME));
}

/** Child folders to search, real ones before links. Folders that cannot be read are passed over. */
function subfolders(dir: string): string[] {
  let entries: Dirent[];
  try {
    entries = readdirSync(dir, { withFileTypes: true });
  } catch (error) {
    if (errorCode(error) === "EACCES" || errorCode(error) === "EPERM") {
      return [];
    }
    throw error;
  }
  const wanted = entries.filter((entry) => !SKIPPED_FOLDERS.has(entry.name.toLowerCase()));
  const paths = (list: Dirent[]): string[] => list.map((entry) => join(dir, entry.name)).sort();
  return [
    ...paths(wanted.filter((entry) => entry.isDirectory())),
    ...paths(wanted.filter((entry) => entry.isSymbolicLink())).filter(isDirectory),
  ];
}

/**
 * Repositories often carry one skill several times, for different agents. Keep
 * the copy in a plain folder, else the one in `.claude/`, else another one;
 * among equals the one with the shortest path.
 */
function pickOnePerName(root: string, found: string[]): FoundSkills {
  const ranked = found
    .map((dir) => ({ dir, segments: relative(root, dir).split(sep) }))
    .map(({ dir, segments }) => ({ dir, rank: rankOf(segments), depth: segments.length }))
    .sort((a, b) => a.rank - b.rank || a.depth - b.depth || (a.dir < b.dir ? -1 : 1));
  const chosen = new Map<string, string>();
  const duplicates: FoundSkills["duplicates"] = [];
  for (const { dir, rank } of ranked) {
    const key = basename(dir).normalize("NFC").toLowerCase();
    const usedInstead = chosen.get(key);
    if (usedInstead === undefined) {
      chosen.set(key, dir);
    } else if (rank < OTHER_AGENT && !haveSameText(dir, usedInstead)) {
      duplicates.push({ dir, usedInstead });
    }
  }
  return { dirs: [...chosen.values()].sort(), duplicates };
}

/** 0: plain folder, 1: below `.claude/`, 2: below the hidden folder of another agent. */
function rankOf(segments: string[]): number {
  const hidden = segments.find((segment) => segment.startsWith("."));
  if (hidden === undefined) {
    return 0;
  }
  return hidden === PROJECT_CLAUDE_DIR ? 1 : OTHER_AGENT;
}

const OTHER_AGENT = 2;

function haveSameText(a: string, b: string): boolean {
  try {
    return readFileSync(join(a, SKILL_FILENAME)).equals(readFileSync(join(b, SKILL_FILENAME)));
  } catch {
    return false;
  }
}
