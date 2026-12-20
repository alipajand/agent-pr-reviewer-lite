# Installation

`agent-pr-reviewer-lite` is published to npm as `@alipajand/agent-pr-reviewer-lite`. **Do not install the unscoped `agent-pr-reviewer-lite` from the
npm registry**: a package someone else registers under that name would run in your CI.

## Requirements

- Node.js 22.13 or later, and git (unless you pass `--changed-files`).

## Run with npx

```bash
npx @alipajand/agent-pr-reviewer-lite@1.2.2 --base main
```

Pin the version in scripts and CI. A published npm version never changes.

## Project dev dependency

```bash
npm install --save-dev @alipajand/agent-pr-reviewer-lite@1.2.2
npx agent-pr-reviewer-lite --base main
```

With pnpm:

```bash
pnpm add -D @alipajand/agent-pr-reviewer-lite@1.2.2
pnpm agent-pr-reviewer-lite --base main
```

## Global install

```bash
npm install -g @alipajand/agent-pr-reviewer-lite@1.2.2
agent-pr-reviewer-lite --base main
```

## Check where a release came from

Each release is published by this repository's `.github/workflows/publish.yml` from the release tag,
with [npm provenance](https://docs.npmjs.com/generating-provenance-statements). In a project that
has the package installed, `npm audit signatures` checks the registry signature and the provenance
attestation. The package page on npmjs.com links the provenance to the commit and the workflow run.

## From GitHub, pinned to a commit

To run a commit that is not on npm, or to avoid the registry, run it from GitHub with npm 11 or later
(npm 10, the default on Node.js 22, exits with code 1 and no message when `npx` runs a package from
git). Pin the commit SHA, because tags can be moved: `bc1bd1943f0e5e9d148f31661832812499f96828` is `v1.2.2`.

```bash
npx --yes --allow-git=all \
  --package=github:alipajand/agent-pr-reviewer-lite#bc1bd1943f0e5e9d148f31661832812499f96828 \
  -- agent-pr-reviewer-lite --base main
```

`--allow-git=all` is required on npm 12, which refuses packages fetched from git by default. pnpm 11
and later also refuse to build a git package until it is allowed in `pnpm-workspace.yaml`:

```yaml
allowBuilds:
  "@alipajand/agent-pr-reviewer-lite@https://codeload.github.com/alipajand/agent-pr-reviewer-lite/tar.gz/bc1bd1943f0e5e9d148f31661832812499f96828": true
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
