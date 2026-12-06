import { cpSync, existsSync, mkdirSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { isWindows, REPO_ROOT, Sandbox } from "./helpers.js";

describe("packaging (F21)", () => {
  it("finds the starter pack from a renamed install, run from an unrelated directory", () => {
    const sb = new Sandbox();
    const install = join(sb.root, "node_modules", "@someone", "kit-fork");
    mkdirSync(install, { recursive: true });
    cpSync(join(REPO_ROOT, "dist"), join(install, "dist"), { recursive: true });
    cpSync(join(REPO_ROOT, "packs"), join(install, "packs"), { recursive: true });
    const manifest = JSON.parse(readFileSync(join(REPO_ROOT, "package.json"), "utf8"));
    writeFileSync(join(install, "package.json"), JSON.stringify({ ...manifest, name: "@someone/kit-fork" }));
    symlinkSync(join(REPO_ROOT, "node_modules"), join(install, "node_modules"), isWindows ? "junction" : "dir");

    const result = sb.run(["skill", "add", "typescript-hygiene"], { cli: join(install, "dist", "cli.js") });
    expect(result.status, result.output).toBe(0);
    expect(existsSync(sb.path(".claude/skills/typescript-hygiene/SKILL.md"))).toBe(true);
    expect(result.stdout).toMatch(/kit-fork[\\/]packs[\\/]starter[\\/]typescript-hygiene/);
  });
});
