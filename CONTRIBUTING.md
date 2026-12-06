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
| `src/lib/` | Frontmatter, hooks shape, paths, skill discovery |
| `src/lib/source.ts`, `git.ts` | Resolving `skill add` sources; cloning and SHA pinning |
| `src/lib/transaction.ts` | Staging, locking, atomic moves, and rollback for installs |
| `src/lib/review.ts` | The pre-install review (scripts, executables, hooks, allowed-tools) |
| `src/templates/` | Files written by `init` |
| `packs/starter/` | Curated skills installable via `skill add` |
| `test/` | Vitest unit tests |
| `test/e2e/` | End-to-end tests that run the built CLI in a sandbox |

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

## Pull requests

- Branch from `main`.
- Keep the diff focused. Do not add formatters, telemetry, or extra frameworks unless they are required for the change.
- Update `CHANGELOG.md` under an `Unreleased` heading (or the next version) and README if the CLI surface changes.
- Make sure `npm run lint`, `npm run typecheck`, and `npm test` pass.
- GitHub Actions are pinned to full commit SHAs with the version in a comment. Dependabot proposes updates.

## Release notes (maintainers)

1. Bump `version` in `package.json` and `src/version.ts`.
2. Move the `Unreleased` notes in `CHANGELOG.md` under the new version.
3. After merging to `main`, push a `vX.Y.Z` tag. `.github/workflows/release.yml` checks that the tag matches both version fields, runs lint, types, and tests, and publishes to npm with provenance.

Publishing uses npm trusted publishing (OIDC), so the repository holds no npm token. One-time setup by a package owner on npmjs.com: package → Settings → Trusted publishing → GitHub Actions, with this repository and the workflow file `release.yml`. For extra protection, add a GitHub environment with required reviewers to the publish job and enter the same environment name on npmjs.com.
