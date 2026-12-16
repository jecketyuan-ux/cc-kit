import { readFileSync, realpathSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { CLAUDE_MD, getClaudeConfigDir, PROJECT_CLAUDE_DIR } from "./paths.js";

const AGENTS_MD = "AGENTS.md";
/** Such as `@AGENTS.md` or `@../AGENTS.md`. */
const AGENTS_IMPORT = /(?:^|\s)@\S*AGENTS\.md(?![\w-])/;

/**
 * The file with the instructions for work in `cwd`: the closest CLAUDE.md or
 * AGENTS.md, in this folder or one above it. Claude Code 2.1 reads an AGENTS.md
 * only while no CLAUDE.md applies. A CLAUDE.md without text does not count, nor
 * does the user's own in `~/.claude/`.
 */
export function findInstructions(cwd: string = process.cwd()): string | undefined {
  const personal = join(getClaudeConfigDir(), CLAUDE_MD);
  for (let dir = resolve(cwd); ; dir = dirname(dir)) {
    const found = [CLAUDE_MD, AGENTS_MD]
      .flatMap((name) => [join(dir, name), join(dir, PROJECT_CLAUDE_DIR, name)])
      .find((path) => path !== personal && hasText(path));
    if (found !== undefined || dirname(dir) === dir) {
      return found;
    }
  }
}

export function isAgentsMd(path: string): boolean {
  return basename(path) === AGENTS_MD;
}

/** True if a CLAUDE.md is a link to AGENTS.md or imports it, so that Claude Code reads both. */
export function bringsInAgentsMd(claudeMd: string): boolean {
  return isAgentsMd(realpathSync(claudeMd)) || AGENTS_IMPORT.test(readFileSync(claudeMd, "utf8"));
}

function hasText(path: string): boolean {
  try {
    return readFileSync(path, "utf8").replace(/<!--[\s\S]*?-->/g, "").trim() !== "";
  } catch {
    return false;
  }
}
