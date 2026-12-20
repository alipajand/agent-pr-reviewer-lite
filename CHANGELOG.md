# Changelog

All notable changes to this project are documented in this file.

Format follows [Keep a Changelog](https://keepachangelog.com/en/1.0.0/).
This project uses [Semantic Versioning](https://semver.org/).

---

## [Unreleased]

### Fixed

- `--github-comment` no longer keeps the process open when the GitHub API stalls (#84). Each request to list, create, or update the comment, including reading its response body, now times out after 30 seconds, and response bodies that are not read are cancelled. Before, a server that stalled before or after sending headers kept a run waiting until the connection timed out (about 107 seconds in the test reported in #84), even when the comment had already been posted. A timeout is reported like any other failed comment post, as `Warning: Failed to post GitHub comment: GitHub API request timed out after 30000 ms …` on stderr, and does not change the exit code. The message does not include the token.

## [1.2.2] - 2026-12-20

### Fixed

- `--changed-files -` reads stdin to the end even when the writer has not sent anything yet. A synchronous read of a pipe failed with `EAGAIN` and exit 2, so `git diff --name-status … | agent-pr-reviewer-lite --changed-files -` depended on timing (#85).
- A report written to a pipe (for example `agent-pr-reviewer-lite --format json | jq .`) is no longer cut off at 64 or 128 KiB when the run fails the `--fail-on` threshold (#81). The CLI called `process.exit` right after printing, and writes to a pipe are asynchronous in Node.js, so the process ended before stdout drained. It now sets `process.exitCode` and lets the process end once stdout and stderr are flushed. This affected every format (text, json, markdown, sarif, junit, github); output to a file or a terminal was complete. Exit codes 0, 1, and 2 and the error messages are unchanged. `run()` no longer calls `process.exit`: it sets `process.exitCode` and returns.
- A reader that closes the pipe early (`agent-pr-reviewer-lite --help | head -1`) no longer makes the CLI print an unhandled `EPIPE` stack trace or change its exit code.

## [1.2.1] - 2026-12-19

### Security

- `migration-changed` now checks the built-in pattern `/\/migrations\/.*\.sql$/i` in linear time. The regex rescanned the rest of a path from every `/migrations/` in it, so a pull request that added files under deeply nested `migrations/` directories (git diffs trees up to about 2,000 levels deep) took about 50 ms per file: 500 such files took 12 to 27 seconds instead of 1 second, and a diff at the 64 MiB output cap a few minutes. Findings are unchanged, and `--explain` still names the same pattern. A seeded test compares the new check with the regex on 20,000 random paths.

## [1.2.0] - 2026-12-19

### Changed

- `auth-file-touched`, `billing-file-touched`, and `security-file-touched` also match listed words in the path, so `oauth-client.service.ts`, `RemoteUserGuard.php` under `Authentication/`, `auth.middleware.ts`, `SignIn.tsx`, `stripe_event_handler_job.rb`, `app/models/provider/stripe.rb`, `PayPalButton.tsx`, `billings_controller.rb`, `EncryptCookies.php`, and `rbac-roles.ts` are now reported. A listed word must equal a whole word of the path, split at punctuation and camelCase (`StripedRow`, `author`, and `securities` do not match); only a few word pairs, such as sign+in and pay+pal, are joined. The existing path patterns are unchanged and still match inside longer words. Pull requests that touch these files now get findings they did not get before. `docs/SCORING.md` lists the words.

### Fixed

- Some sensitive-area keywords that name something else are no longer reported (#70): a calendar, GraphQL, or push `subscription` (`features/calendar-subscription/`, `graphqlSubscriptions.ts`), domain `plans` (`registered-plans/`, `meal_plans.py`, `query-plans.mdx`), a legal `policy` (`privacy-policy.md`, `acceptable-use-policy.md`), and `checkout` in a path that the CI or git-hooks rules report (`.husky/post-checkout`, `.github/actions/cache-checkout/`). The word that decides must come right before the keyword in the same path segment, and the skip applies only when nothing else in the path matches a sensitive area. A git hook named `post-checkout` is now reported by `git-hooks-changed` at medium instead of `billing-file-touched` at high. `docs/SCORING.md` lists the words and shows how to `ignore` the paths the rules cannot tell apart, such as payment files in a budgeting app.

## [1.1.1] - 2026-12-19

### Fixed

- `auth-file-touched`, `billing-file-touched`, `security-file-touched`, and `pricing-copy-changed` report test files (the paths `test-deleted` treats as tests) one level lower, high → medium and medium → low, and say the file is a test for that area. Before, `tests/unit/security/headers.test.ts` and `tests/forecast/card-payments.test.ts` were high. The level is relative to the severity set in `rules`, and a rename keeps the full severity unless both its old and new paths are tests.
- `test-skipped` reports conditional skips at medium, one level below the rule's severity, and says the skip is conditional: `describe.skipIf(!process.env.DATABASE_URL)`, `it.skipIf`, `test.skipIf`, `runIf`, `@pytest.mark.skipif`, and Playwright's `test.skip(condition, reason)` and `test.skip(({ browserName }) => ..., reason)`. Only a non-literal condition that is complete on the added line lowers the skip; everything else stays high: skips that always apply (`.skip(`, `xit(`, `xdescribe(`, `skipIf(true)`, `runIf(false)`, `test.skip()`, `test.skip(true)`), a condition on a later line, `test.skip(title, body)` whatever its title and body, and `.only`. Quoted text in the arguments is ignored. A file that adds both kinds is reported at high.
- `public-route-changed` no longer calls every page route public: its label is "Page route changed" and its reason is "Page route file '<file>' was <status> — check who can reach it". A route group such as `src/app/(app)/dashboard/page.tsx` is often behind sign-in. The rule id, severity, and required-review label are unchanged.
- `generated-file-edited` no longer says a generated file "was manually modified": a regenerated file looks the same in a diff. The reason is now "Generated file '<file>' changed — check that it was regenerated, not edited by hand". The rule id, label, and severity are unchanged.

## [1.1.0] - 2026-12-19

### Changed

- The npm package name is `@alipajand/agent-pr-reviewer-lite`; the `agent-pr-reviewer-lite` command is unchanged. `.github/workflows/publish.yml` publishes a GitHub release to npm with provenance, from the tarball it tested. CI also packs the package and installs it with npm and pnpm on Linux, macOS, and Windows.

### Added

- `reviewChanges(options)` library function: the review the CLI runs (config from `configRef` or the working tree, presets, `extraRiskPaths`, `rules`, `ignore` that cannot hide the reviewer's config, `git diff base...head`, CODEOWNERS from the base) returned as `{ report, base, head, failOn, failed, config }`. It throws `ReviewError` with a `stage` (`config`, `options`, `rules`, `changes`) instead of exiting. `cwd` sets the repository it runs in, and `getChangedFiles`, `loadConfigFromRef`, and `loadCodeowners` take an optional `cwd` as well. The CLI now uses it.

### Security

- A pull request could hide added lines from the content rules (`test-skipped`, `lint-suppression-added`, `agent-auto-run-added`, and the risky-key reasons of `agent-permissions-changed`):
  - An added line `++ b/other.txt` was read as a new file header, so the lines after it were attributed to another file. `+++` is now a header only before a file's first hunk.
  - A file name with a space (`src/my file.test.ts`) ends git's header with a tab, so its added lines were never matched to the file.
  - `* -diff` in `.gitattributes` made git print "Binary files differ" with no lines. The diff now passes `--text`.
  - Only the first 5,000 added lines of each file were inspected. The cap is removed; the whole diff is still limited to 64 MiB.
  - A diff over 64 MiB silently skipped every content rule. The review now fails with a git error (exit 2).
- `AGENT-PR-REVIEWER-LITE.CONFIG.JSON` and other case variants count as the reviewer config, so on macOS and Windows runners a pull request cannot add one that `ignore`s everything without `reviewer-config-changed` firing. A custom `--config` path is also compared case-insensitively and as a literal, so `[` or `*` in its name is not a glob pattern.
- git never uses a bare repository found by discovery (`safe.bareRepository=explicit`, appended to any `GIT_CONFIG_COUNT` settings). A pull request can commit the files of a bare repository (`HEAD`, `objects/`, `refs/`, `config`). When the reviewer ran in that directory (for example `cwd` set to a package directory), git used that repository, and its `config` could run a command, such as `core.sshCommand` during a lazy fetch.
- With `cwd` given to `reviewChanges`, inherited `GIT_DIR`, `GIT_WORK_TREE`, `GIT_INDEX_FILE`, and the other repository-location variables are dropped, so git reviews the repository in `cwd` and not the one those variables name.
- When the base ref's CODEOWNERS cannot be read, no owners are reported. Before, the working tree's copy, which is the pull request's, was used, so a pull request could name its own owners (for example with a base CODEOWNERS over the old 512 KiB read limit). The limit is now GitHub's 3 MB.
- `--config-ref` with an explicit `--config` that does not exist at that ref is a config error (exit 2), as it is without `--config-ref`. Before, the defaults were used silently.
- A `rules` setting no longer reads `Object.prototype`, so an `extraRiskPaths` id such as `constructor` cannot be given a function as its severity and drop out of the overall risk.

### Fixed

- `dependency-added` reports a dependency added to an existing `dependencies` block. The diff has no context lines, so the rule only saw new entries when the section header itself was added. Changed `package.json` files are now parsed at the merge base and at head, and the rule falls back to the added lines when a file cannot be read or parsed (for example with `--changed-files`).
- Usage errors exit with code 2, as documented, instead of 1, which means the risk threshold was met: an invalid `--format`, `--fail-on`, or `--preset`, an unknown option, or a missing option value. Invalid flags are now reported before the config is read.
- `pricing-copy-changed` no longer matches the word `plan`, so files such as `src/plan.mjs`, `plan/action.yml`, and `test/plan.test.mjs` are not reported as pricing copy. `plans` still matches when it is a whole word in the path (`app/plans/page.tsx`, `Plans.tsx`, `user_plans.ts`).
- Install docs work on npm 12, which refuses git packages unless `--allow-git=all` is passed. The README and GitHub Actions guide run the CLI with `npx --yes --allow-git=all --package=github:alipajand/agent-pr-reviewer-lite#<sha>`, pin the release commit SHA, explain why `npm install -g` from git fails on npm 11, and add the `allowBuilds` entry pnpm 11 and later need to build it.

## [1.0.0] — 2026-09-24

### Added

- `agent-local-settings-committed` (high): `.claude/settings.local.json` or `CLAUDE.local.md` added or modified. These personal files override the shared settings and instructions, so committing them applies one person's permissions to everyone.
- `agent-auto-run-added` (high): added lines in Claude commands or skills that run shell on invocation (`` !`cmd` ``, ` ```! `) or whose `allowed-tools` approve any `Bash`, and subagents set to `permissionMode: bypassPermissions`.
- `agent-permissions-changed` covers `.claude/hooks/**`, and its reason names risky keys the change adds (`bypassPermissions`, unrestricted `Bash`, hooks, status line, credential helpers, endpoint or proxy overrides, `enableAllProjectMcpServers`, `additionalDirectories`, `curl | sh`).
- `agent-instructions-changed` covers `.claude/rules/` and `.claude/output-styles/`.
- CODEOWNERS support: findings carry the owners of their file (`owners` in JSON), and the required-review list names them. `CODEOWNERS` is read from the `--base` ref, so a pull request cannot reassign its own reviewers.
- `--config-ref <ref>`: read the config from a trusted git ref (for example `origin/main`) instead of the pull request's checkout, so a PR cannot change the settings that review it.
- `rules` in the config: turn a rule `"off"` or set its severity. Unknown rule IDs are rejected, and `reviewer-config-changed` cannot be turned off or downgraded.
- `--format github`: GitHub Actions workflow annotations, one per finding on the changed file, with escaping so file names cannot inject commands.
- `test-skipped` (high): added lines in test files that skip or focus tests (`it.skip`, `.only`, `xit`, `fdescribe`, `test.fixme`, `pytest.mark.skip`/`xfail`, `t.Skip`, `@Disabled`, `#[ignore]`). Conditional skips (`skipIf`, `runIf`, `pytest.mark.skipif`) are reported too, including ones conditioned only on the platform: `skipIf(process.platform === "linux")` never runs on Linux CI.
- `lint-suppression-added` (medium): added lint, type-check, or coverage suppressions in non-test files.
- `dependency-added` covers every `package.json` in the change, not only the root one.
- `ci-workflow-changed` (high): GitHub Actions workflows and actions, GitLab CI, CircleCI, Jenkins, Azure Pipelines, Buildkite, Travis, and Drone config.
- `agent-permissions-changed` (high): Claude Code settings, MCP server configs, and Codex config — they decide which tools agents use without asking.
- `agent-instructions-changed` (medium): AGENTS.md/CLAUDE.md/GEMINI.md at any depth and tool-specific rule files (Cursor, Copilot, Claude commands/agents/skills, Windsurf, Cline, Roo, Kiro, Junie, Goose, Continue).
- `codeowners-changed` (high), `secret-material-committed` (high: keys, credentials files, service-account JSON, `.netrc`, Terraform state), `infra-changed` (medium), `package-manager-config-changed` (medium: `.npmrc`, `pnpm-workspace.yaml`, …), and `git-hooks-changed` (medium).
- `reviewer-config-changed` (high): flags changes to `agent-pr-reviewer-lite.config.json` or the `--config` file. `ignore` patterns cannot hide it.
- `test-deleted` also fires when a test file is moved out of the test suite.
- `--github-comment-author <login>` to pick which account's report comment is updated.
- `compileGlob`, `globMatch`, and `parseNameStatusZ` library exports.

### Changed

- Install docs use GitHub (`pnpm add -D github:alipajand/agent-pr-reviewer-lite#<sha>`). The npm name is unregistered, so the old `pnpm add -D agent-pr-reviewer-lite` instruction would install whatever someone else publishes under it. A `prepare` script builds `dist/` for git installs.
- Added lines come from a single `git diff -U0` for the whole change instead of one call per inspected file. Header paths are unquoted and prefixes forced, so `core.quotePath` and `diff.noprefix` settings do not affect it. `ChangedFile.addedLines` is now set for every non-deleted text file.
- Renamed files are evaluated against both their new and previous paths. An `ignore` pattern hides a rename only when it matches both.
- Markdown output renders dependency names as inline code.
- Dependabot groups minor/patch updates and also updates GitHub Actions; CI runs on Node 22 and 24 with SHA-pinned actions and a read-only token.
- Removed the stale `package-lock.json`; pnpm is the only package manager.

### Fixed

- The ledgerguard example installed `agent-pr-reviewer-lite@^0.1.0` from npm, where nobody owns that name. It now installs from GitHub pinned to a commit.
- SARIF output includes the tool `version` and `informationUri`. `--version` and SARIF share one `VERSION` constant.
- The repository's own PR risk workflow ran `pnpm agent-pr-reviewer-lite`, which does not resolve inside this package, so every pull request failed the check. It now builds and runs `dist/cli.js`.
- Existing report comments are found on PRs with more than 30 comments (the API is now paginated), and oversized reports are truncated to fit GitHub's comment limit.

### Security

- The config file and CODEOWNERS are checked for type and size on the opened descriptor, not the path, and opened non-blocking, so a file cannot be swapped for a FIFO or a larger file between the check and the read.
- CODEOWNERS comments are stripped without a regular expression that could take quadratic time on crafted lines.
- Markdown code cells double a backslash run before `|`, so a backslash in a file name cannot cancel the escaped pipe and split the table cell.
- `--base`/`--head` values (including `base` from the config file) that start with `-` are rejected, and git gets `--end-of-options`. Previously a config file in the reviewed PR could set `base` to `--output=<path>` and make `git diff` write to an arbitrary file.
- Changed files are read with `git diff -z`. Previously git quoted non-ASCII paths (`"supabase/migrations/\303\274.sql"`), so anchored rules such as `migration-changed` silently missed them.
- Renames no longer bypass path rules, and moving a test out of the suite is no longer a silent way to delete it.
- A pull request can no longer disable its own review by adding `ignore` patterns to the config file.
- Glob matching is linear-time. The previous regex backtracked exponentially: `*a*a*a*a*b` took about 9 seconds on a single 200-character path segment.
- Markdown reports keep file names inside inline code even when they contain backticks, and HTML in dependency names, labels, and review names is escaped. Text output strips control characters so file names cannot start GitHub Actions workflow commands, and JUnit output drops XML-illegal characters.
- Only comments that start with the report marker and were written by a bot (or `--github-comment-author`) are updated. Previously any comment containing the marker could be overwritten with the report.
- Config files must be regular files under 1 MiB.
- Bumped `vitest` to 4.1.11 for the `@vitest/mocker` path-traversal advisory.

---

## [0.1.0] — 2025-01-01

### Added

- Initial release
- 11 deterministic built-in risk rules: `auth-file-touched`, `billing-file-touched`, `security-file-touched`, `migration-changed`, `test-deleted`, `env-var-file-changed`, `package-lock-changed`, `generated-file-edited`, `public-route-changed`, `pricing-copy-changed`, `dependency-added`
- Text, JSON, and Markdown output formats (`--format`)
- Configurable fail threshold (`--fail-on low | medium | high`)
- Config file support (`agent-pr-reviewer-lite.config.json`) with `ignore` patterns and `extraRiskPaths`
- GitHub PR comment integration (`--github-comment`)
- Exit codes: `0` pass, `1` fail, `2` tool error
- Shell injection protection: git called via `execFileSync` with argument array
- LedgerGuard example config (`examples/ledgerguard/`)
- 266 tests, fully offline and deterministic
