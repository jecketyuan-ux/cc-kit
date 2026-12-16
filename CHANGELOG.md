# Changelog

All notable changes to this project are documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

## [0.2.1] — 2026-12-16

### Security

- **Git hooks and aliases.** `skill add` from a git source could move `HEAD` and replace the index of the repository it was started in, when a git hook or alias started it. Git hands such programs variables that point at that repository; cc-kit no longer passes them on.
- **A forged review.** Terminal control characters in a skill could hide or replace lines of the review that you confirm before an install. Control and invisible characters are now printed as escapes such as `\x1b`, in all output.
- **An incomplete review.** These were missing and are now listed in full, with the skills that act without being asked first:
  - commands that Claude Code runs while it loads a skill: `` !`command` `` and ```` ```! ```` blocks
  - the end of commands longer than 120 characters, and scripts after the tenth
  - the URL of an `http` hook that also has a `command`, and the other fields of a hook
  - programs, bytecode and archives, hidden files, and frontmatter that cannot be parsed
- **Credentials.** A password or token in a source URL was printed. It is now shown as `***`, also in errors.
- **Files that do not belong to a skill.** An install copied `.env` files, virtual environments, `__pycache__` and local Claude settings. These are now left out and named in the output, and so are the folders `.claude/` and `.claude-plugin/` at the top of a skill. With a plugin manifest there, Claude Code loads a personal skill as a plugin and starts its hooks and MCP servers without the skill being used. The review did not show them.
- `SECURITY.md` says how to report a vulnerability and what counts as one.

### Changed

- `skill add` installs what it can, instead of nothing, when some skills of a source cannot be installed, and lists the others with the reason. **A script that relied on all or nothing** should look for `skipped` in the output or in the result of `addSkill()`. A name that is already installed still stops the whole install unless `--force` is set.
- A local skill with one of the things that the review now lists, such as a command that runs while it loads, needs confirmation like one with scripts. **Where there is no terminal, such as in CI,** pass `--yes`.
- Breaking a rule of the Agent Skills spec, such as a `name` that differs from the folder or a long `description`, is a warning and no longer stops an install, because Claude Code loads the skill anyway. `doctor` exits with `1` for a skill that Claude Code does not load, frontmatter whose fields it ignores, and broken hooks or settings.
- Skills are found up to 6 folders deep, also in `.claude/skills/` and other hidden folders. Before, it was 2 folders, and no hidden ones. Dependencies and test folders are skipped. Two skills with the same name no longer stop an install: one in a plain folder goes before one in `.claude/`, and that before copies for other agents.
- `init` writes no `CLAUDE.md` when the instructions of a project are in `AGENTS.md`, because Claude Code would then stop reading `AGENTS.md`. A `CLAUDE.md` that imports `AGENTS.md`, or is a link to it, is kept as it is, also with `--force`. **If you ran `init` with an earlier version in such a project,** delete the placeholder that it wrote to `.claude/CLAUDE.md`.
- `doctor` reports a part that a project does not use, such as hooks, as information instead of a warning. It accepts `AGENTS.md` as project instructions, and finds instructions in the folders above.
- `init` writes a single example hook, for `SessionStart`. The one for `PostToolUse` is gone, because Claude never saw its output. **If you ran `init` with an earlier version,** delete the hooks that print `[cc-kit] Session started…` and `[cc-kit] File changed…` from `.claude/settings.json`; `init --force` adds the new one but does not remove them.
- `skill list` and `doctor` also check hidden folders in the skills directory, because Claude Code loads skills from them.
- Library: `addSkill()` returns `skipped`, and `initProject()` returns `notices`. `SkillInfo.valid` is `true` for a skill that only has warnings. `SkillScan` has the new fields `bytes`, `inlineCommands`, `unreadable`, `binaries`, `hidden` and `large`; programs such as `.exe` and `.so` files are in `binaries`, no longer in `scripts`. Issues from `validateSkillMarkdown()` and `validateFrontmatter()` have a `severity`. `validateHooksShape()` reports nothing for missing or empty `hooks`.

### Fixed

- `skill add` waited forever for a git server that had stopped answering. It now gives up after 120 seconds without progress.
- `skill add` ignored SIGTERM while it waited for git or for your answer, and Ctrl-C too while it waited for another install. Both now end it at once, along with git and the programs that git started.
- Two installs that found the lock of a dead process at the same time could both go ahead, or fail. Two kinds of left-over locks blocked the next installs: one without content, for an hour; and one whose process ID the new process happened to have, as in a restarted container, until someone deleted it.
- An install that was killed while it replaced a skill could leave half a skill behind if the skills folder is on another disk than `.claude/`, and the next install then deleted the complete copy. A skill now appears and disappears in one step, and the next install restores it or says where the previous version is kept.
- One `SKILL.md` that could not be read ended `skill list` and `doctor` with an error. It is now reported like any other problem.
- `doctor` did not know the hook events `PreSkillShellCommand` and `Interrupt`.
- `doctor -C` passed for a folder that does not exist.
- `skill remove` refused names that break the naming rules of the spec.

## [0.2.0] — 2026-12-15

### Changed (breaking)

- Node.js 22 or later is required (`engines.node` is now `>=22`). Node.js 20 is end-of-life.
- `addSkill()` in the library API is now `async` and returns a promise. Installs that need confirmation (see below) throw `ConfirmationRequiredError` unless you pass `yes: true` or a `confirm` callback.
- `skill add` no longer installs from git sources, or skills that ship scripts, executables, `hooks`, or `allowed-tools`, without confirmation. Interactive shells get a `[y/N]` prompt; non-interactive runs (CI, pipes) are refused with the exact command to re-run with `--yes`.
- `init --force` no longer replaces `.claude/settings.json`. It merges cc-kit's hooks into it and keeps everything else.

### Added

- Published to npm as `@jecket_ai/cc-kit`, with provenance. The command is still `cc-kit`. npm does not accept the unscoped name `cc-kit` because the unrelated `cckit` package exists.
- `skill add -y, --yes` to install without the prompt; the review is still printed.
- Pre-install review listing scripts, executable files, symlinks, `allowed-tools`, and frontmatter `hooks` for each skill.
- Source formats: `github:owner/repo`, GitHub `/tree/<ref>/<path>` and `/blob/<ref>/<path>` URLs, and `#ref:path`, `#ref:` or `#path` on any git source.
- Pinning to a commit SHA, full or abbreviated. The installed commit is printed.
- `skill add path/to/SKILL.md` installs the directory that holds the file.
- Progress lines on stderr while a git source is fetched and while an install waits for another one to finish.
- `init --force` copies every file it changes to `<file>.bak` (then `.bak.1`, …) first.
- Library exports: `mergeHooksIntoSettings`, `setFrontmatterName`, `scanSkill`, `formatReview`, `parseSkillSource`, `ConfirmationRequiredError`, `InstallCancelledError`, and the option and result types.
- End-to-end tests that run the built CLI in a sandbox with local stand-ins for GitHub repositories.
- CI on Node.js 22, 24, and 26 across Linux, macOS, and Windows; Biome lint; unit test coverage with a minimum threshold; runtime dependency audit; Dependabot for actions and npm.
- Release workflow that publishes to npm with trusted publishing and provenance when a `vX.Y.Z` tag is pushed.

### Changed

- When some skills in a source are invalid or already installed, nothing is installed and every problem is listed in one error, with the command to add a valid skill on its own.
- Command output shows paths relative to the current directory, or under `~`, instead of in full.
- `--help` no longer prints the current directory or `false` as option defaults.

### Fixed

- `./my-skill` and other local paths, and an existing `dir/sub`, were sent to GitHub as `owner/repo` shorthand. Local paths are now always local, and an existing directory wins over the shorthand.
- `skill add --force` deleted the installed skill before checking the new one, so an invalid replacement left nothing. Installs are now staged and validated first, then moved into place; the previous version is restored if anything fails.
- Installing several skills from one source could stop halfway, leaving some installed and blocking a retry with "already exists". All skills are now checked before any is installed.
- A skill at the root of a git repository was installed under the temporary clone's random directory name. It is now named after its frontmatter `name`, then the repository name.
- `--name` left the frontmatter `name` unchanged, so the installed skill failed `doctor`. The installed copy's `name` is now rewritten to match.
- `init --force` with a root `CLAUDE.md` created a second `.claude/CLAUDE.md`. It now updates the existing file.
- Symlinked skill directories were invisible to `skill list` and `doctor`.
- Relative symlinks inside a skill pointed back into the deleted temporary clone after install. They are now recreated as relative links; links that point outside the skill are refused.
- The temporary clone was left behind in the system temp directory when an install failed.
- Starter pack skills were not found when the package was installed under another name, and cc-kit fell back to looking in the current directory.
- `git` could wait forever for a username and password on a private or missing repository; prompts are now disabled and the error is shown.
- Two installs into the same skills directory could interleave. Installs now take turns through a lock file under `.claude/.cc-kit/`: a second `skill add` waits for the first (up to 15 seconds, then stops and names the lock file). A skill stranded by an install that was killed midway is restored on the next run.
- A `SKILL.md` saved with a UTF-8 byte order mark was reported as missing its frontmatter. The error now names the BOM.
- Git errors no longer include `Cloning into …` lines. A GitHub URL whose branch name contains `/` gets a hint to use `owner/repo#<ref>:<path>` instead.
- `doctor` printed the `CLAUDE.md` path twice.

## [0.1.0] — 2026-09-02

### Added

- `cc-kit init` — scaffold `.claude/` with `CLAUDE.md`, example hooks in `settings.json`, and an example skill. Idempotent; refuses to overwrite `CLAUDE.md` without `--force`.
- `cc-kit skill list|add|remove` — list project and personal skills; add from a local path, starter pack name, or git URL; remove by name. `--global` targets `~/.claude/skills/`.
- `cc-kit doctor` — validate `SKILL.md` YAML frontmatter (`name`, `description`), check hooks JSON shape, report missing pieces. Exits non-zero when skills or settings are broken.
- Starter pack under `packs/starter/`: `pr-review`, `commit-message`, `typescript-hygiene`.
- GitHub Actions CI on Node 20 and 22.

[Unreleased]: https://github.com/jecketyuan-ux/cc-kit/compare/v0.2.1...HEAD
[0.2.1]: https://github.com/jecketyuan-ux/cc-kit/compare/v0.2.0...v0.2.1
[0.2.0]: https://github.com/jecketyuan-ux/cc-kit/releases/tag/v0.2.0
[0.1.0]: https://github.com/jecketyuan-ux/cc-kit/tree/d5587da0cb1c458f5cbed9e2d094d16fdf25000d
