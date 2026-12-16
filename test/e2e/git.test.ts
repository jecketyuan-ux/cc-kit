import { spawn } from "node:child_process";
import { chmodSync, existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { createServer, type Socket } from "node:net";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { describe, expect, it } from "vitest";
import { CLI, isWindows, Sandbox, skillMd, writeFiles } from "./helpers.js";

/** A repository with one commit and a linked worktree on branch `feature`. */
function repoWithWorktree(sb: Sandbox): { main: string; worktree: string } {
  const main = sb.path("demo");
  const worktree = sb.path("demo-worktree");
  writeFiles(main, { "README.md": "# demo\n" });
  sb.git(["init", "--quiet", "--initial-branch", "main"], main);
  sb.git(["add", "--all"], main);
  sb.git(["commit", "--quiet", "--message", "base"], main);
  sb.git(["worktree", "add", "--quiet", "-b", "feature", worktree], main);
  return { main, worktree };
}

function installHook(repo: string, name: string, source: string): void {
  const hook = join(repo, ".git", "hooks", name);
  const posix = (path: string): string => path.replace(/\\/g, "/");
  // Git for Windows would take `owner/repo#sha:` for a list of paths and convert it.
  writeFileSync(
    hook,
    `#!/bin/sh\nexport MSYS_NO_PATHCONV=1\n"${posix(process.execPath)}" "${posix(CLI)}" skill add "${source}" --yes > "$TMPDIR/hook.log" 2>&1\necho "exit $?" >> "$TMPDIR/hook.log"\n`,
  );
  chmodSync(hook, 0o755);
}

describe("git runs apart from the repository cc-kit is called from (F22)", () => {
  it.each(["post-commit", "pre-commit"])("leaves HEAD and the index alone when a %s hook installs a skill", (hook) => {
    const sb = new Sandbox();
    const external = sb.repo("acme/external", { "SKILL.md": skillMd("external", "from another repository") });
    const { main, worktree } = repoWithWorktree(sb);
    // Claude Code's project files are untracked here, so the commit only holds a.txt.
    writeFileSync(join(main, ".git", "info", "exclude"), ".claude/\n");
    installHook(main, hook, `acme/external#${sb.head(external)}:`);

    writeFiles(worktree, { "a.txt": "my work\n" });
    sb.git(["add", "a.txt"], worktree);
    sb.git(["commit", "--quiet", "--message", "my work"], worktree);

    expect(readFileSync(join(sb.tmp, "hook.log"), "utf8")).toContain("exit 0");
    expect(sb.git(["log", "-1", "--format=%s"], worktree)).toBe("my work");
    expect(sb.git(["symbolic-ref", "--short", "HEAD"], worktree)).toBe("feature");
    expect(sb.git(["status", "--porcelain"], worktree)).toBe("");
    expect(sb.git(["ls-tree", "--name-only", "HEAD"], worktree).split("\n")).toEqual(["README.md", "a.txt"]);
    expect(existsSync(join(worktree, ".claude/skills/external/SKILL.md"))).toBe(true);
  });

  it("ignores GIT_DIR, GIT_WORK_TREE and GIT_INDEX_FILE from the environment", () => {
    const sb = new Sandbox();
    sb.repo("acme/external", { "SKILL.md": skillMd("external", "from another repository") });
    const { main } = repoWithWorktree(sb);
    const head = sb.head(main);
    Object.assign(sb.env, {
      GIT_DIR: join(main, ".git"),
      GIT_WORK_TREE: main,
      GIT_INDEX_FILE: join(main, ".git", "index"),
    });

    const result = sb.run(["skill", "add", "acme/external", "--yes"]);
    expect(result.status, result.output).toBe(0);
    for (const name of ["GIT_DIR", "GIT_WORK_TREE", "GIT_INDEX_FILE"]) {
      delete sb.env[name];
    }
    expect(sb.head(main)).toBe(head);
    expect(sb.git(["status", "--porcelain"], main)).toBe("");
    expect(readdirSync(main).sort()).toEqual([".git", "README.md"]);
  });
});

describe("git that never answers (F28)", () => {
  // Windows has no SIGTERM; `kill` there ends the process without running handlers.
  it.skipIf(isWindows)("stops git, cleans up and exits soon after SIGTERM", async () => {
    const sockets: Socket[] = [];
    const server = createServer((socket) => sockets.push(socket));
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const address = server.address();
    const port = typeof address === "object" && address ? address.port : 0;
    const sb = new Sandbox();
    try {
      for (const url of [`git://127.0.0.1:${port}/x`, `http://127.0.0.1:${port}/x.git`]) {
        const connected = sockets.length;
        const child = spawn(process.execPath, [CLI, "skill", "add", url, "--yes"], { cwd: sb.project, env: sb.env });
        let stderr = "";
        child.stderr.setEncoding("utf8").on("data", (chunk: string) => (stderr += chunk));
        const exited = new Promise<number | null>((resolve) => child.on("exit", resolve));
        while (sockets.length === connected) {
          await new Promise((resolve) => setTimeout(resolve, 20));
        }
        const socketClosed = new Promise<void>((resolve) => sockets.at(-1)?.on("close", () => resolve()).resume());

        const sent = Date.now();
        child.kill("SIGTERM");
        expect(await exited, stderr).toBe(130);
        expect(Date.now() - sent).toBeLessThan(5_000);
        expect(stderr).toContain("Interrupted; nothing was installed.");
        expect(sb.leftoverClones()).toEqual([]);
        // The process that held the connection (git, git-remote-http) is gone too.
        await socketClosed;
      }
    } finally {
      for (const socket of sockets) {
        socket.destroy();
      }
      server.close();
    }
  });
});

describe("credentials in a URL (F29)", () => {
  it("appear neither in the output nor in the installed skill", () => {
    const sb = new Sandbox();
    sb.repo("acme/private", { "SKILL.md": skillMd("private", "needs a token"), "run.sh": "#!/bin/sh\n" });
    // Stands in for a server that accepts the credentials.
    Object.assign(sb.env, {
      GIT_CONFIG_COUNT: "3",
      GIT_CONFIG_KEY_2: `url.${pathToFileURL(sb.github).href}/.insteadOf`,
      GIT_CONFIG_VALUE_2: "https://robot:s3cr3t@github.com/",
    });
    const url = "https://robot:s3cr3t@github.com/acme/private.git";

    const quote = isWindows ? '"' : "'";

    const refused = sb.run(["skill", "add", url]);
    expect(refused.status).toBe(1);
    expect(refused.stderr).toContain("Review: 1 skill from https://***@github.com/acme/private.git, commit ");
    expect(refused.stderr).toContain(`cc-kit skill add ${quote}https://***@github.com/acme/private.git${quote} --yes`);
    expect(refused.stderr).toContain("(the credentials in the URL are hidden here)");

    const installed = sb.run(["skill", "add", url, "--yes"]);
    expect(installed.status, installed.output).toBe(0);
    const failures = [
      url.replace(".git", "-missing.git"),
      `${url}#no/such/path`,
      `${url}#no-such-branch:`,
      "https://robot:s3cr3t@github.com/acme",
      "git+https://robot:s3cr3t@github.com/acme/private",
      "https://github.com/acme/private/issues?token=s3cr3t",
      "https://github.com/acme/missing.git?private_token=s3cr3t",
    ].map((source) => sb.run(["skill", "add", source, "--yes"]));

    for (const result of failures) {
      expect(result.status, result.output).toBe(1);
    }
    const output = [refused, installed, ...failures].map((result) => result.output).join("\n");
    expect(output).not.toContain("s3cr3t");
    for (const file of readdirSync(sb.path(".claude"), { recursive: true, withFileTypes: true })) {
      if (file.isFile()) {
        expect(readFileSync(join(file.parentPath, file.name), "utf8")).not.toContain("s3cr3t");
      }
    }
  });
});
