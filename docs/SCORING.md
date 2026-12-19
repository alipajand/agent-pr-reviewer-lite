# Risk scoring

## Overview

`agent-pr-reviewer-lite` computes a single **overall risk level** (`low`, `medium`, or `high`) for a PR by applying deterministic rules to the list of changed files. No weighted scoring — the overall risk is the **maximum severity** across all findings.

## Risk levels

| Level    | Numeric order | Meaning                                                                 |
| -------- | ------------- | ----------------------------------------------------------------------- |
| `low`    | 0             | No risky changes detected (or no findings)                              |
| `medium` | 1             | Changes in areas that deserve a second look                             |
| `high`   | 2             | Changes in safety-critical areas that require human review before merge |

The order is defined in `src/types.ts`:

```ts
export const RISK_LEVEL_ORDER: Record<RiskLevel, number> = {
  low: 0,
  medium: 1,
  high: 2,
};
```

## Overall risk calculation

```
overallRisk = max(severity of all findings)
```

If there are no findings, `overallRisk = "low"`.

Implemented in `src/risk.ts`:

```ts
function computeOverallRisk(findings: RiskFinding[]): RiskLevel {
  if (findings.length === 0) return "low";
  let max = RISK_LEVEL_ORDER["low"];
  for (const f of findings) {
    const level = RISK_LEVEL_ORDER[f.severity];
    if (level > max) max = level;
  }
  // ...
}
```

## Fail threshold

The `--fail-on` flag sets the threshold for CI failure (default: `high`).

```
exit 1  when  overallRisk >= failOn
exit 0  when  overallRisk < failOn
```

Implemented as:

```ts
export function shouldFail(overallRisk: RiskLevel, failOn: RiskLevel): boolean {
  return RISK_LEVEL_ORDER[overallRisk] >= RISK_LEVEL_ORDER[failOn];
}
```

## Built-in rule severities

| Rule ID                          | Severity | Rationale                                                                                  |
| -------------------------------- | -------- | ------------------------------------------------------------------------------------------ |
| `auth-file-touched`              | **high** | Auth bugs can lead to account takeover                                                     |
| `billing-file-touched`           | **high** | Billing bugs can cause financial loss                                                      |
| `security-file-touched`          | **high** | RLS / CORS / CSRF changes can expose data                                                  |
| `migration-changed`              | **high** | DB migrations are irreversible in production                                               |
| `test-deleted`                   | **high** | Deleting tests reduces confidence in future changes                                        |
| `reviewer-config-changed`        | **high** | A PR could weaken its own review (`ignore`, `base`)                                        |
| `ci-workflow-changed`            | **high** | Pipelines hold secrets and decide which checks run                                         |
| `agent-permissions-changed`      | **high** | Controls which tools and MCP servers agents use unprompted                                 |
| `agent-local-settings-committed` | **high** | Personal settings override the shared ones for everyone                                    |
| `agent-auto-run-added`           | **high** | Commands that run shell or skip prompts act without asking                                 |
| `codeowners-changed`             | **high** | Decides who must approve changes                                                           |
| `secret-material-committed`      | **high** | Keys, credentials, or infra state must not be committed                                    |
| `test-skipped`                   | **high** | Skipping or focusing tests hides failures from CI (conditional skips: medium)              |
| `env-var-file-changed`           | medium   | Env file changes can expose or break secrets                                               |
| `package-lock-changed`           | medium   | Lockfile changes can introduce supply chain issues                                         |
| `generated-file-edited`          | medium   | Hand edits to generated files drift from their source; check it was regenerated            |
| `public-route-changed`           | medium   | Page route changes can change who can reach a page, or break SEO, redirects, or user flows |
| `pricing-copy-changed`           | medium   | Pricing copy changes affect revenue and user expectations                                  |
| `dependency-added`               | medium   | New deps introduce maintenance and security surface                                        |
| `agent-instructions-changed`     | medium   | Agents follow these files on every task                                                    |
| `infra-changed`                  | medium   | Deployment and infrastructure changes affect production                                    |
| `package-manager-config-changed` | medium   | Registries and overrides decide what gets installed                                        |
| `git-hooks-changed`              | medium   | Hooks run on every developer machine                                                       |
| `lint-suppression-added`         | medium   | Suppressions hide the errors that checks exist to catch                                    |

Test files for auth, billing, security, or pricing (paths matching `*.test.*`, `*.spec.*`, `__tests__/`, `tests/`, or `test/`) are reported by those rules one level lower: high → medium, medium → low. The level is relative to the severity set in `rules`.

## Keywords inside file names

Besides their path patterns (`/auth/`, `auth.ts`, `/billing/`, `stripe.ts`, `permissions`, and so on), three rules match whole words anywhere in the path. Words are split at punctuation and camelCase, and two adjacent words in a segment also count joined, so `sign-in`, `LogIn`, `OAuth`, and `PayPal` match. The finding's `explain` names the word, for example `Matched built-in keyword 'oauth'`.

| Rule                    | Words                                                                                                                                                                                                                                                   |
| ----------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `auth-file-touched`     | auth, auth0, authn, authenticate, authentication, authenticator(s), credential(s), login(s), logout, mfa, 2fa, totp, nextauth, oauth, oauth2, oidc, openid, passkey(s), password(s), passwd, saml, signin, signout, signup, sso, webauthn               |
| `billing-file-touched`  | billing, billings, billable, invoice(s), invoicing, refund(s), payout(s), chargeback(s), coupon(s), and the providers adyen, braintree, btcpay, btcpayserver, chargebee, lemonsqueezy, mollie, paddle, paypal, razorpay, recurly, stripe, stripepayment |
| `security-file-touched` | security, permission(s), rbac, acl(s), authz, authorization, cors, csp, csrf, xsrf, encrypt, encrypted, encryption, decrypt, decrypted, decryption                                                                                                      |

Whole words do not match inside longer ones: `author`, `StripedRow`, and `securities` are not reported. `session` is still matched only as a file named `session.ts` or `session.tsx`, because a workout or chat session is as common as a sign-in session.

## Keywords that mean something else

The auth, billing, security, and pricing rules match keywords in the file path. A few keywords are skipped when the word right before them (earlier in the same path segment, or the last word of the previous segment) shows they name something else:

| Keyword        | Skipped after                                                                                                                                                                                 | Example skipped                                                     |
| -------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------- |
| `subscription` | calendar, feed, graphql, mailing, newsletter, notification(s), pubsub, push, realtime, rss, topic, websocket                                                                                  | `features/calendar-subscription/`, `graphqlSubscriptions.ts`        |
| `plans`        | day, diet, execution, exercise, lesson, meal, migration, nutrition, pension, query, registered, release, retirement, savings, sprint, study, terraform, test, training, travel, trip, workout | `registered-plans/`, `meal_plans.py`, `query-plans.mdx`             |
| `policy`       | cache, cancellation, confirmation, cookie(s), deprecation, editorial, error, event, privacy, refund, release, retry, return(s), shipping, support, usage, use, versioning                     | `privacy-policy.md`, `confirmation-policy.ts`                       |
| `checkout`     | the `post-checkout` git hook, and any path under `.github/`, `.githooks/`, `.git-hooks/`, `.gitlab/`, or `.husky/` (the CI and git-hooks rules report those files)                            | `.husky/post-checkout`, `.github/actions/cache-checkout/action.yml` |

Only that occurrence is skipped: any other keyword in the path still matches, so `src/billing/calendar-subscription.ts` is still high.

`billing-file-touched` reports a file one level lower (high → medium) when `payment` appears only in its file name, no other billing keyword matches, and one of its folders is a finance-domain folder: forecast, budget, budgeting, loan, mortgage, debt, amortization, calculator, cashflow, planner, projection, retirement, savings, or simulation (singular and plural). In a personal-finance app, `src/forecast/card-payments-term.ts` is the app's own data, not code that takes payments. A `payments/` folder, a payment file outside those folders, and a rename keep the full severity.

The lists are narrow on purpose. A path alone cannot tell a GraphQL `useSubscription.ts` from a billing one, a budgeting app's `subscriptions/` (bills the user tracks) from a SaaS subscription, or a `security/` folder of traded securities from security code, so those are still reported. When a repository's own vocabulary causes false positives, ignore the paths in `agent-pr-reviewer-lite.config.json`, as narrowly as possible:

```json
{
  "ignore": ["src/forecast/**", "app/models/security/**"]
}
```

`ignore` hides a path from every rule, so prefer a folder that holds only domain code. To keep a finding but stop it failing CI, change the rule's severity instead, for example `"rules": { "billing-file-touched": "medium" }`; that applies to the whole repository. With `--config-ref`, the ignore list comes from the base branch, so a pull request cannot add its own.

### Measuring accuracy

`bench/paths.json` holds real file paths from public repositories, each pinned to a commit and labeled by hand (`sensitive-auth`, `sensitive-billing`, `sensitive-security`, `pricing-copy`, `not-sensitive`, or `uncertain`). `pnpm test` runs `tests/bench-paths.test.ts`, which applies the built-in rules to those paths offline and prints precision and recall per rule (set `BENCH_VERBOSE=1` to list each miss). The numbers are printed, not asserted. Paths labeled `uncertain` are left out. The rules overlap on purpose, so a finding counts as correct when the security rule flags an auth file (and the reverse), when the billing rule flags pricing copy, or when the pricing rule flags billing code; recall is measured on each rule's own label.

## Custom rule scoring

Custom rules added via `extraRiskPaths` use whatever severity you configure (`low`, `medium`, or `high`). They are treated identically to built-in rules when computing the overall risk.

## JSON output

The `--format json` output includes:

```json
{
  "risk": "high",
  "findingCount": 3,
  "findings": [...],
  "requiredHumanReview": ["auth/session", "database migration"],
  "ci": {
    "failOn": "high",
    "result": "failed"
  }
}
```

The `risk` field is the overall risk level. `ci.result` is `"failed"` if `risk >= failOn`, otherwise `"passed"`.
