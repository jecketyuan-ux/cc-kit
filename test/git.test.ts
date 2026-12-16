import { spawnSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { createServer, type Socket } from "node:net";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { pathToFileURL } from "node:url";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cloneGitSource } from "../src/lib/git.js";
import { isProcessAlive } from "../src/lib/process.js";

const isWindows = process.platform === "win32";
/** These tests wait for real processes, which can take a while on a busy CI machine. */
const SLOW = 30_000;

let root: string;
let tmp: string;

beforeEach(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), "cc-kit-git-")));
  tmp = join(root, "tmp");
  mkdirSync(tmp);
  for (const name of ["TMPDIR", "TEMP", "TMP"]) {
    vi.stubEnv(name, tmp);
  }
});

afterEach(() => {
  vi.unstubAllEnvs();
});

/** Put a shell script named `git` first on PATH. */
function fakeGit(script: string): void {
  const bin = join(root, "bin");
  mkdirSync(bin);
  writeFileSync(join(bin, "git"), `#!/bin/sh\n${script}\n`);
  chmodSync(join(bin, "git"), 0o755);
  vi.stubEnv("PATH", `${bin}${delimiter}${process.env.PATH}`);
}

describe("cloneGitSource", () => {
  it("says so when a repository has no commits", async () => {
    const repo = join(root, "empty");
    expect(spawnSync("git", ["init", "--quiet", repo]).status).toBe(0);
    await expect(cloneGitSource({ url: pathToFileURL(repo).href })).rejects.toThrow(/empty has no commits yet$/);
    expect(readdirSync(tmp)).toEqual([]);
  });

  it("gives up when the server never sends anything", async () => {
    const sockets: Socket[] = [];
    // Windows resets the connection when git is killed.
    const server = createServer((socket) => sockets.push(socket.on("error", () => {})));
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const address = server.address();
    const port = typeof address === "object" && address ? address.port : 0;
    try {
      const url = `git://127.0.0.1:${port}/x`;
      await expect(cloneGitSource({ url }, { idleTimeoutMs: 400 })).rejects.toThrow(
        /^git clone showed no progress for 0\.4 s and was stopped\. .* pass its local path\.$/,
      );
      // Not tried a second time with a full clone, whose error would say "git clone".
      const ref = "0123456789abcdef0123456789abcdef01234567";
      await expect(cloneGitSource({ url, ref }, { idleTimeoutMs: 400 })).rejects.toThrow(/^git fetch showed no progress/);
      expect(readdirSync(tmp)).toEqual([]);
    } finally {
      for (const socket of sockets) {
        socket.destroy();
      }
      server.close();
    }
  }, SLOW);

  describe.skipIf(isWindows)("with a scripted git", { timeout: SLOW }, () => {
    it("waits as long as git reports progress, and leaves progress out of the error", async () => {
      fakeGit(`
if [ "$1" = clone ]; then
  printf "Cloning into 'x'...\\nremote: Enumerating objects: 9, done.        \\n" >&2
  for i in 1 2 3 4 5 6 7 8; do
    printf "Receiving objects:  %s0%% ($i/10), 1.00 MiB | 10.00 KiB/s   \\r" "$i" >&2
    sleep 0.2
  done
  printf "error: RPC failed\\nfatal: cannot reach 'https://user:s3cret@example.com/x/'\\n" >&2
  exit 128
fi`);
      await expect(cloneGitSource({ url: "https://example.com/x" }, { idleTimeoutMs: 1_200 })).rejects.toThrow(
        /^git clone failed: error: RPC failed\nfatal: cannot reach 'https:\/\/\*\*\*@example\.com\/x\/' \(is the URL/,
      );
    });

    it("does not wait for a background process that keeps git's output open", async () => {
      fakeGit(`
case "$1" in
  clone) sleep 20 & echo $! > "${root}/pid" ;;
  rev-parse) echo 0123456789abcdef0123456789abcdef01234567 ;;
esac`);
      const started = Date.now();
      const repo = await cloneGitSource({ url: "https://example.com/x" });
      expect(repo.commit).toBe("0123456789abcdef0123456789abcdef01234567");
      expect(Date.now() - started).toBeLessThan(15_000);
      process.kill(Number(readFileSync(join(root, "pid"), "utf8")));
    });

    it("kills helpers that ignore SIGTERM", async () => {
      fakeGit(`[ "$1" = clone ] || exit 0
trap '' TERM
sh -c 'echo $$ > "${root}/pid"; while :; do sleep 0.1; done'`);
      await expect(cloneGitSource({ url: "https://example.com/x" }, { idleTimeoutMs: 1_000 })).rejects.toThrow(/no progress/);
      const helper = Number(readFileSync(join(root, "pid"), "utf8"));
      await vi.waitFor(() => expect(isProcessAlive(helper)).toBe(false), { timeout: 2_000 });
    });

    it("names the signal when something else ends git", async () => {
      fakeGit(`[ "$1" = clone ] && kill -KILL $$`);
      await expect(cloneGitSource({ url: "https://example.com/x" })).rejects.toThrow(/^git clone was ended by SIGKILL/);
    });
  });

  it("rejects without starting git when already aborted", async () => {
    await expect(
      cloneGitSource({ url: "https://example.invalid/x" }, { signal: AbortSignal.abort() }),
    ).rejects.toThrow();
    expect(readdirSync(tmp)).toEqual([]);
  });
});
