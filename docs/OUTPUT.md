# Output formats and exit codes

Pick a format with `--format text|json|markdown|sarif|junit|github` (default `text`). `--explain` adds the rule-trigger details to human-readable output.

## Text (default)

```
Agent PR Risk: High
Changed risky areas:
- migrations/0012_add_tenant_rls.sql — Database migration changed
- pnpm-lock.yaml — Lockfile changed
- src/auth/session.ts — Auth / session file touched
Required human review:
- auth/session
- database migration
- lockfile/dependency resolution
CI result:
- fail-on: high
- result: failed
```

## JSON

```json
{
  "risk": "high",
  "findingCount": 3,
  "findings": [
    {
      "id": "migration-changed",
      "label": "Database migration changed",
      "severity": "high",
      "file": "migrations/0012_add_tenant_rls.sql",
      "reason": "Migration file 'migrations/0012_add_tenant_rls.sql' was added",
      "requiredReview": "database migration"
    },
    {
      "id": "package-lock-changed",
      "label": "Lockfile changed",
      "severity": "medium",
      "file": "pnpm-lock.yaml",
      "reason": "Lockfile 'pnpm-lock.yaml' was added — verify dependency resolution is correct",
      "requiredReview": "lockfile/dependency resolution"
    },
    {
      "id": "auth-file-touched",
      "label": "Auth / session file touched",
      "severity": "high",
      "file": "src/auth/session.ts",
      "reason": "File 'src/auth/session.ts' touches authentication or session logic",
      "requiredReview": "auth/session"
    }
  ],
  "requiredHumanReview": [
    "auth/session",
    "database migration",
    "lockfile/dependency resolution"
  ],
  "ci": {
    "failOn": "high",
    "result": "failed"
  }
}
```

## Markdown

```markdown
## Agent PR Risk: High

### Changed risky areas

| Severity | File                                 | Finding                     | Required review                |
| -------- | ------------------------------------ | --------------------------- | ------------------------------ |
| High     | `migrations/0012_add_tenant_rls.sql` | Database migration changed  | database migration             |
| Medium   | `pnpm-lock.yaml`                     | Lockfile changed            | lockfile/dependency resolution |
| High     | `src/auth/session.ts`                | Auth / session file touched | auth/session                   |

### Required human review

- auth/session
- database migration
- lockfile/dependency resolution

### CI result

- fail-on: high
- result: failed
```

## SARIF

Use `--format sarif` to emit SARIF 2.1.0 for code-scanning style consumers such as GitHub Advanced Security uploads or other SARIF-aware tooling.

## JUnit

Use `--format junit` to emit one test case per finding. Findings at or above `--fail-on` are serialized as failing test cases so CI dashboards can render them like tests.

## GitHub annotations

`--format github` prints workflow annotations, so each finding appears inline on the changed file in the pull request.

## Exit codes

| Code | Meaning                                                                                  |
| ---- | ---------------------------------------------------------------------------------------- |
| `0`  | Risk is below the `--fail-on` threshold, or no risky files found                         |
| `1`  | Risk meets or exceeds the `--fail-on` threshold                                          |
| `2`  | Tool error: git command failed, config file is invalid JSON, or unexpected runtime error |

The `--github-comment` flag never changes the exit code. A comment-posting failure prints a warning to stderr but the process exits according to `--fail-on` only.
