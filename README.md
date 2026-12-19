# agent-pr-reviewer-lite

[![version](https://img.shields.io/github/v/release/alipajand/agent-pr-reviewer-lite?label=version&color=blue)](https://github.com/alipajand/agent-pr-reviewer-lite/releases)
[![CI](https://github.com/alipajand/agent-pr-reviewer-lite/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/alipajand/agent-pr-reviewer-lite/actions/workflows/ci.yml)
[![CodeQL](https://github.com/alipajand/agent-pr-reviewer-lite/actions/workflows/codeql.yml/badge.svg?branch=main)](https://github.com/alipajand/agent-pr-reviewer-lite/actions/workflows/codeql.yml)
[![license](https://img.shields.io/github/license/alipajand/agent-pr-reviewer-lite?color=blue)](LICENSE)

`agent-pr-reviewer-lite` reads the git diff of a pull request and flags the files that deserve human review before merge: authentication, billing, migrations, CI pipelines, agent permissions, committed keys, skipped tests, new dependencies, and more. Each finding names a severity, a reason, and the file's CODEOWNERS. It exits non-zero at a threshold you choose, so it works as a CI gate.

## Why it exists

Agent-generated pull requests often touch many files across many directories. A fast, deterministic pre-screen tells reviewers, or a more expensive LLM reviewer, where to look first. It gives identical output for identical input, runs offline in about 100 ms, and its rules are readable TypeScript. It is not an AI code reviewer and does not replace human review; it is conservative by design and would rather flag a safe file than miss a risky one.

## Installation

`agent-pr-reviewer-lite` is not on npm yet; it will be published as `@alipajand/agent-pr-reviewer-lite`. Do not install the unscoped `agent-pr-reviewer-lite` package from npm. Until then, run the `v1.1.1` release from GitHub, pinned to its commit (npm 11 or later):

```bash
npx --yes --allow-git=all \
  --package=github:alipajand/agent-pr-reviewer-lite#6835a0bb80fb9ac8bcdb48f1718122afbf375fca \
  -- agent-pr-reviewer-lite --base main
```

The examples below call `agent-pr-reviewer-lite` directly; with `npx`, put the prefix above in front of them. For pnpm, global installs, and building from source, see [docs/INSTALL.md](docs/INSTALL.md).

## Example

On a branch that adds `migrations/0001_init.sql` and `src/auth/session.ts`:

```bash
agent-pr-reviewer-lite --base main
```

```text
Agent PR Risk: High
Changed risky areas:
- migrations/0001_init.sql — Database migration changed
- src/auth/session.ts — Auth / session file touched
Required human review:
- auth/session
- database migration
CI result:
- fail-on: high
- result: failed
```

The exit code is 1 because the risk reached `--fail-on high` (the default). No config file is needed. In GitHub Actions, add `--format github` for inline annotations or `--github-comment` for a PR comment ([workflow guide](docs/github-actions.md)).

## Key capabilities

- **24 built-in rules** for paths and added lines, from auth and billing files to agent settings, CI workflows, lockfiles, skipped tests, lint suppressions, and new dependencies ([rule catalog](docs/RULES.md)).
- **Rename-aware:** moving `src/auth/tokens.ts` elsewhere is still flagged.
- **CODEOWNERS** are attached to each finding, read from the base ref.
- **Outputs:** text, JSON, Markdown, SARIF, JUnit, and GitHub annotations, plus an optional PR comment ([formats](docs/OUTPUT.md)).
- **Configurable:** presets (`nextjs-saas`, `supabase`, `stripe`), ignore globs, custom path rules, and per-rule severities ([configuration](docs/CONFIGURATION.md)).
- **Safe on untrusted pull requests:** a pull request cannot weaken its own review, git never receives attacker-controlled options, and output is escaped ([SECURITY.md](SECURITY.md)).

## Limitations

- It matches file paths and added lines against fixed patterns. It does not understand code, reason across files, or look at history beyond the diff.
- Sensitive-area rules match file and folder names, not meaning. Obvious unrelated uses are skipped (a calendar or GraphQL `subscription`, meal `plans`, a `privacy-policy`, git's `post-checkout` hook), but a budgeting app's `payments/` or `subscriptions/`, or a `security/` folder of traded securities, is still reported. Use `ignore` patterns (prefer `--config-ref`, so a pull request cannot add its own) or per-rule `rules` settings for known safe paths; [docs/SCORING.md](docs/SCORING.md) lists the exact matching.
- Content rules read the added lines of one `git diff -U0`; dependency detection covers `package.json` only. With `--changed-files`, only path rules run.
- Git and a reachable base ref are required unless you pass `--changed-files`. In CI, check out with `fetch-depth: 0`.

## Documentation

- [Installation](docs/INSTALL.md): npx, pnpm, global install, from source
- [GitHub Actions](docs/github-actions.md): workflow, PR comments, thresholds, JSON for later steps
- [Rule catalog](docs/RULES.md): every built-in rule, test-file handling, code owners
- [Configuration](docs/CONFIGURATION.md): config file, presets, custom rules, globs, CLI options
- [Output formats and exit codes](docs/OUTPUT.md)
- [Risk scoring](docs/SCORING.md), [architecture](docs/ARCHITECTURE.md), and [module map](docs/MODULES.md)
- [LedgerGuard example](examples/ledgerguard/README.md): a strict config for a financial application
- [Contributing](CONTRIBUTING.md) and development setup, [security policy](SECURITY.md), [changelog](CHANGELOG.md), [release runbook](docs/RELEASE.md)

## Part of Agent Readiness

Four deterministic, local-first tools for repositories that AI coding agents work in:

| Tool                                                                              | What it answers                                                     |
| --------------------------------------------------------------------------------- | ------------------------------------------------------------------- |
| [agent-readiness-kit](https://github.com/alipajand/agent-readiness-kit) (`ark`)   | Is this repository ready for coding agents?                         |
| [agent-context-doctor](https://github.com/alipajand/agent-context-doctor) (`acd`) | Are the agent instruction files and settings specific and safe?     |
| [agent-pr-reviewer-lite](https://github.com/alipajand/agent-pr-reviewer-lite)     | Which files in this pull request need a human reviewer?             |
| [agent-readiness-action](https://github.com/alipajand/agent-readiness-action)     | All three in one GitHub Action, plus an Agent Skill and MCP server. |

## License

[MIT](LICENSE)
