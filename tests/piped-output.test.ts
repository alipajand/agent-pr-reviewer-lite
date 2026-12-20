/**
 * Piped output tests for the built CLI (#81).
 *
 * Writes to a pipe are asynchronous in Node.js. The CLI used to call
 * process.exit right after printing the report, which ended the process
 * before stdout drained, so a report piped to another program was cut off at
 * 64 or 128 KiB. These tests spawn `node dist/cli.js` with stdout as a pipe,
 * produce reports larger than 1 MiB in every output format, and check that the
 * piped bytes equal the output written to a file (always complete, because
 * file writes are synchronous) and that each format parses or ends where it
 * should. One test reads the pipe slowly, and the exit-code tests check that
 * 0, 1, and 2 are unchanged.
 *
 * Pre-condition: `pnpm build` (CI builds before testing). Outside CI the suite
 * is skipped when dist/cli.js is absent, like tests/smoke-dist.test.ts.
 */

import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { spawn, spawnSync } from "node:child_process";
import {
  closeSync,
  existsSync,
  mkdtempSync,
  fstatSync,
  openSync,
  readFileSync,
  readSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = dirname(fileURLToPath(import.meta.url));
const DIST_CLI = resolve(__dirname, "../dist/cli.js");

const MIB = 1024 * 1024;
const FILE_COUNT = 6000;
const LAST_FILE = `/module${FILE_COUNT - 1}/session-handler.ts`;
// A long directory name makes every format's report larger than 1 MiB.
const PAD = "a-deeply-nested-directory-name-to-make-each-report-line-longer";

type Format = "text" | "json" | "markdown" | "sarif" | "junit" | "github";

type PipedResult = { stdout: string; stderr: string; code: number | null };

let workDir: string;
let highList: string;
let mediumList: string;

beforeAll(() => {
  // No git repo and no config file: --changed-files is the only input.
  workDir = mkdtempSync(join(tmpdir(), "apr-piped-"));
  highList = join(workDir, "high.txt");
  mediumList = join(workDir, "medium.txt");
  const high: string[] = [];
  const medium: string[] = [];
  for (let i = 0; i < FILE_COUNT; i++) {
    high.push(`M\tsrc/auth/${PAD}/module${i}/session-handler.ts`);
    medium.push(`M\tinfra/terraform/${PAD}/module${i}/main.tf`);
  }
  writeFileSync(highList, `${high.join("\n")}\n`, "utf8");
  writeFileSync(mediumList, `${medium.join("\n")}\n`, "utf8");
});

afterAll(() => {
  rmSync(workDir, { recursive: true, force: true });
});

/**
 * Runs the CLI with stdout and stderr as pipes. With `slow`, nothing is read
 * for a while, so the pipe fills and the CLI's writes back up, and then each
 * chunk is read only after a pause.
 */
function runPiped(
  args: string[],
  opts: { slow?: boolean } = {},
): Promise<PipedResult> {
  return new Promise((resolvePromise, reject) => {
    const child = spawn(process.execPath, [DIST_CLI, ...args], {
      cwd: workDir,
      env: { ...process.env, NO_COLOR: "1", FORCE_COLOR: "0" },
      stdio: ["ignore", "pipe", "pipe"],
    });
    const out: Buffer[] = [];
    const err: Buffer[] = [];
    child.stderr.on("data", (chunk: Buffer) => err.push(chunk));
    const read = (): void => {
      child.stdout.on("data", (chunk: Buffer) => {
        out.push(chunk);
        if (opts.slow && out.length <= 40) {
          child.stdout.pause();
          setTimeout(() => child.stdout.resume(), 5);
        }
      });
    };
    if (opts.slow) setTimeout(read, 500);
    else read();
    child.on("error", reject);
    child.on("close", (code) => {
      resolvePromise({
        stdout: Buffer.concat(out).toString("utf8"),
        stderr: Buffer.concat(err).toString("utf8"),
        code,
      });
    });
  });
}

/** Runs the CLI with stdout redirected to a file and returns what it wrote. */
function runToFile(args: string[]): { stdout: string; code: number | null } {
  const outPath = join(workDir, `out-${args.join("-").replace(/\W+/g, "_")}`);
  // Read back through the same descriptor, not the path, so the test reads
  // exactly the file the CLI wrote to.
  const fd = openSync(outPath, "w+");
  try {
    const result = spawnSync(process.execPath, [DIST_CLI, ...args], {
      cwd: workDir,
      env: { ...process.env, NO_COLOR: "1", FORCE_COLOR: "0" },
      stdio: ["ignore", fd, "pipe"],
      timeout: 30_000,
    });
    const written = Buffer.alloc(fstatSync(fd).size);
    readSync(fd, written, 0, written.length, 0);
    return { stdout: written.toString("utf8"), code: result.status };
  } finally {
    closeSync(fd);
  }
}

function lastLine(output: string): string {
  const lines = output.trimEnd().split("\n");
  return lines[lines.length - 1] ?? "";
}

function count(haystack: string, needle: string): number {
  return haystack.split(needle).length - 1;
}

/** Format-specific checks that the whole report arrived. */
const COMPLETE: Record<Format, (stdout: string) => void> = {
  text: (stdout) => {
    expect(stdout).toContain(LAST_FILE);
    expect(lastLine(stdout)).toBe("- result: failed");
  },
  json: (stdout) => {
    const parsed = JSON.parse(stdout) as {
      findingCount: number;
      findings: unknown[];
    };
    expect(parsed.findingCount).toBe(FILE_COUNT);
    expect(parsed.findings).toHaveLength(FILE_COUNT);
  },
  markdown: (stdout) => {
    expect(stdout.startsWith("## Agent PR Risk: High")).toBe(true);
    expect(stdout).toContain(LAST_FILE);
    expect(lastLine(stdout)).toBe("- result: failed");
  },
  sarif: (stdout) => {
    const parsed = JSON.parse(stdout) as {
      $schema: string;
      version: string;
      runs: { tool: { driver: { name: string } }; results: unknown[] }[];
    };
    expect(parsed.version).toBe("2.1.0");
    expect(parsed.$schema).toContain("sarif");
    expect(parsed.runs).toHaveLength(1);
    expect(parsed.runs[0]?.tool.driver.name).toBe("agent-pr-reviewer-lite");
    expect(parsed.runs[0]?.results).toHaveLength(FILE_COUNT);
  },
  junit: (stdout) => {
    expect(stdout.startsWith("<?xml")).toBe(true);
    expect(count(stdout, "<testcase ")).toBe(FILE_COUNT);
    expect(count(stdout, "</failure>")).toBe(FILE_COUNT);
    expect(lastLine(stdout)).toBe("</testsuite>");
  },
  github: (stdout) => {
    expect(count(stdout, "\n::error ") + 1).toBe(FILE_COUNT);
    expect(lastLine(stdout)).toBe(
      `Agent PR Risk: High — ${FILE_COUNT} findings, fail-on high, failed`,
    );
  },
};

const FORMATS = Object.keys(COMPLETE) as Format[];

describe.skipIf(!existsSync(DIST_CLI) && !process.env.CI)(
  "piped stdout — node dist/cli.js (#81)",
  () => {
    it.each(FORMATS)(
      "writes a complete %s report larger than 1 MiB to a pipe",
      async (format) => {
        const args = ["--changed-files", highList, "--explain"];
        args.push("--format", format);
        const piped = await runPiped(args);
        const file = runToFile(args);

        expect(file.code).toBe(1);
        expect(Buffer.byteLength(file.stdout)).toBeGreaterThan(MIB);
        expect(piped.code).toBe(1);
        expect(piped.stderr).toBe("");
        expect(Buffer.byteLength(piped.stdout)).toBe(
          Buffer.byteLength(file.stdout),
        );
        expect(piped.stdout === file.stdout).toBe(true);
        COMPLETE[format](piped.stdout);
      },
      30_000,
    );

    it("writes the complete report to a slow reader", async () => {
      const args = ["--changed-files", highList, "--format", "sarif"];
      const piped = await runPiped(args, { slow: true });

      expect(piped.code).toBe(1);
      expect(Buffer.byteLength(piped.stdout)).toBeGreaterThan(MIB);
      COMPLETE.sarif(piped.stdout);
    }, 30_000);

    it("exits 0 with a complete report when the risk is below --fail-on", async () => {
      const piped = await runPiped([
        "--changed-files",
        mediumList,
        "--format",
        "json",
      ]);

      expect(piped.code).toBe(0);
      expect(piped.stderr).toBe("");
      expect(Buffer.byteLength(piped.stdout)).toBeGreaterThan(MIB);
      const parsed = JSON.parse(piped.stdout) as {
        risk: string;
        findingCount: number;
        ci: { failOn: string; result: string };
      };
      expect(parsed.risk).toBe("medium");
      expect(parsed.findingCount).toBe(FILE_COUNT);
      expect(parsed.ci).toEqual({ failOn: "high", result: "passed" });
    }, 30_000);

    it("exits 1 with a complete report when the risk meets --fail-on", async () => {
      const piped = await runPiped([
        "--changed-files",
        mediumList,
        "--format",
        "json",
        "--fail-on",
        "medium",
      ]);

      expect(piped.code).toBe(1);
      expect(piped.stderr).toBe("");
      const parsed = JSON.parse(piped.stdout) as {
        findingCount: number;
        ci: { failOn: string; result: string };
      };
      expect(parsed.findingCount).toBe(FILE_COUNT);
      expect(parsed.ci).toEqual({ failOn: "medium", result: "failed" });
    }, 30_000);

    it.each([
      [["--format", "bogus"], '--format "bogus" is not valid'],
      [["--fail-on", "extreme"], '--fail-on "extreme" is not valid'],
      [["--preset", "nope"], "--preset contains invalid value(s): nope"],
      [["--no-such-flag"], "unknown option '--no-such-flag'"],
      [["--changed-files", "missing.txt"], "failed to read changed files"],
    ])(
      "exits 2 and writes the error to stderr for %j",
      async (args, message) => {
        const piped = await runPiped(args);

        expect(piped.code).toBe(2);
        expect(piped.stdout).toBe("");
        expect(piped.stderr).toContain(message);
      },
      30_000,
    );

    it.each([
      [["--help"], 0],
      [["--version"], 0],
      [["--changed-files", "high.txt", "--format", "json"], 1],
    ])(
      "keeps exit code %j → %i without a stack trace when the reader closes early",
      async (args, code) => {
        const result = await new Promise<PipedResult>(
          (resolvePromise, reject) => {
            const child = spawn(
              process.execPath,
              [DIST_CLI, ...(args as string[])],
              {
                cwd: workDir,
                stdio: ["ignore", "pipe", "pipe"],
              },
            );
            const err: Buffer[] = [];
            child.stdout.destroy();
            child.stderr.on("data", (chunk: Buffer) => err.push(chunk));
            child.on("error", reject);
            child.on("close", (exit) =>
              resolvePromise({
                stdout: "",
                stderr: Buffer.concat(err).toString("utf8"),
                code: exit,
              }),
            );
          },
        );
        expect(result.code).toBe(code);
        expect(result.stderr).toBe("");
      },
      30_000,
    );

    it("reads --changed-files - from a pipe whose writer starts late", async () => {
      const result = await new Promise<PipedResult>(
        (resolvePromise, reject) => {
          const child = spawn(
            process.execPath,
            [DIST_CLI, "--changed-files", "-", "--format", "json"],
            { cwd: workDir, stdio: ["pipe", "pipe", "pipe"] },
          );
          const out: Buffer[] = [];
          const err: Buffer[] = [];
          child.stdout.on("data", (chunk: Buffer) => out.push(chunk));
          child.stderr.on("data", (chunk: Buffer) => err.push(chunk));
          child.on("error", reject);
          child.on("close", (code) =>
            resolvePromise({
              stdout: Buffer.concat(out).toString("utf8"),
              stderr: Buffer.concat(err).toString("utf8"),
              code,
            }),
          );
          setTimeout(() => {
            child.stdin.end(readFileSync(highList, "utf8"));
          }, 300);
        },
      );

      expect(result.stderr).toBe("");
      expect(result.code).toBe(1);
      const parsed = JSON.parse(result.stdout) as { findingCount: number };
      expect(parsed.findingCount).toBe(FILE_COUNT);
    }, 30_000);

    it("exits 0 after --help and --version", async () => {
      const help = await runPiped(["--help"]);
      expect(help.code).toBe(0);
      expect(lastLine(help.stdout)).toContain(
        "--config path/to/my.config.json --base main",
      );

      const version = await runPiped(["--version"]);
      expect(version.code).toBe(0);
      expect(version.stdout.trim()).toMatch(/^\d+\.\d+\.\d+/);
    }, 30_000);
  },
);
