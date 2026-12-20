#!/usr/bin/env node
import { Command } from "commander";
import { pathToFileURL } from "node:url";
import { realpathSync } from "node:fs";
import { getChangedFilesFromInput, parseChangedFilesInput } from "./git.js";
import { tryPostGitHubComment } from "./github.js";
import { BUILTIN_PRESET_NAMES } from "./rules.js";
import { ReviewError, reviewChanges } from "./review.js";
import type { ReviewResult } from "./review.js";
import { renderText } from "./reporters/text.js";
import { renderJson } from "./reporters/json.js";
import { renderMarkdown } from "./reporters/markdown.js";
import { renderSarif } from "./reporters/sarif.js";
import { renderJunit } from "./reporters/junit.js";
import { renderGithub } from "./reporters/github.js";
import { VERSION } from "./version.js";
import type {
  ChangedFile,
  CliOptions,
  OutputFormat,
  PresetName,
  RenderOptions,
  RiskLevel,
} from "./types.js";

const VALID_FORMATS: OutputFormat[] = [
  "text",
  "json",
  "markdown",
  "sarif",
  "junit",
  "github",
];
const VALID_RISK_LEVELS: RiskLevel[] = ["low", "medium", "high"];

/**
 * Stops the CLI with an exit code. `run` catches it and sets
 * `process.exitCode` instead of calling `process.exit`: writes to a pipe are
 * asynchronous, and `process.exit` ends the process before they drain, which
 * cut piped reports off at 64 KiB (#81). Ending the process naturally lets
 * Node.js flush stdout and stderr first.
 */
class CliExit extends Error {
  constructor(readonly code: number) {
    super(`exit ${code}`);
    this.name = "CliExit";
  }
}

function exitWith(code: number): never {
  throw new CliExit(code);
}

/**
 * Reads all of stdin. A synchronous read of fd 0 fails with EAGAIN when stdin
 * is a pipe whose writer has not sent anything yet (`git diff … | cli
 * --changed-files -`), so the CLI reads it as a stream instead.
 */
async function readStdin(): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const chunk of process.stdin) chunks.push(chunk as Buffer);
  return Buffer.concat(chunks).toString("utf8");
}

function collectPreset(value: string, previous: string[] = []): string[] {
  return [...previous, value];
}

function assertOutputFormat(value: string): OutputFormat {
  if (!VALID_FORMATS.includes(value as OutputFormat)) {
    console.error(
      `Error: --format "${value}" is not valid.\n` +
        `  Allowed values: ${VALID_FORMATS.join(", ")}\n` +
        `  Example: --format markdown`,
    );
    exitWith(2);
  }
  return value as OutputFormat;
}

function assertRiskLevel(value: string): RiskLevel {
  if (!VALID_RISK_LEVELS.includes(value as RiskLevel)) {
    console.error(
      `Error: --fail-on "${value}" is not valid.\n` +
        `  Allowed values: ${VALID_RISK_LEVELS.join(", ")}\n` +
        `  Example: --fail-on high`,
    );
    exitWith(2);
  }
  return value as RiskLevel;
}

function assertPresets(values: string[]): PresetName[] {
  const invalid = values.filter(
    (value) => !BUILTIN_PRESET_NAMES.includes(value as PresetName),
  );
  if (invalid.length > 0) {
    console.error(
      `Error: --preset contains invalid value(s): ${invalid.join(", ")}.\n` +
        `  Allowed values: ${BUILTIN_PRESET_NAMES.join(", ")}\n` +
        `  Example: --preset nextjs-saas --preset stripe`,
    );
    exitWith(2);
  }
  return [...new Set(values)] as PresetName[];
}

/**
 * Runs the CLI. Sets `process.exitCode` (1 when the risk meets `--fail-on`,
 * 2 for a usage or tool error, 0 after `--help` or `--version`) and returns;
 * it never calls `process.exit`, so output to a pipe is written in full.
 */
export async function run(argv: string[] = process.argv): Promise<void> {
  const program = new Command();

  program
    .name("agent-pr-reviewer-lite")
    .description(
      "Deterministic PR risk reviewer for agent-generated code changes.\n\n" +
        "Scans the git diff between two refs and flags files in risk-sensitive areas\n" +
        "(auth, billing, migrations, security, lockfiles, etc.) using built-in rules\n" +
        "and optional config-file rules. No LLM. No external API. Works offline.",
    )
    .version(VERSION)
    // Usage errors (unknown option, missing value) are tool errors: exit 2,
    // never 1, which means the risk threshold was met.
    .exitOverride((err) => {
      exitWith(err.exitCode === 0 ? 0 : 2);
    })
    .option(
      "--config <path>",
      "Path to config JSON file. When omitted, the tool looks for\n" +
        "  agent-pr-reviewer-lite.config.json in the current directory.",
    )
    .option(
      "--base <ref>",
      "Base git ref (branch, tag, or commit SHA) to compare from.\n" +
        "  Overrides the config file value. Default: main",
    )
    .option("--head <ref>", "Head git ref to compare to.", "HEAD")
    .option(
      "--config-ref <ref>",
      "Read the config file from this git ref (for example origin/main)\n" +
        "  instead of the working tree, so a pull request cannot change the\n" +
        "  settings that review it.",
    )
    .option(
      "--format <format>",
      "Output format: text (human-readable), json (machine-readable),\n" +
        "  markdown (GitHub PR comment), sarif, junit, or github (workflow annotations).",
      "text",
    )
    .option(
      "--fail-on <level>",
      "Exit with code 1 when the overall risk is at or above this level.\n" +
        "  Allowed: low | medium | high. Overrides the config file value.\n" +
        "  Default: high",
    )
    .option(
      "--preset <name>",
      "Apply a built-in preset rule pack. Repeatable.\n" +
        `  Allowed: ${BUILTIN_PRESET_NAMES.join(" | ")}`,
      collectPreset,
      [],
    )
    .option(
      "--changed-files <path>",
      "Read changed files from a newline-delimited file instead of git diff.\n" +
        "  Accepts plain paths or git --name-status lines. Use '-' for stdin.",
    )
    .option(
      "--explain",
      "Include deterministic rule-trigger details in human-readable output.",
    )
    .option(
      "--github-comment",
      "Post (or update) a Markdown report as a GitHub PR comment.\n" +
        "  Requires GITHUB_TOKEN, GITHUB_REPOSITORY, and GITHUB_EVENT_PATH\n" +
        "  environment variables and a pull_request event payload.\n" +
        "  Silently skipped when any prerequisite is missing (safe for local use).",
    )
    .option(
      "--github-comment-author <login>",
      "Only update an earlier report comment written by this login.\n" +
        "  Default: any bot account (GITHUB_TOKEN posts as github-actions[bot]).\n" +
        "  Set it when posting with a personal access token.",
    )
    .addHelpText(
      "after",
      `
Exit codes:
  0  Risk is below the --fail-on threshold (or no risky files found)
  1  Risk meets or exceeds the --fail-on threshold
  2  Tool error: git command failed, config file invalid, or unexpected error

Examples:
  # Review current branch against main, fail if high risk
  agent-pr-reviewer-lite --base main --fail-on high

  # JSON output for downstream CI steps
  agent-pr-reviewer-lite --base origin/main --head HEAD --format json

  # SARIF for code-scanning style consumers
  agent-pr-reviewer-lite --base origin/main --format sarif

  # Read changed files from stdin
  git diff --name-status origin/main...HEAD | agent-pr-reviewer-lite --changed-files -

  # Markdown report + PR comment (GitHub Actions)
  agent-pr-reviewer-lite --base origin/\$BASE_REF --format markdown --github-comment

  # Use a custom config file
  agent-pr-reviewer-lite --config path/to/my.config.json --base main`,
    )
    .action(async (opts) => {
      const format = assertOutputFormat(opts.format as string);
      const failOnFlag =
        opts.failOn === undefined
          ? undefined
          : assertRiskLevel(opts.failOn as string);
      const presetFlags = assertPresets((opts.preset as string[]) ?? []);

      let changedFiles: ChangedFile[] | undefined;
      if (opts.changedFiles) {
        try {
          changedFiles =
            opts.changedFiles === "-"
              ? parseChangedFilesInput(await readStdin())
              : getChangedFilesFromInput(opts.changedFiles as string);
        } catch (err) {
          console.error(
            `Error: failed to read changed files input.\n` +
              `  ${err instanceof Error ? err.message : String(err)}\n` +
              `  Make sure "${opts.changedFiles as string}" exists and contains newline-delimited paths or git --name-status lines.`,
          );
          exitWith(2);
        }
      }

      let review: ReviewResult;
      try {
        review = reviewChanges({
          base: opts.base as string | undefined,
          head: opts.head as string,
          configRef: opts.configRef as string | undefined,
          configPath: opts.config as string | undefined,
          failOn: failOnFlag,
          presets: presetFlags,
          changedFiles,
        });
      } catch (err) {
        if (!(err instanceof ReviewError)) throw err;
        if (err.stage === "config") {
          const path = opts.config
            ? `"${opts.config as string}"`
            : "agent-pr-reviewer-lite.config.json";
          console.error(
            `Error: Failed to load config file ${path}.\n` +
              `  ${err.message}\n` +
              `  Make sure the file contains valid JSON.`,
          );
        } else if (err.stage === "changes") {
          console.error(
            `Error: git command failed.\n` +
              `  ${err.message}\n` +
              `  Make sure "${err.base}" and "${err.head}" are valid git refs,\n` +
              `  and that you have fetched the base branch (git fetch origin ${err.base}).`,
          );
        } else {
          console.error(`Error: ${err.message}`);
        }
        exitWith(2);
      }

      const { report, failed } = review;
      const options = { format, failOn: review.failOn };
      const renderOpts: RenderOptions = {
        failOn: review.failOn,
        result: failed ? "failed" : "passed",
        explain: Boolean(opts.explain),
      };

      if (options.format === "json") {
        console.log(renderJson(report, renderOpts));
      } else if (options.format === "markdown") {
        console.log(renderMarkdown(report, renderOpts));
      } else if (options.format === "sarif") {
        console.log(renderSarif(report, renderOpts));
      } else if (options.format === "junit") {
        console.log(renderJunit(report, renderOpts));
      } else if (options.format === "github") {
        console.log(renderGithub(report, renderOpts));
      } else {
        console.log(renderText(report, renderOpts));
      }

      if (opts.githubComment) {
        const md = renderMarkdown(report, renderOpts);
        try {
          await tryPostGitHubComment(
            md,
            undefined,
            opts.githubCommentAuthor as string | undefined,
          );
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err);
          console.error(`Warning: Failed to post GitHub comment: ${msg}`);
        }
      }

      if (failed) {
        exitWith(1);
      }
    });

  try {
    await program.parseAsync(argv);
  } catch (err) {
    if (!(err instanceof CliExit)) throw err;
    process.exitCode = err.code;
  }
}

/**
 * Auto-execute only when this file is invoked directly as the program
 * entrypoint (`node dist/cli.js`, `tsx src/cli.ts`, or the installed
 * `agent-pr-reviewer-lite` bin). When imported as a module (e.g. by tests)
 * `run` is not called, so callers control argv.
 *
 * `process.argv[1]` may be a symlink — npm/pnpm place the bin in
 * `node_modules/.bin/` — so it is resolved with `realpathSync` before being
 * compared to this module's real URL. Without this, the symlinked bin's path
 * never equals `import.meta.url` and the CLI silently does nothing.
 */
function isInvokedDirectly(): boolean {
  const entry = process.argv[1];
  if (!entry) return false;
  try {
    return import.meta.url === pathToFileURL(realpathSync(entry)).href;
  } catch {
    return false;
  }
}

const invokedDirectly = isInvokedDirectly();

if (invokedDirectly) {
  // A reader that stops early (`… | head`) closes the pipe. That is not an
  // error: writing stops and the exit code already set is kept, instead of an
  // unhandled EPIPE stack trace (commander writes --help and --version with
  // process.stdout.write, which does not ignore it the way console.log does).
  for (const stream of [process.stdout, process.stderr]) {
    stream.on("error", (err: NodeJS.ErrnoException) => {
      if (err.code !== "EPIPE") throw err;
    });
  }
  // No process.exit here either: the process ends once stdout and stderr
  // have drained, with the exit code that run() set.
  run().catch((err) => {
    console.error("Unexpected error:", err);
    process.exitCode = 2;
  });
}
