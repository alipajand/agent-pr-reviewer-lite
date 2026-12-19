/**
 * Offline accuracy report for the sensitive-area path rules.
 *
 * `bench/paths.json` holds real file paths from public repositories, each
 * pinned to a commit and labeled by hand. This suite runs the built-in rules
 * over those paths (no network, no git) and prints precision and recall per
 * rule. Precision and recall are printed, not asserted: a threshold would
 * fail on every relabel.
 *
 * What is asserted is detection against `bench/main-baseline.json`, the
 * findings a reference build (origin/main) reported for every
 * sensitive-labeled path and every path in `bench/guard-paths.txt`: the
 * current rules must keep each of those findings at the same or a higher
 * severity. Regenerate the baseline with `scripts/bench-baseline.mjs`.
 *
 * Set BENCH_VERBOSE=1 to list each false positive and false negative.
 */

import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { applyRules, DEFAULT_RULES } from "../src/rules.js";
import { RISK_LEVEL_ORDER } from "../src/types.js";
import type { ChangedFile, RiskFinding, RiskLevel } from "../src/types.js";

const __dirname = dirname(fileURLToPath(import.meta.url));

const LABELS = [
  "sensitive-auth",
  "sensitive-billing",
  "sensitive-security",
  "pricing-copy",
  "not-sensitive",
  "uncertain",
] as const;

type Label = (typeof LABELS)[number];

type BenchPath = {
  repo: string;
  sha: string;
  path: string;
  label: Label;
  reason: string;
};

const corpus = JSON.parse(
  readFileSync(resolve(__dirname, "../bench/paths.json"), "utf8"),
) as BenchPath[];

/**
 * `positive` is the label a rule exists to find (recall is measured on it).
 * `accepted` also counts as a correct finding: the rules overlap on purpose,
 * so the security rule flagging an auth file is not a false positive.
 */
const TARGETS: Array<{
  rule: string;
  positive: Label[];
  accepted: Label[];
}> = [
  {
    rule: "auth-file-touched",
    positive: ["sensitive-auth"],
    accepted: ["sensitive-auth", "sensitive-security"],
  },
  {
    rule: "billing-file-touched",
    positive: ["sensitive-billing"],
    accepted: ["sensitive-billing", "pricing-copy"],
  },
  {
    rule: "security-file-touched",
    positive: ["sensitive-security"],
    accepted: ["sensitive-security", "sensitive-auth"],
  },
  {
    rule: "pricing-copy-changed",
    positive: ["pricing-copy"],
    accepted: ["pricing-copy", "sensitive-billing"],
  },
];

const AREA_RULES = TARGETS.map((t) => t.rule);
const SENSITIVE: Label[] = [
  "sensitive-auth",
  "sensitive-billing",
  "sensitive-security",
  "pricing-copy",
];

type Score = {
  name: string;
  tp: number;
  fp: number;
  fn: number;
  falsePositives: string[];
  falseNegatives: string[];
};

function findingsFor(path: string): RiskFinding[] {
  return applyRules([{ path, status: "modified" }], DEFAULT_RULES).filter((f) =>
    AREA_RULES.includes(f.id),
  );
}

function score(
  name: string,
  flagged: (findings: RiskFinding[]) => boolean,
  positive: Label[],
  accepted: Label[],
): Score {
  const s: Score = {
    name,
    tp: 0,
    fp: 0,
    fn: 0,
    falsePositives: [],
    falseNegatives: [],
  };
  for (const entry of corpus) {
    if (entry.label === "uncertain") continue;
    const hit = flagged(findingsFor(entry.path));
    const where = `${entry.repo}:${entry.path} (${entry.label})`;
    if (hit && accepted.includes(entry.label)) s.tp++;
    else if (hit) {
      s.fp++;
      s.falsePositives.push(where);
    }
    if (!hit && positive.includes(entry.label)) {
      s.fn++;
      s.falseNegatives.push(where);
    }
  }
  return s;
}

function scoreAll(): Score[] {
  const scores = TARGETS.map((t) =>
    score(
      t.rule,
      (fs) => fs.some((f) => f.id === t.rule),
      t.positive,
      t.accepted,
    ),
  );
  scores.push(
    score(
      "any sensitive-area rule",
      (fs) => fs.length > 0,
      SENSITIVE,
      SENSITIVE,
    ),
    score(
      "any high finding",
      (fs) => fs.some((f) => f.severity === "high"),
      ["sensitive-auth", "sensitive-billing", "sensitive-security"],
      SENSITIVE,
    ),
  );
  return scores;
}

function pct(n: number, d: number): string {
  return d === 0 ? "n/a" : `${((100 * n) / d).toFixed(1)}%`;
}

describe("bench/paths.json corpus", () => {
  it("is well formed", () => {
    expect(corpus.length).toBeGreaterThan(0);
    const seen = new Set<string>();
    for (const entry of corpus) {
      expect(entry.repo).toMatch(/^[\w.-]+\/[\w.-]+$/);
      expect(entry.sha).toMatch(/^[0-9a-f]{40}$/);
      expect(entry.path).not.toMatch(/^\/|\\/);
      expect(LABELS).toContain(entry.label);
      expect(entry.reason.trim()).not.toBe("");
      const key = `${entry.repo}:${entry.path}`;
      expect(seen.has(key), `duplicate ${key}`).toBe(false);
      seen.add(key);
    }
  });

  it("pins one commit per repository", () => {
    const shas = new Map<string, Set<string>>();
    for (const { repo, sha } of corpus) {
      shas.set(repo, (shas.get(repo) ?? new Set()).add(sha));
    }
    for (const [repo, set] of shas) {
      expect(set.size, repo).toBe(1);
    }
  });

  it("reports precision and recall per rule", () => {
    const scores = scoreAll();
    const table = scores.map((s) => {
      const positives = s.tp + s.fn;
      return [
        s.name.padEnd(26),
        `TP ${String(s.tp).padStart(3)}`,
        `FP ${String(s.fp).padStart(3)}`,
        `FN ${String(s.fn).padStart(3)}`,
        `precision ${pct(s.tp, s.tp + s.fp).padStart(6)}`,
        `recall ${pct(positives - s.fn, positives).padStart(6)}`,
      ].join("  ");
    });
    console.log(
      `Sensitive-area rules on ${corpus.length} labeled paths:\n${table.join("\n")}`,
    );
    if (process.env.BENCH_VERBOSE) {
      for (const s of scores) {
        console.log(
          `\n${s.name}\n  false positives:\n    ${s.falsePositives.join("\n    ")}\n  false negatives:\n    ${s.falseNegatives.join("\n    ")}`,
        );
      }
    }
    for (const s of scores) {
      expect(s.tp + s.fp + s.fn).toBeGreaterThan(0);
    }
  });
});

type BaselineEntry = {
  path: string;
  previousPath?: string;
  findings: string[];
};

const baseline = JSON.parse(
  readFileSync(resolve(__dirname, "../bench/main-baseline.json"), "utf8"),
) as { ref: string; entries: BaselineEntry[] };

const guardPaths = readFileSync(
  resolve(__dirname, "../bench/guard-paths.txt"),
  "utf8",
)
  .split("\n")
  .filter((line) => line.trim() && !line.startsWith("#"));

/** The origin/main commit `bench/main-baseline.json` was generated from. */
const BASELINE_REF = "1c1071dc876001ff12e4788fd31256de09d3bc78";

/**
 * Paths where the current rules report less than the baseline, each with the
 * reason it is accepted and every finding the rules must report for it now
 * (rule id and severity, sorted). Keep this list short: its size is asserted,
 * an entry that is no longer weaker fails, and so does any other change to
 * its findings.
 */
const ACCEPTED_WEAKER: Record<string, { reason: string; findings: string[] }> =
  {
    ".husky/checkout-guard": {
      reason:
        "git hook: git-hooks-changed reports it; checkout here is git's, not a purchase",
      findings: ["git-hooks-changed:medium"],
    },
    ".githooks/post-checkout": {
      reason:
        "git's post-checkout hook: git-hooks-changed reports it at medium",
      findings: ["git-hooks-changed:medium"],
    },
    "src/accounts/registered-plans/index.ts": {
      reason:
        "issue #70: a registered plan is a retirement account type, not a pricing plan",
      findings: [],
    },
    "app/api/push-subscription/route.ts": {
      reason:
        "a Web Push subscription endpoint; push is in the same path segment",
      findings: [],
    },
  };

function changeFor(entry: {
  path: string;
  previousPath?: string;
}): ChangedFile {
  return entry.previousPath
    ? { path: entry.path, previousPath: entry.previousPath, status: "renamed" }
    : { path: entry.path, status: "modified" };
}

/** Baseline findings the current rules lose or report at a lower level. */
function weakerThanBaseline(entry: BaselineEntry): string[] {
  const now = new Map<string, number>();
  for (const f of applyRules([changeFor(entry)], DEFAULT_RULES)) {
    now.set(f.id, Math.max(now.get(f.id) ?? -1, RISK_LEVEL_ORDER[f.severity]));
  }
  return entry.findings.filter((finding) => {
    const [id, severity] = finding.split(":") as [string, RiskLevel];
    return (now.get(id) ?? -1) < RISK_LEVEL_ORDER[severity];
  });
}

describe("detection compared with bench/main-baseline.json", () => {
  it("was generated from the pinned reference commit", () => {
    expect(baseline.ref).toBe(BASELINE_REF);
  });

  it("accepts exactly four weaker paths, all in the baseline", () => {
    expect(Object.keys(ACCEPTED_WEAKER)).toHaveLength(4);
    for (const path of Object.keys(ACCEPTED_WEAKER)) {
      expect(
        baseline.entries.some((e) => e.path === path && !e.previousPath),
        path,
      ).toBe(true);
    }
  });

  it("covers every sensitive-labeled corpus path and guard path", () => {
    const keys = new Set(
      baseline.entries.map((e) => `${e.path} <- ${e.previousPath ?? ""}`),
    );
    for (const entry of corpus) {
      if (SENSITIVE.includes(entry.label)) {
        expect(keys.has(`${entry.path} <- `), entry.path).toBe(true);
      }
    }
    for (const line of guardPaths) {
      const [path, previousPath] = line.split(" <- ");
      expect(keys.has(`${path} <- ${previousPath ?? ""}`), line).toBe(true);
    }
  });

  it.each(baseline.entries.map((e) => [e.path, e] as const))(
    "%s keeps the baseline findings",
    (_, entry) => {
      const weaker = weakerThanBaseline(entry);
      const accepted =
        entry.previousPath === undefined
          ? ACCEPTED_WEAKER[entry.path]
          : undefined;
      if (accepted) {
        expect(weaker, "stale ACCEPTED_WEAKER entry").not.toEqual([]);
        const now = applyRules([changeFor(entry)], DEFAULT_RULES)
          .map((f) => `${f.id}:${f.severity}`)
          .sort();
        expect(now).toEqual(accepted.findings);
      } else {
        expect(weaker).toEqual([]);
      }
    },
  );

  it("loses no high finding on a sensitive-labeled path", () => {
    const lost: string[] = [];
    for (const entry of baseline.entries) {
      const corpusEntry = corpus.find((c) => c.path === entry.path);
      if (!corpusEntry || !SENSITIVE.includes(corpusEntry.label)) continue;
      for (const finding of weakerThanBaseline(entry)) {
        if (finding.endsWith(":high")) lost.push(`${entry.path} ${finding}`);
      }
    }
    expect(lost).toEqual([]);
  });
});
