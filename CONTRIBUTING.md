# Contributing to cc-kit

Thanks for helping improve Claude Code Kit. This repo is a small TypeScript CLI. Changes should stay local-filesystem-only: no telemetry, no API keys, no Anthropic login, and no proxying of the Claude API.

## Prerequisites

- Node.js 22, 24, or 26 (CI tests all three on Linux, macOS, and Windows)
- npm 10+
- git (used by `skill add` for git sources and by the end-to-end tests)

## Setup

```bash
git clone https://github.com/jecketyuan-ux/cc-kit.git
cd cc-kit
npm install
npm run lint
npm run typecheck
npm test
node dist/cli.js --help
```

## Project layout

| Path | Purpose |
| --- | --- |
| `src/cli.ts` | Commander entry |
| `src/commands/` | `init`, `skill`, `doctor` |
| `src/lib/` | Frontmatter, hooks shape, paths, installed skills |
| `src/lib/source.ts`, `git.ts`, `process.ts` | Resolving `skill add` sources; cloning, SHA pinning, and stopping git |
| `src/lib/discover.ts` | Finding the skills in a source |
| `src/lib/transaction.ts` | Staging, locking, atomic moves, rollback, and recovery for installs |
| `src/lib/scan.ts`, `review.ts` | What a skill runs or allows; the review printed before an install |
| `src/lib/instructions.ts` | Which `CLAUDE.md` or `AGENTS.md` Claude Code reads |
| `src/lib/text.ts` | Escaping text from others, and hiding credentials |
| `src/templates/` | Files written by `init` |
| `packs/starter/` | Curated skills installable via `skill add` |
| `test/` | Vitest unit tests |
| `test/fixtures/` | What one version of Claude Code did with unusual names and frontmatter |
| `test/e2e/` | End-to-end tests that run the built CLI in a sandbox |
| `.github/smoke-test.sh` | Installs a package with npm and runs its commands |

## Adding or changing a skill in the starter pack

1. Create `packs/starter/<kebab-name>/SKILL.md`.
2. Frontmatter must include `name` (same as the directory) and `description` (what + when). Follow the [Agent Skills spec](https://agentskills.io/specification): lowercase kebab-case name ≤64 chars, description ≤1024 chars.
3. Keep the body short. Put long notes in `references/`.
4. Run `npm test`, then `node dist/cli.js doctor`.

## Tests

```bash
npm test                # unit, then end-to-end
npm run test:unit       # fast, no build
npm run test:e2e        # builds dist/ and runs the real CLI
npm run test:coverage   # unit coverage with a minimum threshold
npm run lint            # Biome, linter only (no formatter)
npm run typecheck
```

End-to-end tests give every test its own project directory, `HOME`, `TMPDIR`, and git configuration. `https://github.com/<owner>/<repo>` is rewritten to local fixture repositories, so the tests never use the network. Add an end-to-end test for any change to what a command does on disk. Unit tests should use a temp directory, not the repo checkout.

The files in `test/fixtures/` are measured, not generated. They let the tests compare cc-kit's rules with Claude Code without running it. When you change one, name the version you measured.

## Pull requests

- Branch from `main`.
- Keep the diff focused. Do not add formatters, telemetry, or extra frameworks unless they are required for the change.
- Update `CHANGELOG.md` under an `Unreleased` heading (or the next version) and README if the CLI surface changes.
- Make sure `npm run lint`, `npm run typecheck`, and `npm test` pass.
- GitHub Actions are pinned to full commit SHAs with the version in a comment. Dependabot proposes updates.

## Release notes (maintainers)

1. Bump `version` in `package.json`, `package-lock.json`, and `src/version.ts`.
2. Move the `Unreleased` notes in `CHANGELOG.md` under the new version, with the date, and update the links at the end of the file.
3. After merging to `main`, push a `vX.Y.Z` tag. `.github/workflows/release.yml` checks that the tag matches the version, runs lint and types, installs the package and runs it, runs the tests, and publishes to npm with provenance. Then it installs the published version and runs that.

If only the last step fails, the version is already on npm and cannot be replaced. Fix the problem and release the next patch version.

`SECURITY.md` sends reports to GitHub's private form. One-time setup by a repository admin: Settings → Advanced Security → Private vulnerability reporting → Enable.

Publishing uses npm trusted publishing (OIDC), so the repository holds no npm token. One-time setup by a package owner on npmjs.com: package → Settings → Trusted publishing → GitHub Actions, with this repository and the workflow file `release.yml`. For extra protection, add a GitHub environment with required reviewers to the publish job and enter the same environment name on npmjs.com.
