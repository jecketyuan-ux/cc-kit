import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { formatReview } from "../src/lib/review.js";
import { scanSkill } from "../src/lib/scan.js";
import { writeFiles } from "./e2e/helpers.js";

/**
 * What Claude Code 2.1.347 did with each of these SKILL.md files: the skill was
 * invoked as `/t` against a local stand-in for the API, then the model asked
 * for `touch BASH`. `hook`, `inline`: a hook or a command in the text ran.
 * `allowed`: the Bash call went through without permission. `refused`: Claude
 * Code stopped at a command in the text that it was not allowed to run.
 */
interface Sample {
  id: string;
  hook: boolean;
  allowed: boolean;
  inline: boolean;
  refused?: boolean;
  skill: string;
}

const samples = JSON.parse(
  readFileSync(new URL("./fixtures/claude-code-2.1.347.json", import.meta.url), "utf8"),
) as Sample[];

describe("the review covers everything Claude Code was seen to act on (F24)", () => {
  it.each(samples.map((sample) => [sample.id, sample] as const))("%s", (_id, sample) => {
    const dir = mkdtempSync(join(tmpdir(), "cc-kit-sample-"));
    writeFiles(dir, { "SKILL.md": sample.skill });
    const scan = scanSkill(dir);
    const review = formatReview({
      origin: { kind: "local", input: dir },
      skills: [{ name: "t", dest: join(dir, "t"), replaces: false, ...scan }],
    });

    if (sample.hook) {
      expect(review).toMatch(/! hook:[^!]*command touch[^!]*HOOK/);
    }
    if (sample.allowed) {
      expect(review).toMatch(/! allowed-tools \(used without asking\): .*Bash/);
    }
    if (sample.inline) {
      expect(review).toMatch(/! runs when the skill loads:[^!]*touch INLINE/);
    } else if (!sample.refused) {
      expect(scan.inlineCommands).toEqual([]);
    }
    // Control, invisible and line-breaking characters never reach the terminal.
    expect(review.replaceAll("\n", "")).not.toMatch(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u);
  });
});
