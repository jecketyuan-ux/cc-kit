import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { backupFile, displayPath, ensureDir, errorMessage } from "../lib/fs.js";
import { bringsInAgentsMd, findInstructions, isAgentsMd } from "../lib/instructions.js";
import {
  CLAUDE_MD,
  findClaudeMd,
  getProjectClaudeDir,
  getProjectSettingsPath,
  getProjectSkillsDir,
  SKILL_FILENAME,
} from "../lib/paths.js";
import { DEFAULT_CLAUDE_MD } from "../templates/claude-md.js";
import { EXAMPLE_SKILL_MD, EXAMPLE_SKILL_NAME } from "../templates/example-skill.js";
import { DEFAULT_SETTINGS_JSON } from "../templates/settings.js";

export interface InitOptions {
  cwd?: string;
  /**
   * Update files that already exist: CLAUDE.md and the example skill are
   * replaced, and cc-kit's hooks are merged into settings.json. Every changed
   * file is copied to `<file>.bak` first.
   */
  force?: boolean;
}

export interface InitResult {
  created: string[];
  overwritten: string[];
  /** settings.json files that received cc-kit's hooks; other keys are kept. */
  merged: string[];
  /** Existing files left alone because `force` was not set. */
  skipped: string[];
  /** Existing files that already matched what `force` would write. */
  unchanged: string[];
  /** Why CLAUDE.md was not written or changed, when that has to do with AGENTS.md. */
  notices: string[];
  backups: { path: string; backup: string }[];
}

export function initProject(options: InitOptions = {}): InitResult {
  const cwd = options.cwd ?? process.cwd();
  const force = Boolean(options.force);
  const result: InitResult = {
    created: [],
    overwritten: [],
    merged: [],
    skipped: [],
    unchanged: [],
    notices: [],
    backups: [],
  };

  const claudeDir = getProjectClaudeDir(cwd);
  const skillsDir = getProjectSkillsDir(cwd);
  const settingsPath = getProjectSettingsPath(cwd);
  const exampleSkillPath = join(skillsDir, EXAMPLE_SKILL_NAME, SKILL_FILENAME);

  // Work out the settings merge before writing anything, so a settings.json
  // that cannot be merged stops init with no changes made.
  let mergedSettings: string | undefined;
  if (force && existsSync(settingsPath)) {
    mergedSettings = mergeHooksIntoSettings(readFileSync(settingsPath, "utf8"), DEFAULT_SETTINGS_JSON, settingsPath);
  }

  ensureDir(claudeDir);
  ensureDir(skillsDir);

  writeClaudeMd(result, cwd, force);

  if (mergedSettings === undefined) {
    writeManagedFile(result, settingsPath, DEFAULT_SETTINGS_JSON, force);
  } else if (mergedSettings === readFileSync(settingsPath, "utf8")) {
    result.unchanged.push(settingsPath);
  } else {
    result.backups.push({ path: settingsPath, backup: backupFile(settingsPath) });
    writeFileSync(settingsPath, mergedSettings, "utf8");
    result.merged.push(settingsPath);
  }

  writeManagedFile(result, exampleSkillPath, EXAMPLE_SKILL_MD, force);
  return result;
}

/**
 * Update the CLAUDE.md the project already has (root or .claude/), never add a
 * second one. A project whose instructions are in AGENTS.md gets none: Claude
 * Code would stop reading AGENTS.md.
 */
function writeClaudeMd(result: InitResult, cwd: string, force: boolean): void {
  const existing = findClaudeMd(cwd);
  const instructions = findInstructions(cwd);
  if (instructions !== undefined && isAgentsMd(instructions)) {
    result.notices.push(
      `no CLAUDE.md written: Claude Code reads ${displayPath(instructions)} here, and would stop doing so if there were a CLAUDE.md`,
    );
  } else if (existing !== undefined && bringsInAgentsMd(existing)) {
    result.notices.push(`kept ${displayPath(existing)} as it is: it brings in AGENTS.md`);
  } else {
    writeManagedFile(result, existing ?? join(getProjectClaudeDir(cwd), CLAUDE_MD), DEFAULT_CLAUDE_MD, force);
  }
}

function writeManagedFile(result: InitResult, path: string, contents: string, force: boolean): void {
  if (!existsSync(path)) {
    ensureDir(dirname(path));
    writeFileSync(path, contents, "utf8");
    result.created.push(path);
    return;
  }
  if (!force) {
    result.skipped.push(path);
    return;
  }
  if (readFileSync(path, "utf8") === contents) {
    result.unchanged.push(path);
    return;
  }
  result.backups.push({ path, backup: backupFile(path) });
  writeFileSync(path, contents, "utf8");
  result.overwritten.push(path);
}

type JsonObject = Record<string, unknown>;

function isJsonObject(value: unknown): value is JsonObject {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

/**
 * Add the template's hook groups to an existing settings.json. A group is
 * skipped when the same event already has a group with the same matcher that
 * contains the same handlers. Every other key is kept as is. Returns the new
 * file text (unchanged text when nothing needed adding).
 */
export function mergeHooksIntoSettings(existingText: string, templateText: string, path = "settings.json"): string {
  let existing: unknown;
  try {
    existing = JSON.parse(existingText);
  } catch (error) {
    throw new Error(
      `${path} is not valid JSON (${errorMessage(error)}). Fix it or move it aside, then re-run \`cc-kit init --force\`. Nothing was changed.`,
    );
  }
  if (!isJsonObject(existing)) {
    throw new Error(`${path} must contain a JSON object. Nothing was changed.`);
  }
  const templateHooks = readTemplateHooks(templateText);

  const currentHooks = existing.hooks ?? {};
  if (!isJsonObject(currentHooks)) {
    throw new Error(`"hooks" in ${path} is not an object, so cc-kit cannot merge into it. Nothing was changed.`);
  }

  const hooks: JsonObject = { ...currentHooks };
  let changed = false;
  for (const [event, groups] of Object.entries(templateHooks)) {
    const current = hooks[event];
    if (current !== undefined && !Array.isArray(current)) {
      throw new Error(`"hooks.${event}" in ${path} is not an array, so cc-kit cannot merge into it. Nothing was changed.`);
    }
    const list: unknown[] = current ? [...current] : [];
    for (const group of groups) {
      if (!list.some((candidate) => coversGroup(candidate, group))) {
        list.push(group);
        changed = true;
      }
    }
    hooks[event] = list;
  }

  if (!changed) {
    return existingText;
  }
  return `${JSON.stringify({ ...existing, hooks }, null, 2)}\n`;
}

/** The template's `hooks` as event → matcher groups. A template without `hooks` merges nothing. */
function readTemplateHooks(templateText: string): Record<string, JsonObject[]> {
  let template: unknown;
  try {
    template = JSON.parse(templateText);
  } catch (error) {
    throw new Error(`The hooks template is not valid JSON (${errorMessage(error)})`);
  }
  const hooks = isJsonObject(template) ? (template.hooks ?? {}) : undefined;
  if (!isJsonObject(hooks)) {
    throw new Error("The hooks template must be a JSON object whose `hooks` is an object");
  }
  for (const [event, groups] of Object.entries(hooks)) {
    if (!Array.isArray(groups) || !groups.every(isJsonObject)) {
      throw new Error(`The hooks template's "hooks.${event}" must be an array of matcher groups`);
    }
  }
  return hooks as Record<string, JsonObject[]>;
}

function coversGroup(candidate: unknown, group: JsonObject): boolean {
  if (!isJsonObject(candidate) || (candidate.matcher ?? "") !== (group.matcher ?? "")) {
    return false;
  }
  const handlers = Array.isArray(candidate.hooks) ? candidate.hooks : [];
  const wanted = Array.isArray(group.hooks) ? group.hooks : [];
  return wanted.every(
    (want) =>
      isJsonObject(want) &&
      handlers.some((have) => isJsonObject(have) && have.type === want.type && have.command === want.command),
  );
}

export function printInitResult(result: InitResult): void {
  const backupOf = new Map(result.backups.map((entry) => [entry.path, entry.backup]));
  const suffix = (path: string): string => {
    const backup = backupOf.get(path);
    return backup ? ` (backup: ${displayPath(backup)})` : "";
  };
  for (const path of result.created) {
    console.log(`✓ created ${displayPath(path)}`);
  }
  for (const path of result.overwritten) {
    console.log(`✓ overwrote ${displayPath(path)}${suffix(path)}`);
  }
  for (const path of result.merged) {
    console.log(`✓ merged cc-kit hooks into ${displayPath(path)}; other settings kept${suffix(path)}`);
  }
  for (const notice of result.notices) {
    console.log(`• ${notice}`);
  }
  for (const path of result.unchanged) {
    console.log(`• unchanged ${displayPath(path)}`);
  }
  for (const path of result.skipped) {
    console.log(`• skipped ${displayPath(path)} (already exists; --force updates it and keeps a .bak copy)`);
  }
  if (result.created.length + result.overwritten.length + result.merged.length === 0) {
    console.log("Nothing to do. .claude/ is already initialized.");
  }
}
