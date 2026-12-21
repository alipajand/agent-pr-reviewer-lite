/**
 * In-process tests for the CLI `run` entrypoint.
 *
 * Unlike the subprocess e2e tests, these import src/cli.ts directly and invoke
 * `run(argv)` so the logic is measured by coverage. console.log and
 * console.error are stubbed; a temp git repo + chdir provides a real diff
 * for getChangedFiles to read.
 *
 * Exit handling: run() sets process.exitCode instead of calling process.exit
 * (#81), so the helper reads and restores it. process.exit is stubbed to throw
 * so a regression that calls it fails the test instead of killing the worker.
 * An undefined captured code means run() left the exit code unset (exit 0).
 */

import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { spawnSync } from "node:child_process";
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { run } from "../src/cli.js";

// ─── exit / console capture ───────────────────────────────────────────────────

type Captured = {
  stdout: string;
  stderr: string;
  exitCode: number | undefined;
};

/** Invoke run() with the given flags, capturing stdout/stderr/exit code. */
async function runCli(flags: string[]): Promise<Captured> {
  const out: string[] = [];
  const err: string[] = [];
  const previousExitCode = process.exitCode;
  process.exitCode = undefined;

  const logSpy = vi.spyOn(console, "log").mockImplementation((...args) => {
    out.push(args.join(" "));
  });
  const errSpy = vi.spyOn(console, "error").mockImplementation((...args) => {
    err.push(args.join(" "));
  });
  const exitSpy = vi.spyOn(process, "exit").mockImplementation(((
    code?: number,
  ) => {
    throw new Error(`run() called process.exit(${String(code)})`);
  }) as never);

  let exitCode: number | undefined;
  try {
    await run(["node", "cli", ...flags]);
  } finally {
    const code = process.exitCode;
    exitCode = code === undefined ? undefined : Number(code);
    process.exitCode = previousExitCode;
    logSpy.mockRestore();
    errSpy.mockRestore();
    exitSpy.mockRestore();
  }

  return { stdout: out.join("\n"), stderr: err.join("\n"), exitCode };
}

// ─── temp git repo helpers ────────────────────────────────────────────────────

function git(args: string[], cwd: string): void {
  const r = spawnSync("git", args, { cwd, encoding: "utf8" });
  if (r.status !== 0) {
    throw new Error(`git ${args.join(" ")} failed:\n${r.stderr}`);
  }
}

function makeRepo(): string {
  const dir = mkdtempSync(join(tmpdir(), "apr-cli-unit-"));
  git(["init"], dir);
  git(["config", "user.email", "ci@example.com"], dir);
  git(["config", "user.name", "CI Test"], dir);
  // Isolated repos must never inherit the host's commit-signing config.
  git(["config", "commit.gpgsign", "false"], dir);
  git(["checkout", "-b", "main"], dir);
  return dir;
}

function writeAndCommit(
  dir: string,
  files: Record<string, string>,
  message: string,
): void {
  for (const [rel, content] of Object.entries(files)) {
    const full = join(dir, rel);
    mkdirSync(join(full, ".."), { recursive: true });
    writeFileSync(full, content, "utf8");
  }
  git(["add", "-A"], dir);
  git(["commit", "-m", message], dir);
}

const cleanups: string[] = [];
let originalCwd: string | undefined;

afterEach(() => {
  if (originalCwd) {
    process.chdir(originalCwd);
    originalCwd = undefined;
  }
  for (const dir of cleanups.splice(0)) {
    try {
      rmSync(dir, { recursive: true, force: true });
    } catch {
      // best-effort
    }
  }
});

/** Make a repo with a baseline commit and chdir into it. */
function setup(): string {
  const dir = makeRepo();
  cleanups.push(dir);
  writeAndCommit(dir, { "README.md": "# baseline\n" }, "baseline");
  originalCwd = process.cwd();
  process.chdir(dir);
  return dir;
}

// ─── argument validation ──────────────────────────────────────────────────────

describe("run — argument validation", () => {
  it("exits 2 for an unknown option", async () => {
    setup();
    const { exitCode } = await runCli(["--no-such-flag"]);
    expect(exitCode).toBe(2);
  });

  it("exits 2 with a helpful message for an invalid --format", async () => {
    setup();
    const { exitCode, stderr } = await runCli([
      "--base",
      "HEAD~1",
      "--head",
      "HEAD",
      "--format",
      "xml",
    ]);
    expect(exitCode).toBe(2);
    expect(stderr).toMatch(/--format "xml" is not valid/);
  });

  it("exits 2 with a helpful message for an invalid --fail-on", async () => {
    setup();
    const { exitCode, stderr } = await runCli([
      "--base",
      "HEAD~1",
      "--head",
      "HEAD",
      "--fail-on",
      "critical",
    ]);
    expect(exitCode).toBe(2);
    expect(stderr).toMatch(/--fail-on "critical" is not valid/);
  });
});

// ─── config loading errors ────────────────────────────────────────────────────

describe("run — config errors", () => {
  it("exits 2 when an explicit --config file is malformed JSON", async () => {
    const repo = setup();
    const badConfig = join(repo, "bad.config.json");
    writeFileSync(badConfig, "{ not valid json", "utf8");

    const { exitCode, stderr } = await runCli([
      "--config",
      badConfig,
      "--base",
      "HEAD~1",
      "--head",
      "HEAD",
    ]);
    expect(exitCode).toBe(2);
    expect(stderr).toMatch(/Failed to load config file/);
  });
});

// ─── git errors ───────────────────────────────────────────────────────────────

describe("run — git errors", () => {
  it("exits 2 when the base ref does not exist", async () => {
    setup();
    const { exitCode, stderr } = await runCli([
      "--base",
      "nonexistent-ref-xyz",
      "--head",
      "HEAD",
    ]);
    expect(exitCode).toBe(2);
    expect(stderr).toMatch(/git command failed/);
  });
});

// ─── output formats ───────────────────────────────────────────────────────────

describe("run — output formats", () => {
  it("text format: low risk yields no exit call and prints 'Low'", async () => {
    const repo = setup();
    writeAndCommit(
      repo,
      { "utils/helpers.ts": "export const a = 1;\n" },
      "add helper",
    );

    const { exitCode, stdout } = await runCli([
      "--base",
      "HEAD~1",
      "--head",
      "HEAD",
    ]);
    expect(exitCode).toBeUndefined();
    expect(stdout).toMatch(/Agent PR Risk: Low/);
  });

  it("json format: emits parseable JSON with the expected schema", async () => {
    const repo = setup();
    writeAndCommit(
      repo,
      { "utils/helpers.ts": "export const a = 1;\n" },
      "add helper",
    );

    const { stdout } = await runCli([
      "--base",
      "HEAD~1",
      "--head",
      "HEAD",
      "--format",
      "json",
    ]);
    const parsed = JSON.parse(stdout) as Record<string, unknown>;
    expect(parsed).toHaveProperty("risk");
    expect(parsed).toHaveProperty("findingCount");
    expect(parsed).toHaveProperty("ci");
  });

  it("markdown format: emits the markdown heading", async () => {
    const repo = setup();
    writeAndCommit(
      repo,
      { "utils/helpers.ts": "export const a = 1;\n" },
      "add helper",
    );

    const { stdout } = await runCli([
      "--base",
      "HEAD~1",
      "--head",
      "HEAD",
      "--format",
      "markdown",
    ]);
    expect(stdout).toMatch(/^## Agent PR Risk:/m);
  });

  it("sarif format: emits SARIF JSON", async () => {
    const repo = setup();
    writeAndCommit(
      repo,
      { "src/auth/session.ts": "export const a = 1;\n" },
      "add auth",
    );

    const { stdout } = await runCli([
      "--base",
      "HEAD~1",
      "--head",
      "HEAD",
      "--format",
      "sarif",
    ]);
    const parsed = JSON.parse(stdout) as Record<string, unknown>;
    expect(parsed).toHaveProperty("version", "2.1.0");
  });

  it("junit format: emits XML", async () => {
    const repo = setup();
    writeAndCommit(
      repo,
      { "src/auth/session.ts": "export const a = 1;\n" },
      "add auth",
    );

    const { stdout } = await runCli([
      "--base",
      "HEAD~1",
      "--head",
      "HEAD",
      "--format",
      "junit",
    ]);
    expect(stdout).toMatch(/^<\?xml version="1\.0" encoding="UTF-8"\?>/);
  });

  it("text explain mode includes rule-trigger details", async () => {
    const repo = setup();
    writeAndCommit(
      repo,
      { "src/auth/session.ts": "export const a = 1;\n" },
      "add auth",
    );

    const { stdout } = await runCli([
      "--base",
      "HEAD~1",
      "--head",
      "HEAD",
      "--explain",
    ]);
    expect(stdout).toContain("explain:");
    expect(stdout).toContain("Matched built-in path pattern");
  });

  it("changed-files input mode reads newline-delimited paths", async () => {
    const repo = setup();
    const inputPath = join(repo, "changed-files.txt");
    writeFileSync(inputPath, "src/auth/session.ts\n", "utf8");

    const { exitCode, stdout } = await runCli(["--changed-files", inputPath]);
    expect(exitCode).toBe(1);
    expect(stdout).toMatch(/Agent PR Risk: High/);
  });

  it("preset rules trigger additional findings", async () => {
    const repo = setup();
    writeAndCommit(
      repo,
      {
        "app/api/users/route.ts": "export const GET = () => new Response();\n",
      },
      "add api route",
    );

    const { exitCode, stdout } = await runCli([
      "--base",
      "HEAD~1",
      "--head",
      "HEAD",
      "--preset",
      "nextjs-saas",
    ]);
    expect(exitCode).toBe(1);
    expect(stdout).toContain("Next.js API route changed");
  });
});

// ─── risk → exit code ─────────────────────────────────────────────────────────

describe("run — risk to exit code", () => {
  it("exits 1 when a high-risk auth file changes with --fail-on high", async () => {
    const repo = setup();
    writeAndCommit(
      repo,
      { "src/auth/session.ts": "export const s = 1;\n" },
      "add auth",
    );

    const { exitCode, stdout } = await runCli([
      "--base",
      "HEAD~1",
      "--head",
      "HEAD",
      "--fail-on",
      "high",
    ]);
    expect(exitCode).toBe(1);
    expect(stdout).toMatch(/High/);
  });

  it("exits 0 (no exit call) for a medium finding when --fail-on high", async () => {
    const repo = setup();
    writeAndCommit(
      repo,
      { "pnpm-lock.yaml": "lockfileVersion: '6.0'\n" },
      "add lock",
    );

    const { exitCode, stdout } = await runCli([
      "--base",
      "HEAD~1",
      "--head",
      "HEAD",
      "--fail-on",
      "high",
    ]);
    expect(exitCode).toBeUndefined();
    expect(stdout).toMatch(/Medium/);
  });
});

// ─── config-driven behavior ───────────────────────────────────────────────────

describe("run — config file behavior", () => {
  it("honors failOn from the config file (medium) → exits 1 on a lockfile change", async () => {
    const repo = setup();
    writeFileSync(
      join(repo, "agent-pr-reviewer-lite.config.json"),
      JSON.stringify({ failOn: "medium" }),
      "utf8",
    );
    git(["add", "-A"], repo);
    git(["commit", "-m", "add config"], repo);
    writeAndCommit(
      repo,
      { "pnpm-lock.yaml": "lockfileVersion: '6.0'\n" },
      "add lock",
    );

    const { exitCode, stdout } = await runCli([
      "--base",
      "HEAD~1",
      "--head",
      "HEAD",
    ]);
    expect(exitCode).toBe(1);
    expect(stdout).toMatch(/Medium/);
  });

  it("honors ignore patterns from config → risky file filtered to low risk", async () => {
    const repo = setup();
    writeFileSync(
      join(repo, "agent-pr-reviewer-lite.config.json"),
      JSON.stringify({ ignore: ["src/auth/**"] }),
      "utf8",
    );
    git(["add", "-A"], repo);
    git(["commit", "-m", "add config"], repo);
    writeAndCommit(
      repo,
      { "src/auth/session.ts": "export const s = 1;\n" },
      "add auth",
    );

    const { exitCode, stdout } = await runCli([
      "--base",
      "HEAD~1",
      "--head",
      "HEAD",
      "--fail-on",
      "high",
    ]);
    expect(exitCode).toBeUndefined();
    expect(stdout).toMatch(/Low/);
  });

  it("applies extraRiskPaths from config to flag a custom path", async () => {
    const repo = setup();
    writeFileSync(
      join(repo, "agent-pr-reviewer-lite.config.json"),
      JSON.stringify({
        extraRiskPaths: [
          {
            id: "custom-rule",
            label: "Custom area changed",
            severity: "high",
            patterns: ["src/custom/**"],
          },
        ],
      }),
      "utf8",
    );
    git(["add", "-A"], repo);
    git(["commit", "-m", "add config"], repo);
    writeAndCommit(
      repo,
      { "src/custom/thing.ts": "export const t = 1;\n" },
      "touch custom",
    );

    const { exitCode, stdout } = await runCli([
      "--base",
      "HEAD~1",
      "--head",
      "HEAD",
      "--format",
      "json",
      "--fail-on",
      "high",
    ]);
    expect(exitCode).toBe(1);
    const parsed = JSON.parse(stdout) as { findings: Array<{ id: string }> };
    expect(parsed.findings.some((f) => f.id === "custom-rule")).toBe(true);
  });
});

// ─── --github-comment guard ───────────────────────────────────────────────────

describe("run — --github-comment without env", () => {
  const savedEnv: Record<string, string | undefined> = {};

  afterEach(() => {
    for (const key of [
      "GITHUB_TOKEN",
      "GITHUB_REPOSITORY",
      "GITHUB_EVENT_PATH",
    ]) {
      if (savedEnv[key] === undefined) delete process.env[key];
      else process.env[key] = savedEnv[key];
    }
  });

  it("is a no-op locally (no GitHub env) and still prints the report", async () => {
    for (const key of [
      "GITHUB_TOKEN",
      "GITHUB_REPOSITORY",
      "GITHUB_EVENT_PATH",
    ]) {
      savedEnv[key] = process.env[key];
      delete process.env[key];
    }

    const repo = setup();
    writeAndCommit(
      repo,
      { "utils/helpers.ts": "export const a = 1;\n" },
      "add helper",
    );

    const { exitCode, stdout } = await runCli([
      "--base",
      "HEAD~1",
      "--head",
      "HEAD",
      "--github-comment",
    ]);
    expect(exitCode).toBeUndefined();
    expect(stdout).toMatch(/Agent PR Risk: Low/);
  });
});

describe("run — --github-comment request timeout (#84)", () => {
  const keys = ["GITHUB_TOKEN", "GITHUB_REPOSITORY", "GITHUB_EVENT_PATH"];
  const savedEnv: Record<string, string | undefined> = {};
  const token = "ghs_clitoken_do_not_leak_9876543210";

  beforeEach(() => {
    for (const key of keys) savedEnv[key] = process.env[key];
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    for (const key of keys) {
      if (savedEnv[key] === undefined) delete process.env[key];
      else process.env[key] = savedEnv[key];
    }
  });

  /**
   * Point the comment at a PR and make every request fail the way
   * AbortSignal.timeout does, so the CLI sees a timed-out comment post.
   */
  function stubTimedOutGitHub(): void {
    const eventDir = mkdtempSync(join(tmpdir(), "apr-cli-event-"));
    cleanups.push(eventDir);
    const eventPath = join(eventDir, "event.json");
    writeFileSync(eventPath, JSON.stringify({ pull_request: { number: 3 } }));
    process.env.GITHUB_TOKEN = token;
    process.env.GITHUB_REPOSITORY = "owner/repo";
    process.env.GITHUB_EVENT_PATH = eventPath;
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => {
        throw new DOMException(
          "The operation was aborted due to timeout",
          "TimeoutError",
        );
      }),
    );
  }

  it("warns and keeps exit 1 when the risk fails the threshold", async () => {
    const repo = setup();
    writeAndCommit(
      repo,
      { "src/auth/session.ts": "export const s = 1;\n" },
      "add auth",
    );
    stubTimedOutGitHub();

    const { exitCode, stdout, stderr } = await runCli([
      "--base",
      "HEAD~1",
      "--head",
      "HEAD",
      "--github-comment",
    ]);
    expect(exitCode).toBe(1);
    expect(stdout).toMatch(/Agent PR Risk: High/);
    expect(stderr).toContain(
      "Warning: Failed to post GitHub comment: GitHub API request timed out after 30000 ms listing comments",
    );
    expect(stderr).not.toContain(token);
  });

  it("warns and keeps exit 0 when the risk is below the threshold", async () => {
    const repo = setup();
    writeAndCommit(
      repo,
      { "utils/helpers.ts": "export const a = 1;\n" },
      "add helper",
    );
    stubTimedOutGitHub();

    const { exitCode, stderr } = await runCli([
      "--base",
      "HEAD~1",
      "--head",
      "HEAD",
      "--github-comment",
    ]);
    expect(exitCode).toBeUndefined();
    expect(stderr).toContain("Warning: Failed to post GitHub comment:");
    expect(stderr).not.toContain(token);
  });
});

describe("run — ignore patterns cannot weaken the review", () => {
  it("still reports a reviewer config change even when the config ignores everything", async () => {
    const repo = setup();
    writeAndCommit(
      repo,
      {
        "agent-pr-reviewer-lite.config.json": JSON.stringify({
          ignore: ["**"],
        }),
        "src/auth/session.ts": "export {};\n",
      },
      "weaken review",
    );

    const { exitCode, stdout } = await runCli([
      "--base",
      "HEAD~1",
      "--head",
      "HEAD",
    ]);
    expect(exitCode).toBe(1);
    expect(stdout).toContain("agent-pr-reviewer-lite.config.json");
    expect(stdout).not.toContain("src/auth/session.ts");
  });

  it("reports a rename whose previous path is not ignored", async () => {
    const repo = setup();
    writeFileSync(
      join(repo, "agent-pr-reviewer-lite.config.json"),
      JSON.stringify({ ignore: ["scratch/**"] }),
      "utf8",
    );
    writeAndCommit(
      repo,
      { "src/auth/tokens.ts": "export const s = 1;\n" },
      "add auth",
    );
    mkdirSync(join(repo, "scratch"));
    git(["mv", "src/auth/tokens.ts", "scratch/tokens.ts"], repo);
    git(["commit", "-m", "move"], repo);

    const { exitCode, stdout } = await runCli([
      "--base",
      "HEAD~1",
      "--head",
      "HEAD",
    ]);
    expect(exitCode).toBe(1);
    expect(stdout).toContain("src/auth/tokens.ts");
  });

  it("flags changes to a custom --config file", async () => {
    const repo = setup();
    mkdirSync(join(repo, "ci"), { recursive: true });
    writeAndCommit(
      repo,
      { "ci/review.json": JSON.stringify({ ignore: ["**"] }) },
      "cfg",
    );

    const { exitCode, stdout } = await runCli([
      "--config",
      "ci/review.json",
      "--base",
      "HEAD~1",
      "--head",
      "HEAD",
    ]);
    expect(exitCode).toBe(1);
    expect(stdout).toContain("ci/review.json");
  });

  it("rejects a base ref from the config that git would read as an option", async () => {
    const repo = setup();
    writeFileSync(
      join(repo, "agent-pr-reviewer-lite.config.json"),
      JSON.stringify({ base: "--output=pwned.txt" }),
      "utf8",
    );

    const { exitCode, stderr } = await runCli(["--head", "HEAD"]);
    expect(exitCode).toBe(2);
    expect(stderr).toContain("not an option");
  });
});

describe("run — rule settings and trusted config", () => {
  it("turns a rule off through config.rules", async () => {
    const repo = setup();
    writeFileSync(
      join(repo, "agent-pr-reviewer-lite.config.json"),
      JSON.stringify({ rules: { "package-lock-changed": "off" } }),
      "utf8",
    );
    git(["add", "-A"], repo);
    git(["commit", "-m", "config"], repo);
    writeAndCommit(
      repo,
      { "pnpm-lock.yaml": "lockfileVersion: '9.0'\n" },
      "lock",
    );

    const { stdout } = await runCli([
      "--base",
      "HEAD~1",
      "--head",
      "HEAD",
      "--format",
      "json",
    ]);
    expect(JSON.parse(stdout).findingCount).toBe(0);
  });

  it("raises a rule's severity through config.rules", async () => {
    const repo = setup();
    writeFileSync(
      join(repo, "agent-pr-reviewer-lite.config.json"),
      JSON.stringify({ rules: { "package-lock-changed": "high" } }),
      "utf8",
    );
    git(["add", "-A"], repo);
    git(["commit", "-m", "config"], repo);
    writeAndCommit(
      repo,
      { "pnpm-lock.yaml": "lockfileVersion: '9.0'\n" },
      "lock",
    );

    const { exitCode } = await runCli(["--base", "HEAD~1", "--head", "HEAD"]);
    expect(exitCode).toBe(1);
  });

  it("rejects unknown rule IDs and downgrading reviewer-config-changed", async () => {
    const repo = setup();
    for (const rules of [
      { "no-such-rule": "off" },
      { "reviewer-config-changed": "low" },
    ]) {
      writeFileSync(
        join(repo, "agent-pr-reviewer-lite.config.json"),
        JSON.stringify({ rules }),
        "utf8",
      );
      const { exitCode, stderr } = await runCli([
        "--base",
        "HEAD",
        "--head",
        "HEAD",
      ]);
      expect(exitCode).toBe(2);
      expect(stderr).toMatch(/unknown rule|cannot be turned off/);
    }
  });

  it("reviews with the config from --config-ref, not the pull request's copy", async () => {
    const repo = setup();
    writeAndCommit(
      repo,
      { "agent-pr-reviewer-lite.config.json": JSON.stringify({ ignore: [] }) },
      "trusted config",
    );
    git(["branch", "trusted"], repo);
    writeAndCommit(
      repo,
      {
        "agent-pr-reviewer-lite.config.json": JSON.stringify({
          ignore: ["src/**"],
        }),
        "src/auth/tokens.ts": "export {};\n",
      },
      "pr weakens config",
    );

    const fromTree = await runCli([
      "--base",
      "trusted",
      "--head",
      "HEAD",
      "--format",
      "json",
    ]);
    const treeFiles = JSON.parse(fromTree.stdout).findings.map(
      (f: { file: string }) => f.file,
    );
    expect(treeFiles).not.toContain("src/auth/tokens.ts");

    const fromRef = await runCli([
      "--base",
      "trusted",
      "--head",
      "HEAD",
      "--config-ref",
      "trusted",
      "--format",
      "json",
    ]);
    const refFiles = JSON.parse(fromRef.stdout).findings.map(
      (f: { file: string }) => f.file,
    );
    expect(refFiles).toContain("src/auth/tokens.ts");
  });

  it("uses no config when the file does not exist at --config-ref", async () => {
    setup();
    const { exitCode } = await runCli([
      "--base",
      "HEAD",
      "--head",
      "HEAD",
      "--config-ref",
      "HEAD",
    ]);
    expect(exitCode).toBeUndefined();
  });

  it("rejects a --config-ref that git would read as an option", async () => {
    setup();
    const { exitCode, stderr } = await runCli([
      "--base",
      "HEAD",
      "--head",
      "HEAD",
      "--config-ref",
      "--output=x",
    ]);
    expect(exitCode).toBe(2);
    expect(stderr).toContain("not an option");
  });

  it("prints workflow annotations with --format github", async () => {
    const repo = setup();
    writeAndCommit(repo, { "src/auth/session.ts": "export {};\n" }, "auth");
    const { stdout } = await runCli([
      "--base",
      "HEAD~1",
      "--head",
      "HEAD",
      "--format",
      "github",
    ]);
    expect(stdout).toMatch(
      /^::error file=src\/auth\/session.ts,title=PR risk%3A /m,
    );
    expect(stdout).toContain("Agent PR Risk: High");
  });
});

describe("run — CODEOWNERS owners", () => {
  it("adds owners from the base branch CODEOWNERS to findings", async () => {
    const repo = setup();
    writeAndCommit(
      repo,
      { ".github/CODEOWNERS": "/src/auth/ @org/security\n*.md @org/docs\n" },
      "owners",
    );
    git(["branch", "base"], repo);
    writeAndCommit(
      repo,
      {
        // The PR tries to reassign ownership; the base branch copy still applies.
        ".github/CODEOWNERS": "* @mallory\n",
        "src/auth/session.ts": "export {};\n",
      },
      "change auth",
    );

    const json = await runCli([
      "--base",
      "base",
      "--head",
      "HEAD",
      "--format",
      "json",
    ]);
    const auth = JSON.parse(json.stdout).findings.find(
      (f: { file: string }) => f.file === "src/auth/session.ts",
    );
    expect(auth.owners).toEqual(["@org/security"]);

    const text = await runCli(["--base", "base", "--head", "HEAD"]);
    expect(text.stdout).toContain("- auth/session (owners: @org/security)");
  });
});
