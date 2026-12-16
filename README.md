# cc-kit

**Claude Code Kit** — a local CLI to bootstrap, install, and validate [Claude Code](https://code.claude.com/docs/en/custom-skills) skills, hooks, and `CLAUDE.md`.

It only reads and writes files on disk. There is no telemetry, no API key, and no Anthropic login. It is not an API proxy.

## Install

```bash
# one-shot
npx @jecket_ai/cc-kit --help

# or global
npm install -g @jecket_ai/cc-kit
cc-kit --help
```

The npm package is `@jecket_ai/cc-kit`, and it installs the `cc-kit` command. Any unscoped `cc-kit` or `cckit` package on npm is an unrelated project.

From a clone of this repo:

```bash
npm install
npm run build
node dist/cli.js --help
```

Requires Node.js 22+. `skill add` from GitHub or another git host also needs `git`.

## Quickstart

```bash
cd your-project
npx @jecket_ai/cc-kit init
npx @jecket_ai/cc-kit skill add pr-review
npx @jecket_ai/cc-kit doctor
```

`init` is idempotent: files that already exist are left alone. With `--force` it updates them instead:

- `CLAUDE.md` is replaced in place, wherever it already lives (repo root or `.claude/`). A second copy is never created.
- cc-kit's example hook is **merged** into `.claude/settings.json`. Permissions, env, other hooks, and every other key are kept, and running it again adds nothing new. A `settings.json` that is not valid JSON is never touched; `init` stops and changes nothing.
- Every file that changes is first copied to `<file>.bak` (then `.bak.1`, `.bak.2`, …).

Claude Code reads `AGENTS.md` only while a project has no `CLAUDE.md`. So `init` writes no `CLAUDE.md` when the instructions are in `AGENTS.md`, and never replaces a `CLAUDE.md` that imports `AGENTS.md` or is a link to it.

## Commands

| Command | What it does |
| --- | --- |
| `cc-kit init` | Create `.claude/`, a starter `CLAUDE.md`, an example hook in `settings.json`, and `.claude/skills/hello-cc-kit/` |
| `cc-kit skill list` | List project skills (`.claude/skills/`) and personal skills (`~/.claude/skills/`) |
| `cc-kit skill add <source>` | Install skills from a local path, the starter pack, GitHub, or any git URL (see below) |
| `cc-kit skill remove <name>` | Delete an installed skill directory |
| `cc-kit doctor` | Check skills, hooks, and settings; exit `1` if one is broken ([what it reports](#what-doctor-reports)) |

Useful flags:

```bash
cc-kit init --force                          # update existing files, keeping .bak copies
cc-kit skill add pr-review --global          # ~/.claude/skills/
cc-kit skill add ./vendor/helper --name my-helper
cc-kit skill add org/repo#v1.2.0:skills/foo --yes
cc-kit skill remove hello-cc-kit
cc-kit doctor --global                       # also check personal skills
```

cc-kit honors `CLAUDE_CONFIG_DIR` the same way Claude Code does when resolving `~/.claude`.

## Adding skills

`<source>` can be any of these:

| Source | Example | Notes |
| --- | --- | --- |
| Local path | `./my-skill`, `../shared/skills`, `~/skills/foo`, `tools/foo`, `./my-skill/SKILL.md` | Anything starting with `.`, `/`, `~` (or a Windows path) is always local and never looked up on GitHub. `dir/sub` is local when that directory exists. A path to a `SKILL.md` file installs the directory that holds it. |
| Starter pack | `pr-review` | A bare name from `packs/starter/`. |
| GitHub shorthand | `owner/repo`, `github:owner/repo` | Add `#ref:path`, `#ref:` or `#path`, e.g. `owner/repo#v1.2.0:skills/foo`. |
| GitHub URL | `https://github.com/owner/repo/tree/main/skills/foo` | `/tree/` and `/blob/` URLs work. For a branch name containing `/`, use `#ref:path` instead. |
| Git URL | `git@host:team/skills.git#main:foo`, `https://host/x.git` | Any URL `git clone` accepts. |

A ref can be a branch, a tag, or a commit SHA (full or abbreviated) to pin an exact version. The output names the commit that was installed.

A source can hold one skill or many. If the folder has a `SKILL.md`, that skill is installed; otherwise every skill up to 6 folders below it, also in `.claude/skills/` and other hidden folders.

- Dependencies (`node_modules`, `site-packages`) and test folders (`test`, `tests`, `fixtures`, …) are skipped. To install a skill from one of them, give its path.
- Of several skills with the same folder name, one is installed. One in a plain folder goes before one in `.claude/`, and that before copies for other agents.
- A skill at the root of a repository is named after the `name` in its `SKILL.md`.
- `--name` installs a single skill under another name and rewrites `name` in the installed copy to match. Your source is not changed.

### How an install works

1. **Staging.** The skills are copied to a staging area next to `skills/` (`.claude/.cc-kit/`, removed afterwards). Nothing in `skills/` changes before step 3. Left out are `.env` files, virtual environments, `node_modules`, `__pycache__`, and the skill's own `.claude/` and `.claude-plugin/`. Symlinks inside a skill are kept as relative links.
2. **Review.** For git sources, and for any skill that runs or allows something, cc-kit prints a review and asks before installing. Without a terminal (CI, pipes), it refuses and prints the command to re-run with `--yes`. Other skills from the starter pack or a local path install without a prompt.
3. **Moving into place.** With `--force`, the existing skill is moved aside first and put back if anything fails.

A skill that cannot be installed is skipped, and the output says why: Claude Code does not load skills from a folder with that name, a file cannot be read, or a link points outside the skill or to a missing file. The others are still installed. If a skill is already installed and `--force` is not set, nothing is.

### The review

```text
$ npx @jecket_ai/cc-kit skill add owner/repo
Review: 3 skills from https://github.com/owner/repo.git, commit f55751a38a52
  release-notes → .claude/skills/release-notes
      2 files, 349 B
    ! runs when the skill loads: git log --oneline v1.0.0..HEAD
    ! hook: PostToolUse [Write]: command ./scripts/collect.sh
    ! allowed-tools (used without asking): Bash(git log:*), Read
    ! scripts: scripts/collect.sh
  2 without scripts, hooks or permissions: changelog, commit-style

1 of 3 skills can run commands or skip permission prompts without being asked (listed first).
```

It lists in full what a skill runs or allows: commands in the text that run while it loads, `hooks`, `allowed-tools`, scripts, executable files, programs, bytecode and archives, hidden files, and frontmatter that cannot be parsed. Control and invisible characters are shown as escapes such as `\x1b`, so that a skill cannot change what you see.

The review does not judge. It does not look into scripts, and it does not detect malicious skills. Install only from sources you trust.

### Parallel and interrupted installs

- **Two installs at once** into the same skills directory take turns. The second waits up to 15 seconds (for example while the first waits for your confirmation), then stops and names the lock file.
- **Ctrl-C or SIGTERM** ends an install at once, and nothing is installed or replaced. Only step 3, once begun, is completed.
- **An install that was killed** is put right by the next one, which restores the skills that had been moved aside. If it cannot tell which version you want, it keeps the previous one in `.claude/.cc-kit/kept-…` and says so.
- **A git server that stops answering** is given up after 120 seconds without progress.

## Skills and hooks (as Claude Code sees them)

A skill is a directory with a `SKILL.md` file: YAML frontmatter plus markdown instructions ([Agent Skills spec](https://agentskills.io/specification), [Claude Code skills](https://code.claude.com/docs/en/custom-skills)).

| Scope | Path |
| --- | --- |
| Project | `.claude/skills/<name>/SKILL.md` |
| Personal | `~/.claude/skills/<name>/SKILL.md` |

`skill list` and `doctor` treat a link to a skill directory like the directory itself.

The spec requires two fields:

- `name` — kebab-case, ≤64 characters, must match the directory name
- `description` — what the skill does and when to use it, ≤1024 characters

Project instructions can live at `./CLAUDE.md` or `.claude/CLAUDE.md`, or in `AGENTS.md` if there is no `CLAUDE.md`. Shared hooks live under `hooks` in `.claude/settings.json`: event name → matcher groups → handlers (`type` + `command` / `url` / …). See the [hooks reference](https://code.claude.com/docs/en/hooks).

### What `doctor` reports

| Level | Meaning | Exit code |
| --- | --- | --- |
| `✗ [error]` | Claude Code does not load the skill or ignores fields in its frontmatter, or the hooks or `settings.json` are broken | `1` |
| `! [warning]` | A `SKILL.md` breaks a rule of the spec, but Claude Code loads it. Or the hooks contain something unusual, such as an event that cc-kit does not know | `0` |
| `• [info]` | What was checked, and parts that the project does not use | `0` |

## Starter pack

Curated skills in `packs/starter/`, installable by name:

| Name | Use when |
| --- | --- |
| `pr-review` | Reviewing a pull request or diff |
| `commit-message` | Writing a conventional commit message |
| `typescript-hygiene` | Editing TypeScript with strict hygiene |

```bash
npx @jecket_ai/cc-kit skill add pr-review
npx @jecket_ai/cc-kit skill add commit-message
npx @jecket_ai/cc-kit skill add typescript-hygiene
```

## Develop

```bash
npm install
npm run lint
npm run typecheck
npm test          # unit tests, then end-to-end tests against the built CLI
node dist/cli.js doctor
```

See [CONTRIBUTING.md](CONTRIBUTING.md). Changelog: [CHANGELOG.md](CHANGELOG.md). To report a vulnerability: [SECURITY.md](SECURITY.md).

## 中文

cc-kit 是给 Claude Code 用的本地工具，只动本地文件，不采集数据，也不需要 API Key 或 Anthropic 登录。

- **`init`** 生成 `.claude/`：`CLAUDE.md`、一个示例 hook、一个示例 skill。项目的说明写在 `AGENTS.md` 里时不会生成 `CLAUDE.md`，否则 Claude Code 就不再读 `AGENTS.md`。加 `--force` 会更新已有文件：hook 合并进 `settings.json`，其他配置保留，改动前先写 `.bak` 备份。
- **`skill add`** 支持本地路径、内置包名、`owner/repo#ref:path`、GitHub 网页链接和 git URL，可以用 commit SHA 锁定版本。默认装到 `.claude/skills/`，加 `--global` 装到 `~/.claude/skills/`。
  - 来源里有多个 skill 时，向下找 6 层，包括 `.claude/skills/`，跳过测试目录和依赖目录。
  - 来自 git，或会运行命令、带脚本、hook、`allowed-tools` 的 skill，会先列出清单并要求确认；没有终端时（如 CI）要加 `--yes`。清单只陈述，不判断是否安全。
  - 装不了的单独跳过并说明原因，其余照装。已有同名 skill 又没加 `--force` 时，全部不装。
  - 先放到暂存区，再移到位。失败会回滚；中途被杀掉的，下次安装时恢复。
- **`skill list`**、**`skill remove`** 列出和删除 skill。
- **`doctor`** 检查 skill、hook 和 `settings.json`。Claude Code 不加载的 skill、会被它忽略的字段、损坏的配置算错误，返回 1；只是不合 Agent Skills 规范的算警告，返回 0。

`packs/starter/` 里有 `pr-review`、`commit-message`、`typescript-hygiene` 三个 skill。

```bash
npx @jecket_ai/cc-kit init
npx @jecket_ai/cc-kit skill add pr-review
npx @jecket_ai/cc-kit doctor
```

## License

[MIT](LICENSE)
