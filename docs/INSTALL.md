# Installation

`agent-pr-reviewer-lite` is not published to npm yet. This project will publish it as
`@alipajand/agent-pr-reviewer-lite`. **Do not install the unscoped `agent-pr-reviewer-lite` from the
npm registry**: a package someone else registers under that name would run in your CI.

Until then, run a release from GitHub. The CLI is built during install. Pin the release's commit
SHA, because tags can be moved: `6835a0bb80fb9ac8bcdb48f1718122afbf375fca` is `v1.1.1`.

## Requirements

- Node.js 22.13 or later, and git (unless you pass `--changed-files`).
- npm 11 or later to run it from GitHub. Node.js 24 ships npm 11. npm 10, the default on Node.js 22,
  exits with code 1 and no message when `npx` runs a package from git.

## Run with npx

```bash
npx --yes --allow-git=all \
  --package=github:alipajand/agent-pr-reviewer-lite#6835a0bb80fb9ac8bcdb48f1718122afbf375fca \
  -- agent-pr-reviewer-lite --base main
```

`--allow-git=all` is required on npm 12, which refuses packages fetched from git by default
(`EALLOWGIT: Fetching packages of type "git" have been disabled`). npm 11 accepts the flag too.

## Global install

Prefer `npx`. On npm 11, a global install from git fails while building the CLI: npm runs the
`prepare` build as another global install, so TypeScript and `@types/node` are never installed and
the build stops with `tsc: command not found` or
`TS2688: Cannot find type definition file for 'node'`. On npm 12 it works:

```bash
npm install -g --allow-git=all github:alipajand/agent-pr-reviewer-lite#6835a0bb80fb9ac8bcdb48f1718122afbf375fca
agent-pr-reviewer-lite --base main
```

## Project dev dependency (pnpm)

pnpm 11 and later refuse to build a git package that is not allowed in `pnpm-workspace.yaml`
(`ERR_PNPM_GIT_DEP_PREPARE_NOT_ALLOWED`), and then do not add it. Add the entry first:

```yaml
allowBuilds:
  "@alipajand/agent-pr-reviewer-lite@https://codeload.github.com/alipajand/agent-pr-reviewer-lite/tar.gz/6835a0bb80fb9ac8bcdb48f1718122afbf375fca": true
```

Then add the package and run it:

```bash
pnpm add -D github:alipajand/agent-pr-reviewer-lite#6835a0bb80fb9ac8bcdb48f1718122afbf375fca
pnpm agent-pr-reviewer-lite --base main
```

## GitHub Actions

See [github-actions.md](github-actions.md) for a pull request workflow, PR comments, and thresholds.
[agent-readiness-action](https://github.com/alipajand/agent-readiness-action) bundles the same engine
(`pr-risk: 'true'`) and downloads nothing at run time.

## From source

```bash
git clone https://github.com/alipajand/agent-pr-reviewer-lite.git
cd agent-pr-reviewer-lite
pnpm install
pnpm build
node dist/cli.js --base main
```

During development, `pnpm dev --base main` runs the TypeScript source. See
[CONTRIBUTING.md](../CONTRIBUTING.md) for the checks to run before a pull request.
