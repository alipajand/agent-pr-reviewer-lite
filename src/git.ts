import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { dependencyNames } from "./dependencies.js";
import type { ChangedFile, ChangeStatus } from "./types.js";

/** Large monorepo diffs exceed Node's 1 MiB default; beyond this, fail loudly. */
const MAX_GIT_OUTPUT_BYTES = 64 * 1024 * 1024;

/**
 * Variables that point git at a repository other than the one `cwd` is in.
 * An explicit `cwd` names the repository to review, so they are dropped.
 */
const REPOSITORY_LOCATION_VARIABLES = [
  "GIT_DIR",
  "GIT_WORK_TREE",
  "GIT_INDEX_FILE",
  "GIT_COMMON_DIR",
  "GIT_OBJECT_DIRECTORY",
  "GIT_ALTERNATE_OBJECT_DIRECTORIES",
  "GIT_NAMESPACE",
];

/**
 * Environment for every git call. The directory under review can contain
 * files a pull request committed, including the layout of a bare repository
 * (`HEAD`, `objects/`, `refs/`, `config`). With `safe.bareRepository=explicit`
 * git's discovery never uses such a directory, so its config, which can run
 * commands, is never read. Appended after any `GIT_CONFIG_COUNT` entries.
 */
export function gitEnvironment(
  cwd?: string,
  env: NodeJS.ProcessEnv = process.env,
): NodeJS.ProcessEnv {
  const result: NodeJS.ProcessEnv = { ...env };
  if (cwd !== undefined) {
    for (const name of REPOSITORY_LOCATION_VARIABLES) delete result[name];
  }
  const existing = Number(result.GIT_CONFIG_COUNT ?? "0");
  const index = Number.isInteger(existing) && existing > 0 ? existing : 0;
  result[`GIT_CONFIG_KEY_${index}`] = "safe.bareRepository";
  result[`GIT_CONFIG_VALUE_${index}`] = "explicit";
  result.GIT_CONFIG_COUNT = String(index + 1);
  return result;
}

/**
 * Reject refs containing null bytes before they reach execFileSync, which
 * would throw its own lower-level error. Keeps the error message consistent.
 */
function assertNoNullBytes(value: string, name: string): void {
  if (value.includes("\x00")) {
    throw new Error(`Failed to run git diff: ${name} contains a null byte`);
  }
}

/**
 * Refs can come from the config file of the repository under review, so a
 * value such as `--output=/some/file` must never reach git as an option.
 * `--end-of-options` is passed as well; this check gives a clear error first.
 */
function assertSafeRef(value: string, name: string): void {
  assertNoNullBytes(value, name);
  if (value.trim() === "") {
    throw new Error(`Failed to run git diff: ${name} is empty`);
  }
  if (value.startsWith("-")) {
    throw new Error(
      `Failed to run git diff: ${name} must be a git ref, not an option ("${value}")`,
    );
  }
  if (/[\x00-\x1f\x7f]/.test(value)) {
    throw new Error(
      `Failed to run git diff: ${name} contains a control character`,
    );
  }
}

export function parseNameStatus(line: string): ChangedFile | null {
  const parts = line.split("\t");
  if (parts.length < 2) return null;

  const statusCode = parts[0].trim();

  if (statusCode.startsWith("R")) {
    const previousPath = parts[1];
    const path = parts[2];
    if (!previousPath || !path) return null;
    return { path, previousPath, status: "renamed" };
  }

  const path = parts[1];
  if (!path) return null;

  let status: ChangeStatus;
  switch (statusCode) {
    case "A":
      status = "added";
      break;
    case "M":
      status = "modified";
      break;
    case "D":
      status = "deleted";
      break;
    default:
      status = "modified";
  }

  return { path, status };
}

function toChangeStatus(statusCode: string): ChangeStatus {
  switch (statusCode.charAt(0)) {
    case "A":
    case "C":
      return "added";
    case "D":
      return "deleted";
    case "R":
      return "renamed";
    default:
      return "modified";
  }
}

/**
 * Parse `git diff --name-status -z` output. NUL-separated output is used
 * because git otherwise quotes and octal-escapes unusual paths
 * (`"supabase/migrations/\303\274.sql"`), which would slip past anchored
 * rule patterns such as `^supabase/migrations/`.
 */
export function parseNameStatusZ(output: string): ChangedFile[] {
  const tokens = output.split("\0");
  const files: ChangedFile[] = [];

  let i = 0;
  while (i < tokens.length) {
    const statusCode = tokens[i++]?.trim();
    if (!statusCode) continue;

    const status = toChangeStatus(statusCode);
    if (statusCode.startsWith("R") || statusCode.startsWith("C")) {
      const previousPath = tokens[i++];
      const path = tokens[i++];
      if (!previousPath || !path) break;
      files.push(
        status === "renamed"
          ? { path, previousPath, status }
          : { path, status },
      );
      continue;
    }

    const path = tokens[i++];
    if (!path) break;
    files.push({ path, status });
  }

  return files;
}

export function parseChangedFilesInput(input: string): ChangedFile[] {
  return input
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean)
    .map((line) => {
      const parsed = parseNameStatus(line);
      if (parsed) return parsed;
      return { path: line, status: "modified" as const };
    });
}

export function getChangedFilesFromInput(source: string): ChangedFile[] {
  const content =
    source === "-" ? readFileSync(0, "utf8") : readFileSync(source, "utf8");
  return parseChangedFilesInput(content);
}

const C_ESCAPES: Record<string, number> = {
  a: 7,
  b: 8,
  t: 9,
  n: 10,
  v: 11,
  f: 12,
  r: 13,
  '"': 34,
  "\\": 92,
};

/**
 * Undo git's C-style path quoting (`"sup\303\274.sql"`), used in diff headers
 * for paths with non-ASCII or special characters.
 */
export function unquoteGitPath(value: string): string {
  if (!value.startsWith('"') || !value.endsWith('"')) return value;
  // Code points, not UTF-16 units: with core.quotePath=false, raw
  // non-ASCII characters (including emoji) can appear inside the quotes.
  const chars = Array.from(value.slice(1, -1));
  const bytes: number[] = [];
  for (let i = 0; i < chars.length; i++) {
    const char = chars[i];
    if (char !== "\\") {
      bytes.push(...Buffer.from(char, "utf8"));
      continue;
    }
    const next = chars[i + 1] ?? "";
    if (/[0-7]/.test(next)) {
      bytes.push(parseInt(chars.slice(i + 1, i + 4).join(""), 8));
      i += 3;
    } else {
      bytes.push(C_ESCAPES[next] ?? next.charCodeAt(0));
      i += 1;
    }
  }
  return Buffer.from(bytes).toString("utf8");
}

/**
 * Map each file in a unified diff to its added lines (without the leading
 * `+`). Paths come from the `+++ b/<path>` header, unquoted; deleted files
 * (`+++ /dev/null`) have no entry.
 *
 * A `+++` line is a header only between `diff --git` and the file's first
 * hunk: inside a hunk it is an added line that starts with `++`, so content
 * such as `++ b/other.txt` cannot redirect the lines after it to another file.
 */
export function parseAddedLines(diff: string): Map<string, string[]> {
  const byFile = new Map<string, string[]>();
  let current: string[] | null = null;
  let inHeader = false;

  for (const line of diff.split("\n")) {
    if (line.startsWith("diff --git ")) {
      current = null;
      inHeader = true;
    } else if (inHeader && line.startsWith("+++ ")) {
      let target = line.slice(4);
      // Git ends an unquoted header path that contains a space with a tab.
      if (!target.startsWith('"') && target.endsWith("\t")) {
        target = target.slice(0, -1);
      }
      target = unquoteGitPath(target);
      if (target === "/dev/null" || !target.startsWith("b/")) {
        current = null;
      } else {
        current = [];
        byFile.set(target.slice(2), current);
      }
    } else if (line.startsWith("@@")) {
      inHeader = false;
    } else if (!inHeader && current && line.startsWith("+")) {
      current.push(line.slice(1));
    }
  }
  return byFile;
}

/**
 * Added lines for every changed file, from one `git diff` call. Returns null
 * when the diff cannot be produced (for example when it exceeds the buffer).
 *
 * The diff is forced to a plain, predictable form regardless of user or repo
 * config: no colour, external diff drivers, textconv filters, or custom
 * prefixes that could hide added lines or change header paths.
 */
export function getAddedLinesByFile(
  base: string,
  head: string,
  cwd?: string,
): Map<string, string[]> | null {
  try {
    const output = execFileSync(
      "git",
      [
        "diff",
        "--no-color",
        "--no-ext-diff",
        "--no-textconv",
        // `* -diff` in .gitattributes would otherwise print "Binary files
        // differ" and hide every added line from the content rules.
        "--text",
        "--src-prefix=a/",
        "--dst-prefix=b/",
        "-U0",
        "--end-of-options",
        `${base}...${head}`,
      ],
      {
        encoding: "utf8",
        maxBuffer: MAX_GIT_OUTPUT_BYTES,
        cwd,
        env: gitEnvironment(cwd),
      },
    );
    return parseAddedLines(output);
  } catch {
    return null;
  }
}

/**
 * Return all files changed between base and head.
 *
 * execFileSync("git", args) executes git directly without a shell, so
 * shell metacharacters in base or head are inert — git receives them as
 * literal string arguments and rejects unknown refs normally.
 */
export function getChangedFiles(
  base: string,
  head: string,
  cwd?: string,
): ChangedFile[] {
  assertSafeRef(base, "--base");
  assertSafeRef(head, "--head");

  let output: string;
  try {
    output = execFileSync(
      "git",
      [
        "diff",
        "--name-status",
        "-z",
        "--no-color",
        "--end-of-options",
        `${base}...${head}`,
      ],
      {
        encoding: "utf8",
        maxBuffer: MAX_GIT_OUTPUT_BYTES,
        cwd,
        env: gitEnvironment(cwd),
      },
    );
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    throw new Error(`Failed to run git diff: ${message}`);
  }

  const files = parseNameStatusZ(output);

  if (files.length === 0) return files;

  // Content rules (skipped tests, suppressions, agent commands) read the added
  // lines, so a diff that cannot be read must fail the review, not pass it.
  const addedLines = getAddedLinesByFile(base, head, cwd);
  if (addedLines === null) {
    throw new Error(
      `Failed to read the added lines of ${base}...${head} (the diff may be larger than ${MAX_GIT_OUTPUT_BYTES} bytes)`,
    );
  }
  for (const file of files) {
    if (file.status === "deleted") continue;
    const lines = addedLines.get(file.path);
    if (lines) file.addedLines = lines;
  }

  setAddedDependencies(files, base, head, cwd);
  return files;
}

/** package.json files larger than this are not parsed for dependencies. */
const MAX_PACKAGE_JSON_BYTES = 1024 * 1024;

/**
 * Contents of the repository-root-relative `path` at `ref`, or null when it
 * does not exist there or cannot be read within `maxBytes`.
 */
function readBlob(
  ref: string,
  path: string,
  maxBytes: number,
  cwd?: string,
): string | null {
  try {
    return execFileSync(
      "git",
      ["show", "--no-textconv", "--end-of-options", `${ref}:${path}`],
      {
        encoding: "utf8",
        maxBuffer: maxBytes,
        stdio: ["ignore", "pipe", "ignore"],
        cwd,
        env: gitEnvironment(cwd),
      },
    );
  } catch {
    return null;
  }
}

/**
 * Set `addedDependencies` on each changed package.json from the dependency
 * names at the merge base and at head. Reading the added lines alone misses
 * the usual change, a new entry in an existing `dependencies` block, because
 * the diff has no context lines. Files that cannot be read or parsed keep the
 * added-line fallback.
 */
function setAddedDependencies(
  files: ChangedFile[],
  base: string,
  head: string,
  cwd?: string,
): void {
  const manifests = files.filter(
    (f) =>
      f.status !== "deleted" &&
      (f.path === "package.json" || f.path.endsWith("/package.json")),
  );
  if (manifests.length === 0) return;

  let mergeBase: string;
  try {
    mergeBase = execFileSync(
      "git",
      ["merge-base", "--end-of-options", base, head],
      {
        encoding: "utf8",
        stdio: ["ignore", "pipe", "ignore"],
        cwd,
        env: gitEnvironment(cwd),
      },
    ).trim();
  } catch {
    return;
  }

  for (const file of manifests) {
    const headText = readBlob(head, file.path, MAX_PACKAGE_JSON_BYTES, cwd);
    const headDeps = headText === null ? null : dependencyNames(headText);
    if (headDeps === null) continue;

    let baseDeps: Set<string> | null = new Set<string>();
    if (file.status !== "added") {
      // A base manifest that cannot be read (too large, or no previous path)
      // must not make every head dependency look new: leave the file to the
      // added-lines check instead.
      const basePath = file.previousPath ?? file.path;
      const baseText = readBlob(
        mergeBase,
        basePath,
        MAX_PACKAGE_JSON_BYTES,
        cwd,
      );
      baseDeps = baseText === null ? null : dependencyNames(baseText);
    }
    if (baseDeps === null) continue;

    file.addedDependencies = [...headDeps].filter(
      (name) => !baseDeps.has(name),
    );
  }
}

/**
 * Contents of `filePath` (relative to the working directory) at git `ref`, or
 * null when the file does not exist there. Used to read review config from a
 * trusted ref such as origin/main instead of the pull request's checkout.
 */
export function readFileAtRef(
  ref: string,
  filePath: string,
  maxBytes: number,
  cwd?: string,
): string | null {
  assertSafeRef(ref, "--config-ref");
  const rel = filePath.replace(/\\/g, "/").replace(/^\.\//, "");
  try {
    return execFileSync(
      "git",
      ["show", "--no-textconv", "--end-of-options", `${ref}:./${rel}`],
      {
        encoding: "utf8",
        maxBuffer: maxBytes,
        stdio: ["ignore", "pipe", "pipe"],
        cwd,
        env: gitEnvironment(cwd),
      },
    );
  } catch (err) {
    const stderr = String((err as { stderr?: unknown }).stderr ?? "");
    if (
      /does not exist in|exists on disk, but not in|path '.*' does not exist/i.test(
        stderr,
      )
    ) {
      return null;
    }
    const message =
      stderr.trim() || (err instanceof Error ? err.message : String(err));
    throw new Error(`Failed to read ${rel} at ${ref}: ${message}`);
  }
}
