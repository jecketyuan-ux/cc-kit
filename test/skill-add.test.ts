import { existsSync, mkdtempSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { addSkill, ConfirmationRequiredError, InstallCancelledError } from "../src/commands/skill.js";
import type { InstallReview } from "../src/lib/review.js";
import { skillMd, writeFiles } from "./e2e/helpers.js";

function project(files: Record<string, string>): string {
  const cwd = mkdtempSync(join(tmpdir(), "cc-kit-add-"));
  writeFiles(cwd, files);
  return cwd;
}

const withScript = {
  "runner/SKILL.md": skillMd("runner", "ships code"),
  "runner/run.sh": "#!/bin/sh\n",
};

function installed(cwd: string): string[] {
  const dir = join(cwd, ".claude", "skills");
  return existsSync(dir) ? readdirSync(dir) : [];
}

describe("addSkill (library API)", () => {
  it("requires confirmation for skills with scripts unless yes is set", async () => {
    const cwd = project(withScript);
    await expect(addSkill("./runner", { cwd })).rejects.toBeInstanceOf(ConfirmationRequiredError);
    expect(installed(cwd)).toEqual([]);
    expect(existsSync(join(cwd, ".claude", ".cc-kit"))).toBe(false);

    const reviews: InstallReview[] = [];
    const result = await addSkill("./runner", { cwd, yes: true, onReview: (review) => reviews.push(review) });
    expect(result.installed.map((item) => item.name)).toEqual(["runner"]);
    expect(reviews[0]?.skills[0]?.scripts).toEqual(["run.sh"]);
  });

  it("installs nothing when the user declines", async () => {
    const cwd = project(withScript);
    let asked = 0;
    await expect(
      addSkill("./runner", {
        cwd,
        confirm: () => {
          asked += 1;
          return false;
        },
      }),
    ).rejects.toBeInstanceOf(InstallCancelledError);
    expect(asked).toBe(1);
    expect(installed(cwd)).toEqual([]);
  });

  it("installs after the user agrees", async () => {
    const cwd = project(withScript);
    const result = await addSkill("./runner", { cwd, confirm: async () => true });
    expect(result.installed).toEqual([{ name: "runner", dest: join(cwd, ".claude", "skills", "runner"), replaced: false }]);
    expect(result.origin).toMatchObject({ kind: "local", input: "./runner" });
  });

  it("stops before moving anything into place once aborted", async () => {
    const cwd = project(withScript);
    const controller = new AbortController();
    const pending = addSkill("./runner", {
      cwd,
      confirm: () => {
        controller.abort();
        return true;
      },
      signal: controller.signal,
    });
    await expect(pending).rejects.toMatchObject({ name: "InstallCancelledError", interrupted: true });
    expect(installed(cwd)).toEqual([]);
  });

  it("rejects --name for a source with several skills, and duplicate names", async () => {
    const cwd = project({
      "many/a/SKILL.md": skillMd("a", "a"),
      "many/b/SKILL.md": skillMd("b", "b"),
      "dupes/one/same/SKILL.md": skillMd("same", "first"),
      "dupes/two/same/SKILL.md": skillMd("same", "second"),
    });
    await expect(addSkill("./many", { cwd, name: "x" })).rejects.toThrow(/--name needs a single skill/);
    await expect(addSkill("./dupes", { cwd })).rejects.toThrow(/two skills named "same"/);
    expect(installed(cwd)).toEqual([]);
  });

  it("validates --name before doing any work", async () => {
    const cwd = project(withScript);
    await expect(addSkill("./runner", { cwd, name: "Bad Name" })).rejects.toThrow(/Invalid skill name/);
  });
});
