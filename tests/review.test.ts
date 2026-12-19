/**
 * reviewChanges against real, isolated git repositories. Each test builds a
 * base commit and a head commit and reviews `main...HEAD` with `cwd` set to
 * the repository, so the process working directory is never changed.
 */
import { afterEach, describe, expect, it } from "vitest";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ReviewError, reviewChanges } from "../src/review.js";
import { loadCodeowners } from "../src/codeowners.js";
import {
  applyRuleSettings,
  DEFAULT_RULES,
  buildExtraRules,
} from "../src/rules.js";

const repos: string[] = [];

afterEach(() => {
  for (const dir of repos.splice(0))
    rmSync(dir, { recursive: true, force: true });
});

function git(args: string[], cwd: string): string {
  const r = spawnSync("git", args, { cwd, encoding: "utf8" });
  if (r.status !== 0)
    throw new Error(`git ${args.join(" ")} failed:\n${r.stderr}`);
  return r.stdout;
}

function write(dir: string, files: Record<string, string>): void {
  for (const [rel, content] of Object.entries(files)) {
    const full = join(dir, rel);
    mkdirSync(join(full, ".."), { recursive: true });
    writeFileSync(full, content, "utf8");
  }
}

function commit(dir: string, message: string): void {
  git(["add", "-A"], dir);
  git(["commit", "-q", "-m", message], dir);
}

/** A repository with `base` committed on main and `head` on a feature branch. */
function repoWith(
  base: Record<string, string>,
  head: Record<string, string>,
): string {
  const dir = mkdtempSync(join(tmpdir(), "apr-review-"));
  repos.push(dir);
  git(["init", "-q"], dir);
  git(["config", "user.email", "ci@example.com"], dir);
  git(["config", "user.name", "CI Test"], dir);
  git(["config", "commit.gpgsign", "false"], dir);
  git(["checkout", "-q", "-b", "main"], dir);
  write(dir, { "README.md": "# base\n", ...base });
  commit(dir, "base");
  git(["checkout", "-q", "-b", "feature"], dir);
  write(dir, head);
  commit(dir, "head");
  return dir;
}

function ids(dir: string, options = {}): string[] {
  return reviewChanges({
    base: "main",
    cwd: dir,
    ...options,
  }).report.findings.map((f) => f.id);
}

describe("reviewChanges", () => {
  it("reviews main...HEAD in cwd and applies the fail-on threshold", () => {
    const dir = repoWith({}, { "src/auth/session.ts": "export {};\n" });
    const result = reviewChanges({ base: "main", cwd: dir });
    expect(result.base).toBe("main");
    expect(result.head).toBe("HEAD");
    expect(result.failOn).toBe("high");
    expect(result.report.overallRisk).toBe("high");
    expect(result.failed).toBe(true);
    expect(
      reviewChanges({ base: "main", cwd: dir, failOn: "high" }).failed,
    ).toBe(true);
  });

  it("takes base and failOn from the config read at configRef", () => {
    const dir = repoWith(
      {
        "agent-pr-reviewer-lite.config.json": '{"base":"main","failOn":"low"}',
      },
      { "docs/guide.md": "hello\n" },
    );
    const result = reviewChanges({ configRef: "main", cwd: dir });
    expect(result.base).toBe("main");
    expect(result.failOn).toBe("low");
  });

  it("ignores a config the pull request adds when configRef is the base", () => {
    const dir = repoWith(
      {},
      {
        "agent-pr-reviewer-lite.config.json":
          '{"ignore":["**"],"failOn":"high"}',
        ".github/workflows/ci.yml": "on: push\n",
      },
    );
    const result = reviewChanges({ base: "main", configRef: "main", cwd: dir });
    expect(result.config).toBeNull();
    expect(result.report.findings.map((f) => f.id)).toContain(
      "ci-workflow-changed",
    );
  });

  it("throws a config ReviewError for an explicit config path missing at configRef", () => {
    const dir = repoWith({}, { "a.txt": "a\n" });
    expect(() =>
      reviewChanges({
        base: "main",
        configRef: "main",
        configPath: "review.json",
        cwd: dir,
      }),
    ).toThrowError(expect.objectContaining({ stage: "config" }) as Error);
  });

  it("throws a changes ReviewError with the refs for an unknown base", () => {
    const dir = repoWith({}, { "a.txt": "a\n" });
    try {
      reviewChanges({ base: "no-such-ref", cwd: dir });
      expect.unreachable();
    } catch (err) {
      expect(err).toBeInstanceOf(ReviewError);
      expect((err as ReviewError).stage).toBe("changes");
      expect((err as ReviewError).base).toBe("no-such-ref");
    }
  });

  it("rejects invalid presets as an options error", () => {
    const dir = repoWith({}, { "a.txt": "a\n" });
    expect(() =>
      reviewChanges({ base: "main", cwd: dir, presets: ["nope" as never] }),
    ).toThrowError(expect.objectContaining({ stage: "options" }) as Error);
  });
});

describe("dependency-added", () => {
  it("reports a dependency added to an existing dependencies block", () => {
    const base = JSON.stringify(
      { name: "x", dependencies: { react: "^19.0.0" } },
      null,
      2,
    );
    const head = JSON.stringify(
      { name: "x", dependencies: { lodash: "^4.17.21", react: "^19.0.0" } },
      null,
      2,
    );
    const dir = repoWith({ "package.json": base }, { "package.json": head });
    const findings = reviewChanges({
      base: "main",
      cwd: dir,
    }).report.findings.filter((f) => f.id === "dependency-added");
    expect(findings.map((f) => f.reason)).toEqual(["Added dependency: lodash"]);
  });

  it("does not report a version bump of an existing dependency", () => {
    const dir = repoWith(
      { "apps/web/package.json": '{"dependencies":{"react":"^18.0.0"}}' },
      { "apps/web/package.json": '{"dependencies":{"react":"^19.0.0"}}' },
    );
    expect(ids(dir)).not.toContain("dependency-added");
  });
});

describe("content rules cannot be hidden from the diff", () => {
  it("reads added lines of a file whose name contains a space", () => {
    const dir = repoWith(
      {},
      { "src/my file.test.ts": "it.only('x', () => {});\n" },
    );
    expect(ids(dir)).toContain("test-skipped");
  });

  it("does not let an added `++ b/...` line redirect later lines", () => {
    const dir = repoWith(
      { "src/a.test.ts": "// a\n" },
      { "src/a.test.ts": "// a\n++ b/decoy.txt\nit.only('x', () => {});\n" },
    );
    expect(ids(dir)).toContain("test-skipped");
  });

  it("reads added lines when .gitattributes marks files -diff", () => {
    const dir = repoWith(
      { ".gitattributes": "* -diff\n" },
      { "src/b.test.ts": "it.only('x', () => {});\n" },
    );
    expect(ids(dir)).toContain("test-skipped");
  });

  it("inspects added lines past the first 5,000 of a file", () => {
    const filler = "// filler\n".repeat(6000);
    const dir = repoWith(
      {},
      { "src/c.test.ts": `${filler}it.only('x', () => {});\n` },
    );
    expect(ids(dir)).toContain("test-skipped");
  });
});

describe("reviewer config protection", () => {
  it("flags an upper-case config file name and ignore cannot hide it", () => {
    const dir = repoWith(
      { "AGENT-PR-REVIEWER-LITE.CONFIG.JSON": '{"ignore":["**"]}' },
      {
        "AGENT-PR-REVIEWER-LITE.CONFIG.JSON":
          '{"ignore":["**"],"failOn":"high"}',
      },
    );
    const result = reviewChanges({
      base: "main",
      cwd: dir,
      configPath: "AGENT-PR-REVIEWER-LITE.CONFIG.JSON",
    });
    expect(result.report.findings.map((f) => f.id)).toContain(
      "reviewer-config-changed",
    );
  });
});

describe("CODEOWNERS", () => {
  it("returns no owners rather than the working tree's copy when the ref cannot be read", () => {
    const dir = repoWith({}, { ".github/CODEOWNERS": "* @attacker\n" });
    expect(loadCodeowners("no-such-ref", dir)).toEqual([]);
    expect(loadCodeowners(undefined, dir).map((r) => r.owners)).toEqual([
      ["@attacker"],
    ]);
  });
});

describe("applyRuleSettings", () => {
  it("does not read Object.prototype for rule IDs such as constructor", () => {
    const rules = applyRuleSettings(
      [
        ...DEFAULT_RULES,
        ...buildExtraRules([
          {
            id: "constructor",
            label: "x",
            severity: "high",
            patterns: ["x/**"],
          },
        ]),
      ],
      { "auth-file-touched": "medium" },
    );
    expect(rules.find((r) => r.id === "constructor")?.severity).toBe("high");
  });
});
