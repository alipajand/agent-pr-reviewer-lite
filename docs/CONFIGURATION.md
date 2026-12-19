# Configuration

`agent-pr-reviewer-lite` is zero-config by default. Create `agent-pr-reviewer-lite.config.json` in your project root to customize behaviour (or pass `--config <path>`).

```json
{
  "base": "main",
  "failOn": "high",
  "presets": ["supabase", "stripe"],
  "ignore": ["docs/**", "*.md", "**/*.test.ts"],
  "extraRiskPaths": [
    {
      "id": "renewals-changed",
      "label": "Renewals workflow changed",
      "severity": "high",
      "patterns": ["apps/api/**/renewals/**", "apps/web/app/**/renewals/**"],
      "requiredReview": "renewals workflow"
    }
  ]
}
```

Without `--config`, the file is read from the current directory. In CI, pass `--config-ref "origin/${BASE_REF}"` to read it from the base branch, so a pull request cannot change the rules that review it ([github-actions.md](github-actions.md)).

## Config fields

| Field            | Type                                                   | Description                                                                                                                    |
| ---------------- | ------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------ |
| `base`           | `string`                                               | Default base ref (overridden by `--base`)                                                                                      |
| `failOn`         | `"low" \| "medium" \| "high"`                          | Default fail threshold (overridden by `--fail-on`)                                                                             |
| `presets`        | `PresetName[]`                                         | Built-in rule packs layered on top of the defaults                                                                             |
| `ignore`         | `string[]`                                             | Glob patterns — matched files are skipped by all rules                                                                         |
| `extraRiskPaths` | `ExtraRiskPath[]`                                      | Custom path rules appended to the built-in set                                                                                 |
| `rules`          | `Record<string, "off" \| "low" \| "medium" \| "high">` | Turn a rule off or change its severity. Unknown IDs are rejected; `reviewer-config-changed` cannot be turned off or downgraded |

## Built-in presets

Preset rules are deterministic high-severity path rules that layer on top of the built-ins:

| Preset        | Adds rules for                                                                     |
| ------------- | ---------------------------------------------------------------------------------- |
| `nextjs-saas` | `app/api`, `pages/api`, server actions, `next.config.*`                            |
| `supabase`    | `supabase/functions/**`, `supabase/config.toml`, common Supabase integration paths |
| `stripe`      | webhook handlers and common Stripe integration paths                               |

You can repeat `--preset` or combine multiple entries in config.

## `extraRiskPaths` fields

| Field            | Required | Description                                              |
| ---------------- | -------- | -------------------------------------------------------- |
| `id`             | yes      | Unique rule identifier (appears in JSON output)          |
| `label`          | yes      | Short human-readable label                               |
| `severity`       | yes      | `"low"`, `"medium"`, or `"high"`                         |
| `patterns`       | yes      | Glob patterns — file matches any one to trigger the rule |
| `requiredReview` | no       | Label shown in the "Required human review" section       |

## Glob pattern syntax

| Syntax        | Matches                                                   |
| ------------- | --------------------------------------------------------- |
| `*`           | Any characters except `/`                                 |
| `**`          | Any characters including `/` (zero or more path segments) |
| `**/foo`      | `foo` at any directory depth                              |
| `docs/**`     | Everything under `docs/`                                  |
| `src/**/*.ts` | All `.ts` files under `src/`                              |

Patterns are matched in linear time, so a hostile pattern cannot stall a CI run.

## Example: LedgerGuard preset

A strict preset config for a financial application (contract ingestion, tenant isolation, renewals, commitment ledger, currency normalization, and billing) is available in [`examples/ledgerguard/`](../examples/ledgerguard/). It defines seven high-severity custom rules that go beyond the built-ins.

```bash
cp examples/ledgerguard/agent-pr-reviewer-lite.config.json .
```

See [`examples/ledgerguard/README.md`](../examples/ledgerguard/README.md) for full documentation.

## CLI options

```
Usage: agent-pr-reviewer-lite [options]

Options:
  --config <path>      Path to config JSON file (default: auto-discover)
  --base <ref>         Base git ref to compare from (default: main)
  --head <ref>         Head git ref to compare to (default: HEAD)
  --config-ref <ref>   Read the config file from this git ref (e.g. origin/main)
  --format <format>    Output format: text | json | markdown | sarif | junit | github (default: text)
  --fail-on <level>    Exit 1 when risk >= level: low | medium | high (default: high)
  --preset <name>      Built-in preset: nextjs-saas | supabase | stripe (repeatable)
  --changed-files <path>
                       Read newline-delimited changed files from a file or stdin (-)
  --explain            Include deterministic rule-trigger details in human-readable output
  --github-comment     Post/update a PR comment with the markdown report
  --github-comment-author <login>
                       Only update an earlier report comment by this login
                       (default: any bot account, e.g. github-actions[bot])
  -V, --version        Print version
  -h, --help           Show help
```

**Precedence**: CLI flags > config file values > built-in defaults.
