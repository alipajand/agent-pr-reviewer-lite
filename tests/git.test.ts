/**
 * Unit tests for getChangedFiles against a real, isolated git repository.
 *
 * getChangedFiles shells out to the real git binary in the current working
 * directory, so each test creates a temp repo, chdir's into it, runs git to
 * build a known history, then asserts on the parsed ChangedFile[] result.
 *
 * This exercises the full git.ts surface that the unit-level shell-injection
 * and parseNameStatus tests do not: status mapping for added/modified/deleted/
 * renamed files and the package.json content-inspection path (addedLines).
 */

import { describe, it, expect, afterEach } from "vitest";
import { spawnSync } from "node:child_process";
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  gitEnvironment,
  getChangedFiles,
  getChangedFilesFromInput,
  parseAddedLines,
  parseChangedFilesInput,
  parseNameStatusZ,
  unquoteGitPath,
} from "../src/git.js";
import { existsSync } from "node:fs";

// ─── helpers ────────────────────────────────────────────────────────────────

function git(args: string[], cwd: string): void {
  const r = spawnSync("git", args, { cwd, encoding: "utf8" });
  if (r.status !== 0) {
    throw new Error(`git ${args.join(" ")} failed:\n${r.stderr}`);
  }
}

function makeRepo(): string {
  const dir = mkdtempSync(join(tmpdir(), "apr-git-unit-"));
  git(["init"], dir);
  git(["config", "user.email", "ci@example.com"], dir);
  git(["config", "user.name", "CI Test"], dir);
  // Isolated repos must never inherit the host's commit-signing config.
  git(["config", "commit.gpgsign", "false"], dir);
  // Stable default branch name regardless of the host git config.
  git(["checkout", "-b", "main"], dir);
  return dir;
}

function writeFiles(dir: string, files: Record<string, string>): void {
  for (const [rel, content] of Object.entries(files)) {
    const full = join(dir, rel);
    mkdirSync(join(full, ".."), { recursive: true });
    writeFileSync(full, content, "utf8");
  }
}

function commit(dir: string, message: string): void {
  git(["add", "-A"], dir);
  git(["commit", "-m", message], dir);
}

function writeAndCommit(
  dir: string,
  files: Record<string, string>,
  message: string,
): void {
  writeFiles(dir, files);
  commit(dir, message);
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

/** Create a repo with a baseline commit and chdir into it. */
function setup(): string {
  const dir = makeRepo();
  cleanups.push(dir);
  writeAndCommit(dir, { "README.md": "# baseline\n" }, "baseline");
  originalCwd = process.cwd();
  process.chdir(dir);
  return dir;
}

// ─── status mapping ──────────────────────────────────────────────────────────

describe("getChangedFiles — status mapping", () => {
  it("returns an empty array when nothing changed between identical refs", () => {
    setup();
    expect(getChangedFiles("HEAD", "HEAD")).toEqual([]);
  });

  it("detects an added file", () => {
    const repo = setup();
    writeAndCommit(repo, { "src/new.ts": "export const a = 1;\n" }, "add file");

    const files = getChangedFiles("HEAD~1", "HEAD");
    const added = files.find((f) => f.path === "src/new.ts");
    expect(added).toBeDefined();
    expect(added?.status).toBe("added");
    expect(added?.previousPath).toBeUndefined();
  });

  it("detects a modified file", () => {
    const repo = setup();
    writeAndCommit(
      repo,
      { "src/file.ts": "export const a = 1;\n" },
      "add file",
    );
    writeAndCommit(
      repo,
      { "src/file.ts": "export const a = 2;\n" },
      "modify file",
    );

    const files = getChangedFiles("HEAD~1", "HEAD");
    const modified = files.find((f) => f.path === "src/file.ts");
    expect(modified?.status).toBe("modified");
  });

  it("detects a deleted file", () => {
    const repo = setup();
    writeAndCommit(
      repo,
      { "src/gone.ts": "export const a = 1;\n" },
      "add file",
    );
    rmSync(join(repo, "src/gone.ts"));
    commit(repo, "delete file");

    const files = getChangedFiles("HEAD~1", "HEAD");
    const deleted = files.find((f) => f.path === "src/gone.ts");
    expect(deleted?.status).toBe("deleted");
  });

  it("detects a renamed file and reports the new path", () => {
    const repo = setup();
    // A reasonably large file so git records a pure rename (R100).
    const body =
      Array.from({ length: 20 }, (_, i) => `export const v${i} = ${i};`).join(
        "\n",
      ) + "\n";
    writeAndCommit(repo, { "src/old-name.ts": body }, "add file");
    git(["mv", "src/old-name.ts", "src/new-name.ts"], repo);
    commit(repo, "rename file");

    const files = getChangedFiles("HEAD~1", "HEAD");
    const renamed = files.find((f) => f.status === "renamed");
    expect(renamed).toBeDefined();
    expect(renamed?.path).toBe("src/new-name.ts");
    expect(renamed?.previousPath).toBe("src/old-name.ts");
  });

  it("returns multiple changed files in a single diff", () => {
    const repo = setup();
    writeAndCommit(
      repo,
      {
        "src/auth/session.ts": "export const s = 1;\n",
        "migrations/001.sql": "CREATE TABLE t;\n",
        "pnpm-lock.yaml": "lockfileVersion: '6.0'\n",
      },
      "multi-file change",
    );

    const files = getChangedFiles("HEAD~1", "HEAD");
    const paths = files.map((f) => f.path).sort();
    expect(paths).toEqual(
      ["migrations/001.sql", "pnpm-lock.yaml", "src/auth/session.ts"].sort(),
    );
  });
});

// ─── content inspection (package.json → addedLines) ──────────────────────────

describe("getChangedFiles — package.json content inspection", () => {
  it("populates addedLines for a modified package.json", () => {
    const repo = setup();
    writeAndCommit(
      repo,
      {
        "package.json":
          JSON.stringify(
            { name: "x", version: "1.0.0", dependencies: {} },
            null,
            2,
          ) + "\n",
      },
      "add package.json",
    );
    writeAndCommit(
      repo,
      {
        "package.json":
          JSON.stringify(
            {
              name: "x",
              version: "1.0.0",
              dependencies: { lodash: "^4.17.21" },
            },
            null,
            2,
          ) + "\n",
      },
      "add lodash",
    );

    const files = getChangedFiles("HEAD~1", "HEAD");
    const pkg = files.find((f) => f.path === "package.json");
    expect(pkg).toBeDefined();
    expect(pkg?.status).toBe("modified");
    expect(pkg?.addedLines).toBeDefined();
    expect(pkg?.addedLines?.some((l) => l.includes("lodash"))).toBe(true);
  });

  it("does NOT populate addedLines for a deleted package.json", () => {
    const repo = setup();
    writeAndCommit(
      repo,
      { "package.json": '{"name":"x"}\n' },
      "add package.json",
    );
    rmSync(join(repo, "package.json"));
    commit(repo, "delete package.json");

    const files = getChangedFiles("HEAD~1", "HEAD");
    const pkg = files.find((f) => f.path === "package.json");
    expect(pkg?.status).toBe("deleted");
    expect(pkg?.addedLines).toBeUndefined();
  });

  it("populates addedLines for every changed text file", () => {
    const repo = setup();
    writeAndCommit(
      repo,
      { "src/config.ts": "export const a = 1;\n" },
      "add config",
    );

    const files = getChangedFiles("HEAD~1", "HEAD");
    const cfg = files.find((f) => f.path === "src/config.ts");
    expect(cfg?.addedLines).toEqual(["export const a = 1;"]);
  });
});

// ─── error handling ──────────────────────────────────────────────────────────

describe("getChangedFiles — error handling", () => {
  it("throws a wrapped error for an invalid base ref", () => {
    setup();
    expect(() => getChangedFiles("nonexistent-ref-xyz", "HEAD")).toThrow(
      /Failed to run git diff/,
    );
  });

  it("rejects a base ref containing a null byte before invoking git", () => {
    setup();
    expect(() => getChangedFiles("main\x00", "HEAD")).toThrow(
      /--base contains a null byte/,
    );
  });

  it("rejects a head ref containing a null byte before invoking git", () => {
    setup();
    expect(() => getChangedFiles("main", "HEAD\x00")).toThrow(
      /--head contains a null byte/,
    );
  });
});

describe("changed-files input parsing", () => {
  it("parses newline-delimited plain paths as modified files", () => {
    expect(
      parseChangedFilesInput("src/auth/session.ts\npnpm-lock.yaml\n"),
    ).toEqual([
      { path: "src/auth/session.ts", status: "modified" },
      { path: "pnpm-lock.yaml", status: "modified" },
    ]);
  });

  it("parses git --name-status lines including rename semantics", () => {
    expect(
      parseChangedFilesInput(
        "A\tsrc/auth/session.ts\nD\ttests/auth.test.ts\nR100\told.ts\tnew.ts\n",
      ),
    ).toEqual([
      { path: "src/auth/session.ts", status: "added" },
      { path: "tests/auth.test.ts", status: "deleted" },
      { path: "new.ts", previousPath: "old.ts", status: "renamed" },
    ]);
  });

  it("reads changed files from an input file", () => {
    const repo = setup();
    const inputPath = join(repo, "changed-files.txt");
    writeFileSync(inputPath, "A\tsupabase/functions/send.ts\n", "utf8");

    expect(getChangedFilesFromInput(inputPath)).toEqual([
      { path: "supabase/functions/send.ts", status: "added" },
    ]);
  });
});

// ─── security: refs and path handling ───────────────────────────────────────

describe("getChangedFiles — option injection", () => {
  it("rejects a --base that git would read as an option", () => {
    const repo = setup();
    const target = join(repo, "written-by-git.txt");
    expect(() => getChangedFiles(`--output=${target}`, "HEAD")).toThrow(
      /must be a git ref, not an option/,
    );
    expect(existsSync(target)).toBe(false);
  });

  it("rejects a --head that starts with a dash", () => {
    setup();
    expect(() => getChangedFiles("HEAD", "-p")).toThrow(/not an option/);
  });

  it("rejects refs with control characters or empty refs", () => {
    setup();
    expect(() => getChangedFiles("main\r", "HEAD")).toThrow(
      /control character/,
    );
    expect(() => getChangedFiles(" ", "HEAD")).toThrow(/is empty/);
  });
});

describe("getChangedFiles — unusual paths", () => {
  it("returns non-ASCII paths unquoted so anchored rules still match", () => {
    const repo = setup();
    writeAndCommit(
      repo,
      { "supabase/migrations/2026_drop_\u00fc.sql": "drop table users;\n" },
      "add migration",
    );
    const files = getChangedFiles("HEAD~1", "HEAD");
    expect(files.map((f) => f.path)).toEqual([
      "supabase/migrations/2026_drop_\u00fc.sql",
    ]);
  });

  it("returns paths containing spaces and quotes verbatim", () => {
    const repo = setup();
    writeAndCommit(repo, { 'src/auth/we "ird" name.ts': "x\n" }, "add");
    const files = getChangedFiles("HEAD~1", "HEAD");
    expect(files[0]?.path).toBe('src/auth/we "ird" name.ts');
  });
});

describe("parseNameStatusZ", () => {
  it("parses added, modified, deleted, and renamed entries", () => {
    const out = [
      "A",
      "a.ts",
      "M",
      "b.ts",
      "D",
      "c.ts",
      "R087",
      "old/x.ts",
      "new/x.ts",
      "",
    ].join("\0");
    expect(parseNameStatusZ(out)).toEqual([
      { path: "a.ts", status: "added" },
      { path: "b.ts", status: "modified" },
      { path: "c.ts", status: "deleted" },
      { path: "new/x.ts", previousPath: "old/x.ts", status: "renamed" },
    ]);
  });

  it("treats copies as additions and other codes as modifications", () => {
    const out = ["C100", "src/a.ts", "src/b.ts", "T", "link", ""].join("\0");
    expect(parseNameStatusZ(out)).toEqual([
      { path: "src/b.ts", status: "added" },
      { path: "link", status: "modified" },
    ]);
  });

  it("keeps newlines inside file names", () => {
    expect(parseNameStatusZ("A\0a\nb.ts\0")).toEqual([
      { path: "a\nb.ts", status: "added" },
    ]);
  });

  it("returns an empty list for empty output", () => {
    expect(parseNameStatusZ("")).toEqual([]);
  });
});

describe("unquoteGitPath", () => {
  it("returns unquoted paths unchanged", () => {
    expect(unquoteGitPath("b/src/a.ts")).toBe("b/src/a.ts");
  });

  it("decodes octal UTF-8 escapes and C escapes", () => {
    expect(unquoteGitPath('"b/sup\\303\\274.sql"')).toBe("b/sup\u00fc.sql");
    expect(unquoteGitPath('"b/a\\tb\\"c\\\\d"')).toBe('b/a\tb"c\\d');
  });

  it("keeps raw non-ASCII characters inside quotes", () => {
    const emoji = String.fromCodePoint(0x1f680);
    expect(unquoteGitPath(`"b/a ${emoji}\\".md"`)).toBe(`b/a ${emoji}".md`);
  });
});

describe("parseAddedLines", () => {
  it("maps added lines to files and skips deletions", () => {
    const diff = [
      "diff --git a/src/a.ts b/src/a.ts",
      "--- a/src/a.ts",
      "+++ b/src/a.ts",
      "@@ -1,0 +2,2 @@",
      "+const x = 1;",
      "+++counter;",
      "diff --git a/old.ts b/old.ts",
      "--- a/old.ts",
      "+++ /dev/null",
      "@@ -1 +0,0 @@",
      "-gone",
    ].join("\n");
    const map = parseAddedLines(diff);
    expect(map.get("src/a.ts")).toEqual(["const x = 1;", "++counter;"]);
    expect(map.has("old.ts")).toBe(false);
  });

  it("reads quoted header paths", () => {
    const diff = [
      'diff --git "a/sup\\303\\274.sql" "b/sup\\303\\274.sql"',
      '+++ "b/sup\\303\\274.sql"',
      "@@ -0,0 +1 @@",
      "+drop table x;",
    ].join("\n");
    expect(parseAddedLines(diff).get("sup\u00fc.sql")).toEqual([
      "drop table x;",
    ]);
  });
});

describe("getChangedFiles — content for rules", () => {
  it("captures added lines for a test file with a skipped test", () => {
    const repo = setup();
    writeAndCommit(
      repo,
      { "tests/a.test.ts": "it('works', () => {});\n" },
      "add test",
    );
    writeAndCommit(
      repo,
      { "tests/a.test.ts": "it.skip('works', () => {});\n" },
      "skip test",
    );
    const files = getChangedFiles("HEAD~1", "HEAD");
    expect(files[0]?.addedLines).toEqual(["it.skip('works', () => {});"]);
  });

  it("ignores diff.noprefix in the repository config", () => {
    const repo = setup();
    git(["config", "diff.noprefix", "true"], repo);
    writeAndCommit(repo, { "src/x.ts": "export const x = 1;\n" }, "add");
    expect(getChangedFiles("HEAD~1", "HEAD")[0]?.addedLines).toEqual([
      "export const x = 1;",
    ]);
  });
});

describe("gitEnvironment", () => {
  it("appends safe.bareRepository after existing GIT_CONFIG_COUNT entries", () => {
    const env = gitEnvironment(undefined, {
      GIT_CONFIG_COUNT: "1",
      GIT_CONFIG_KEY_0: "user.name",
      GIT_CONFIG_VALUE_0: "x",
      GIT_DIR: "/elsewhere/.git",
    });
    expect(env).toMatchObject({
      GIT_CONFIG_COUNT: "2",
      GIT_CONFIG_KEY_0: "user.name",
      GIT_CONFIG_KEY_1: "safe.bareRepository",
      GIT_CONFIG_VALUE_1: "explicit",
      GIT_DIR: "/elsewhere/.git",
    });
  });

  it("drops repository-location variables only when cwd is given", () => {
    const env = gitEnvironment("/repo", {
      GIT_CONFIG_COUNT: "nope",
      GIT_DIR: "/elsewhere/.git",
      GIT_WORK_TREE: "/elsewhere",
      PATH: "/bin",
    });
    expect(env.GIT_DIR).toBeUndefined();
    expect(env.GIT_WORK_TREE).toBeUndefined();
    expect(env.PATH).toBe("/bin");
    expect(env.GIT_CONFIG_KEY_0).toBe("safe.bareRepository");
  });
});
