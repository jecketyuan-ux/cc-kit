export { type DoctorOptions, type DoctorReport, runDoctor } from "./commands/doctor.js";
export { type InitOptions, type InitResult, initProject, mergeHooksIntoSettings } from "./commands/init.js";
export {
  addSkill,
  ConfirmationRequiredError,
  InstallCancelledError,
  listSkills,
  removeSkill,
  type SkillAddOptions,
  type SkillAddResult,
} from "./commands/skill.js";
export {
  DESCRIPTION_MAX_LENGTH,
  FrontmatterParseError,
  NAME_MAX_LENGTH,
  NAME_PATTERN,
  parseSkillMarkdown,
  setFrontmatterName,
  validateFrontmatter,
  validateSkillMarkdown,
} from "./lib/frontmatter.js";
export {
  parseSettingsJson,
  SettingsParseError,
  validateHooksShape,
} from "./lib/hooks.js";
export {
  findClaudeMd,
  getClaudeConfigDir,
  getPersonalSkillsDir,
  getProjectSkillsDir,
} from "./lib/paths.js";
export {
  formatReview,
  type InstallOrigin,
  type InstallReview,
  type SkillReview,
  type SkippedSkill,
} from "./lib/review.js";
export { type SkillScan, scanSkill } from "./lib/scan.js";
export { listPackSkills, listPersonalSkills, listProjectSkills } from "./lib/skills.js";
export { parseSkillSource, type SkillSource } from "./lib/source.js";
export { VERSION } from "./version.js";
export type {
  Diagnostic,
  ParsedSkillMarkdown,
  SkillFrontmatter,
  SkillInfo,
} from "./lib/types.js";
