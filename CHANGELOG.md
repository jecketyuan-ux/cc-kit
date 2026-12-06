# Changelog

All notable changes to this project are documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

## [0.2.0] — 2026-12-05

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

[Unreleased]: https://github.com/jecketyuan-ux/cc-kit/compare/v0.2.0...HEAD
[0.2.0]: https://github.com/jecketyuan-ux/cc-kit/releases/tag/v0.2.0
[0.1.0]: https://github.com/jecketyuan-ux/cc-kit/tree/d5587da0cb1c458f5cbed9e2d094d16fdf25000d
