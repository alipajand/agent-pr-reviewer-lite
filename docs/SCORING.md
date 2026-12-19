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

Besides their path patterns (`/auth/`, `auth.ts`, `/billing/`, `stripe.ts`, `permissions`, `payment`, and so on), three rules match listed words anywhere in the path. The path patterns are unchanged and still match inside longer words: `/payment/i` matches `repayment.ts`, and `jwt` matches `sdjwt`.

The listed words match whole words only. Each path segment is split into words at every character other than a letter or digit, and at camelCase boundaries (a lowercase letter followed by a capital, or a run of capitals followed by a capital and a lowercase letter); digits form their own words, so `OAuth2Client` gives o, auth, 2, client. A listed word matches when a word equals it, ignoring case, so `MyStripeClient.ts` matches stripe but `StripedRow.tsx` (striped), `author.ts`, and `securities/` do not. These pairs of adjacent words in the same segment also match joined: 2+fa, o+auth, pass+key, pass+keys, pay+pal, sign+in, sign+out, sign+up, web+authn. So `sign-in.tsx`, `OAuthClient.ts`, and `PayPalButton.tsx` match; `appendLogInFile.ts` and `getOpenId.ts` do not. The finding's `explain` names the word, for example `Matched built-in keyword 'oauth'`.

| Rule                    | Words                                                                                                                                                                                                                                           |
| ----------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `auth-file-touched`     | auth, authn, authenticate, authentication, authenticator(s), credential(s), login(s), logout, mfa, 2fa, totp, nextauth, oauth, oidc, openid, passkey(s), password(s), passwd, saml, signin, signout, signup, sso, webauthn                      |
| `billing-file-touched`  | billing, billings, billable, invoice(s), invoicing, refund(s), payout(s), chargeback(s), coupon(s), and the providers adyen, braintree, btcpay, btcpayserver, chargebee, lemonsqueezy, mollie, paypal, razorpay, recurly, stripe, stripepayment |
| `security-file-touched` | security, permission(s), rbac, acl(s), authz, authorization, cors, csp, csrf, xsrf, encrypt, encrypted, encryption, decrypt, decrypted, decryption                                                                                              |

`session` is still matched only as a file named `session.ts` or `session.tsx`, because a workout or chat session is as common as a sign-in session.

## Keywords that mean something else

Four keywords from the path patterns are skipped in a few contexts. A skip applies only when nothing else in the path matches any auth, billing, security, or pricing pattern or word; otherwise every keyword is reported as before. So `src/billing/calendar-subscription.ts` and `src/payments/calendar-subscription.ts` keep their billing and pricing findings, and `billing/privacy-policy.ts` keeps its security finding.

| Keyword        | Skipped when                                                                                                                                                                                   | Example skipped                                                     |
| -------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------- |
| `subscription` | the word before it is calendar, feed, graphql, mailing, newsletter, notification(s), pubsub, push, realtime, rss, topic, or websocket                                                          | `features/calendar-subscription/`, `graphqlSubscriptions.ts`        |
| `plans`        | the word before it is day, diet, execution, exercise, lesson, meal, migration, nutrition, pension, query, registered, retirement, sprint, study, terraform, training, travel, trip, or workout | `registered-plans/`, `meal_plans.py`, `query-plans.mdx`             |
| `policy`       | the word before it is privacy, cancellation, refund, return(s), or shipping, or the two words before it are acceptable use                                                                     | `privacy-policy.md`, `acceptable-use-policy.md`                     |
| `checkout`     | the path also matches a `ci-workflow-changed` or `git-hooks-changed` pattern                                                                                                                   | `.husky/post-checkout`, `.github/actions/cache-checkout/action.yml` |

"The word before it" is the nearest word earlier in the same path segment, never a parent folder: `src/notifications/subscription.ts` and `src/use/policy.ts` are reported as before. The look-back is bounded: it stops at `/` or `\`, after more than 3 separator characters, or at a run of more than 40 letters and digits, and then nothing is skipped.

Because of the `checkout` skip, a git hook such as `.husky/post-checkout` or `.githooks/post-checkout` is reported by `git-hooks-changed` at medium instead of by `billing-file-touched` at high, and a CI file such as `.github/actions/cache-checkout/action.yml` by `ci-workflow-changed` at high. The `git-hooks-changed` patterns include hook-manager config files at any depth (`lefthook.yml`, `lefthook-local.yml`, `.pre-commit-config.yaml`, `.lintstagedrc*`, `lint-staged.config.*`), so `src/checkout/lefthook.yml` is also reported as a git hook (medium) rather than billing. `checkout` anywhere else, including `app/(shop)/post-checkout/route.ts` and `.github/checkout/handler.ts`, is still billing.

The lists are narrow on purpose: when a word could name the sensitive meaning (`use-policy.ts`, `event-policy.json`, `cookie-policy.ts`, `test-plans/`), it is not listed. A path alone cannot tell a GraphQL `useSubscription.ts` from a billing one, a budgeting app's `subscriptions/` (bills the user tracks) or `forecast/card-payments-term.ts` from billing code, or a `security/` folder of traded securities from security code, so those are still reported at full severity. When a repository's own vocabulary causes false positives, ignore the paths in `agent-pr-reviewer-lite.config.json`, as narrowly as possible:

```json
{
  "ignore": ["src/forecast/**", "app/models/security/**"]
}
```

`ignore` hides a path from every rule, so prefer a folder that holds only domain code. To keep a finding but stop it failing CI, change the rule's severity instead, for example `"rules": { "billing-file-touched": "medium" }`; that applies to the whole repository. With `--config-ref`, the ignore list comes from the base branch, so a pull request cannot add its own.

### Measuring accuracy

`bench/paths.json` holds real file paths from public repositories, each pinned to a commit and labeled by hand (`sensitive-auth`, `sensitive-billing`, `sensitive-security`, `pricing-copy`, `not-sensitive`, or `uncertain`). `pnpm test` runs `tests/bench-paths.test.ts`, which applies the built-in rules to those paths offline and prints precision and recall per rule (set `BENCH_VERBOSE=1` to list each miss). Precision and recall are printed, not asserted. Paths labeled `uncertain` are left out. The rules overlap on purpose, so a finding counts as correct when the security rule flags an auth file (and the reverse), when the billing rule flags pricing copy, or when the pricing rule flags billing code; recall is measured on each rule's own label.

Detection is asserted. `bench/main-baseline.json` records the findings a reference build reported for every sensitive-labeled path and every path in `bench/guard-paths.txt` (look-alikes of the skipped keywords). The test fails if the current rules drop one of those findings or report it at a lower severity, except for the few paths listed with a reason in `ACCEPTED_WEAKER`. After changing the corpus or the guard paths, regenerate the baseline from a build of the reference commit with `scripts/bench-baseline.mjs` (usage is in the script).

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
