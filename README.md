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
- cc-kit's example hooks are **merged** into `.claude/settings.json`. Permissions, env, other hooks, and every other key are kept, and running it again adds nothing new. A `settings.json` that is not valid JSON is never touched; `init` stops and changes nothing.
- Every file that changes is first copied to `<file>.bak` (then `.bak.1`, `.bak.2`, …).

## Commands

| Command | What it does |
| --- | --- |
| `cc-kit init` | Create `.claude/`, a starter `CLAUDE.md`, example hooks in `settings.json`, and `.claude/skills/hello-cc-kit/` |
| `cc-kit skill list` | List project skills (`.claude/skills/`) and personal skills (`~/.claude/skills/`) |
| `cc-kit skill add <source>` | Install skills from a local path, the starter pack, GitHub, or any git URL (see below) |
| `cc-kit skill remove <name>` | Delete an installed skill directory |
| `cc-kit doctor` | Validate `SKILL.md` frontmatter and hooks JSON; exit `1` if a skill or settings file is broken |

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

A source can hold one skill or many: cc-kit installs the skill at the given path, or every `*/SKILL.md` and `*/*/SKILL.md` below it. A skill at the root of a repository is named after the `name` in its `SKILL.md`. `--name` installs a single skill under another name and rewrites `name` in the installed copy to match (your source is not changed).

How an install works:

1. The skill is copied to a staging area next to `skills/` (`.claude/.cc-kit/`, removed afterwards) and validated there. Nothing in `skills/` changes until every skill in the source has passed. If any skill is invalid, or already installed and `--force` is not set, nothing is installed and every problem is listed at once.
2. **Review.** For git sources, and for any skill that ships scripts, executable files, `hooks`, or `allowed-tools`, cc-kit lists them and asks before installing. Run non-interactively (CI, pipes), it refuses and prints the command to re-run with `--yes`. Starter pack and local skills without any of these install without a prompt.
3. The staged skills are moved into place. With `--force`, the existing skill is moved aside first and put back if anything fails.

Installs into the same skills directory take turns. A second `cc-kit skill add` waits up to 15 seconds for the first to finish (for example while the first waits for your confirmation), then stops and names the lock file.

Symlinks inside a skill are kept as relative links. A skill with a link pointing outside its own directory is refused. Symlinked skill directories in `.claude/skills/` are listed and checked like any other.

## Skills and hooks (as Claude Code sees them)

A skill is a directory with a `SKILL.md` file: YAML frontmatter plus markdown instructions ([Agent Skills spec](https://agentskills.io/specification), [Claude Code skills](https://code.claude.com/docs/en/custom-skills)).

| Scope | Path |
| --- | --- |
| Project | `.claude/skills/<name>/SKILL.md` |
| Personal | `~/.claude/skills/<name>/SKILL.md` |

Required frontmatter for `cc-kit doctor`:

- `name` — kebab-case, ≤64 characters, must match the directory name
- `description` — what the skill does and when to use it, ≤1024 characters

Project memory can live at `./CLAUDE.md` or `.claude/CLAUDE.md`. Shared hooks live under `hooks` in `.claude/settings.json`: event name → matcher groups → handlers (`type` + `command` / `url` / …). See the [hooks reference](https://code.claude.com/docs/en/hooks).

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

See [CONTRIBUTING.md](CONTRIBUTING.md). Changelog: [CHANGELOG.md](CHANGELOG.md).

## 中文

cc-kit 是给 Claude Code 用的本地工具：`init` 生成 `.claude/`（`CLAUDE.md`、示例 hooks、示例 skill；`--force` 时把 hooks 合并进已有 settings.json，保留其他配置并写 `.bak` 备份）；`skill list|add|remove` 管理项目或个人 skill（默认 `.claude/skills/`，`--global` 写到 `~/.claude/skills/`）。`skill add` 支持本地路径（也可直接指向 `SKILL.md` 文件）、内置包名、`owner/repo#ref:path`、GitHub 网页链接和 git URL，可用 commit SHA 锁定版本；先在暂存区校验，全部通过才落盘，失败自动回滚；来自 git 或带脚本、hooks、allowed-tools 的 skill 会先列出审查清单并要求确认，非交互环境需加 `--yes`；同一目录的多个安装会排队，最多等 15 秒；`doctor` 检查 `SKILL.md` 的 YAML 头信息（`name`、`description`）和 hooks JSON 结构，skill 损坏时返回非 0。`packs/starter/` 里有 pr-review、commit-message、typescript-hygiene。不采集数据、不需要 API Key 或 Anthropic 登录，只动本地文件。

```bash
npx @jecket_ai/cc-kit init
npx @jecket_ai/cc-kit skill add pr-review
npx @jecket_ai/cc-kit doctor
```

## License

[MIT](LICENSE)
