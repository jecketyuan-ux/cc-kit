import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { displayPath, errorMessage, isDirectory } from "../lib/fs.js";
import { parseSettingsJson, validateHooksShape } from "../lib/hooks.js";
import { findInstructions, isAgentsMd } from "../lib/instructions.js";
import { getPacksRoot, getProjectClaudeDir, getProjectSettingsPath } from "../lib/paths.js";
import { countBySeverity, formatDiagnostic, hasErrors } from "../lib/report.js";
import {
  listPackSkills,
  listPersonalSkills,
  listProjectSkills,
} from "../lib/skills.js";
import type { Diagnostic, SkillInfo } from "../lib/types.js";

export interface DoctorOptions {
  cwd?: string;
  global?: boolean;
  packs?: boolean;
}

export interface DoctorReport {
  diagnostics: Diagnostic[];
  skills: SkillInfo[];
  ok: boolean;
}

/** Check a project. A part that it does not use is only an `info`: everything in `.claude/` is optional. */
export function runDoctor(options: DoctorOptions = {}): DoctorReport {
  const cwd = options.cwd ?? process.cwd();
  if (!isDirectory(cwd)) {
    throw new Error(`"${displayPath(cwd)}" is not a folder`);
  }
  const diagnostics: Diagnostic[] = [];
  const skills: SkillInfo[] = [];
  const info = (code: string, message: string, path?: string): void => {
    diagnostics.push({ severity: "info", code, message, path });
  };

  const claudeDir = getProjectClaudeDir(cwd);
  if (!existsSync(claudeDir)) {
    info("missing-claude-dir", "no .claude/ directory; `cc-kit init` creates one", claudeDir);
  }

  const instructions = findInstructions(cwd);
  if (instructions === undefined) {
    info("missing-claude-md", "no CLAUDE.md or AGENTS.md with instructions for this project");
  } else {
    const code = isAgentsMd(instructions) ? "agents-md-ok" : "claude-md-ok";
    info(code, "found project instructions", instructions);
  }

  const settingsPath = getProjectSettingsPath(cwd);
  if (!existsSync(settingsPath)) {
    info("missing-settings", "no .claude/settings.json", settingsPath);
  } else {
    try {
      const { document } = parseSettingsJson(readFileSync(settingsPath, "utf8"));
      diagnostics.push(...validateHooksShape(document.hooks, settingsPath));
    } catch (error) {
      diagnostics.push({
        severity: "error",
        code: "invalid-settings-json",
        message: errorMessage(error),
        path: settingsPath,
      });
    }
  }

  const projectSkills = listProjectSkills(cwd);
  skills.push(...projectSkills);
  if (projectSkills.length === 0) {
    info("no-project-skills", "no project skills in .claude/skills/");
  }
  for (const skill of projectSkills) {
    diagnostics.push(...skill.diagnostics);
    if (skill.diagnostics.length === 0) {
      info("skill-ok", `skill "${skill.name}" looks valid`, skill.skillFile);
    }
  }

  if (options.global) {
    const personal = listPersonalSkills();
    skills.push(...personal);
    if (personal.length === 0) {
      info("no-personal-skills", "no personal skills in ~/.claude/skills/");
    }
    for (const skill of personal) {
      diagnostics.push(...skill.diagnostics);
      if (skill.diagnostics.length === 0) {
        info("skill-ok", `personal skill "${skill.name}" looks valid`, skill.skillFile);
      }
    }
  }

  const checkPacks = options.packs ?? true;
  if (checkPacks) {
    const localPacks = join(cwd, "packs");
    const bundled = getPacksRoot();
    const packRoots = new Set<string>([localPacks]);
    if (bundled !== localPacks) {
      // When doctor runs inside the cc-kit repo, cwd/packs is the bundled pack.
      // Elsewhere, still validate the packaged starter skills so `skill add` sources stay honest.
      packRoots.add(bundled);
    }
    for (const root of packRoots) {
      const packs = listPackSkills(root);
      skills.push(...packs);
      for (const skill of packs) {
        diagnostics.push(...skill.diagnostics);
        if (skill.diagnostics.length === 0) {
          info("pack-skill-ok", `pack skill "${skill.name}" looks valid`, skill.skillFile);
        }
      }
    }
  }

  return {
    diagnostics,
    skills,
    ok: !hasErrors(diagnostics),
  };
}

export function printDoctorReport(report: DoctorReport): void {
  const visible = report.diagnostics.filter((d) => d.severity !== "info");
  const infos = report.diagnostics.filter((d) => d.severity === "info");

  for (const diag of visible) {
    console.log(formatDiagnostic(diag));
  }
  for (const diag of infos) {
    console.log(formatDiagnostic(diag));
  }

  const counts = countBySeverity(report.diagnostics);
  const broken = report.skills.filter((skill) => !skill.valid).length;
  const ok = report.skills.filter((skill) => skill.diagnostics.length === 0).length;
  const warned = report.skills.length - ok - broken;
  console.log("");
  console.log(`Checked ${report.skills.length} skill(s): ${ok} ok, ${warned} with warnings, ${broken} broken.`);
  console.log(`${counts.error} error(s), ${counts.warning} warning(s).`);
  if (warned > 0) {
    console.log(
      "Claude Code loads a skill in spite of warnings about its SKILL.md; they are deviations from the Agent Skills spec.",
    );
  }

  if (!report.ok) {
    console.log("Doctor failed. Fix broken skills (and hook/settings errors) and re-run.");
  } else {
    console.log("Doctor passed.");
  }
}
