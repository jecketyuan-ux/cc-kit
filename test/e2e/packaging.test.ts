import { execSync, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, symlinkSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { describe, expect, it } from "vitest";
import { VERSION } from "../../src/version.js";
import { isWindows, REPO_ROOT, Sandbox } from "./helpers.js";

/**
 * Put the files that `npm publish` would upload into `node_modules/<name>`, with
 * nothing but the declared dependencies next to them. Returns the folder.
 */
function installPacked(sb: Sandbox, name: string): string {
  const npm = { cwd: REPO_ROOT, env: sb.env, encoding: "utf8" as const };
  const tarball = execSync(`npm pack --silent --pack-destination "${sb.root}"`, npm).trim();
  execSync(`tar -xzf "${tarball}"`, { cwd: sb.root });
  const modules = join(sb.root, "node_modules");
  const install = join(modules, name);
  mkdirSync(dirname(install), { recursive: true });
  renameSync(join(sb.root, "package"), install);
  const manifest = JSON.parse(readFileSync(join(install, "package.json"), "utf8"));
  for (const dependency of Object.keys(manifest.dependencies)) {
    symlinkSync(join(REPO_ROOT, "node_modules", dependency), join(modules, dependency), isWindows ? "junction" : "dir");
  }
  writeFileSync(join(install, "package.json"), JSON.stringify({ ...manifest, name }));
  return install;
}

describe("the published package (F21, F43)", () => {
  it("holds what it needs, and nothing else", () => {
    const sb = new Sandbox();
    const install = installPacked(sb, "@jecket_ai/cc-kit");
    expect(readdirSync(install).sort()).toEqual(["CHANGELOG.md", "LICENSE", "README.md", "dist", "package.json", "packs"]);
    expect(readdirSync(join(install, "packs/starter")).sort()).toEqual(["commit-message", "pr-review", "typescript-hygiene"]);

    const cli = join(install, "dist/cli.js");
    expect(sb.run(["--version"], { cli }).stdout.trim()).toBe(VERSION);
    for (const args of [["init"], ["skill", "add", "pr-review"], ["skill", "list"], ["doctor"], ["skill", "remove", "pr-review"]]) {
      const result = sb.run(args, { cli });
      expect(result.status, `${args.join(" ")}: ${result.output}`).toBe(0);
    }

    const program = 'import * as api from "@jecket_ai/cc-kit"; console.log(api.VERSION, typeof api.addSkill, api.runDoctor({ cwd: "." }).ok)';
    const library = spawnSync(process.execPath, ["--input-type=module", "--eval", program], {
      cwd: sb.project,
      env: sb.env,
      encoding: "utf8",
    });
    expect(library.stdout.trim(), library.stderr).toBe(`${VERSION} function true`);
  });

  it("finds the starter pack under another package name, run from an unrelated directory", () => {
    const sb = new Sandbox();
    const install = installPacked(sb, "@someone/kit-fork");
    const result = sb.run(["skill", "add", "typescript-hygiene"], { cli: join(install, "dist/cli.js") });
    expect(result.status, result.output).toBe(0);
    expect(existsSync(sb.path(".claude/skills/typescript-hygiene/SKILL.md"))).toBe(true);
    expect(result.stdout).toMatch(/kit-fork[\\/]packs[\\/]starter[\\/]typescript-hygiene/);
  });
});
