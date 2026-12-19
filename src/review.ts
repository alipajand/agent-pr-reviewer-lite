import { isAbsolute, relative, resolve, sep } from "node:path";
import { isIgnored, loadConfig, loadConfigFromRef } from "./config.js";
import { getChangedFiles } from "./git.js";
import { buildReport, shouldFail } from "./risk.js";
import {
  BUILTIN_PRESET_NAMES,
  DEFAULT_RULES,
  REVIEWER_CONFIG_PATH,
  applyRuleSettings,
  buildExtraRules,
  buildPresetRules,
  type Rule,
} from "./rules.js";
import { loadCodeowners, ownersFor } from "./codeowners.js";
import type {
  ChangedFile,
  Config,
  PresetName,
  ReviewReport,
  RiskLevel,
} from "./types.js";

export type ReviewOptions = {
  /** Base ref. Defaults to the config's `base`, then `main`. */
  base?: string;
  /** Head ref. Defaults to `HEAD`. */
  head?: string;
  /**
   * Read the config from this git ref (for example the pull request base)
   * instead of the working tree, so a pull request cannot change the
   * settings that review it.
   */
  configRef?: string;
  /** Config file path, relative to `cwd`. Defaults to auto-discovery. */
  configPath?: string;
  /** Threshold for `failed`. Defaults to the config's `failOn`, then `high`. */
  failOn?: RiskLevel;
  /** Presets added to the config's presets. */
  presets?: PresetName[];
  /**
   * Review these files instead of running `git diff`. CODEOWNERS is then read
   * from the working tree.
   */
  changedFiles?: ChangedFile[];
  /** Directory git runs in and paths are resolved from. Defaults to `process.cwd()`. */
  cwd?: string;
};

export type ReviewResult = {
  report: ReviewReport;
  /** Base and head that were compared, after defaults. */
  base: string;
  head: string;
  failOn: RiskLevel;
  /** True when the overall risk is at or above `failOn`. */
  failed: boolean;
  /** The config that was applied, or null when there is none. */
  config: Config | null;
};

export type ReviewErrorStage = "config" | "options" | "rules" | "changes";

/** A review that could not run. `stage` says which input was at fault. */
export class ReviewError extends Error {
  readonly stage: ReviewErrorStage;
  readonly base: string | undefined;
  readonly head: string | undefined;

  constructor(
    stage: ReviewErrorStage,
    message: string,
    refs: { base?: string; head?: string } = {},
  ) {
    super(message);
    this.name = "ReviewError";
    this.stage = stage;
    this.base = refs.base;
    this.head = refs.head;
  }
}

const RISK_LEVELS: readonly RiskLevel[] = ["low", "medium", "high"];

function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

/**
 * Repo-relative, forward-slash form of a custom config path, or null when it
 * lives outside `cwd` and so cannot appear in the diff.
 */
function customConfigDiffPath(
  configPath: string | undefined,
  cwd: string,
): string | null {
  if (!configPath) return null;
  const rel = relative(cwd, resolve(cwd, configPath));
  if (
    rel === "" ||
    rel.startsWith(`..${sep}`) ||
    rel === ".." ||
    isAbsolute(rel)
  ) {
    return null;
  }
  return rel.split(sep).join("/");
}

/**
 * Flags a change to the custom config file. The path is compared as a literal
 * and without case: on a case-insensitive file system `review.json` loads a
 * tracked `REVIEW.JSON`, and a glob would treat `[` or `*` in the name as
 * patterns.
 */
function customConfigRule(configDiffPath: string): Rule {
  const target = configDiffPath.toLowerCase();
  return {
    id: "reviewer-config-changed",
    label: "PR risk reviewer config changed",
    severity: "high",
    requiredReview: "risk review policy",
    match(file) {
      const matchedPath = [file.path, file.previousPath].find(
        (path) => path?.toLowerCase() === target,
      );
      if (!matchedPath) return null;
      return {
        reason: `Reviewer config '${matchedPath}' was ${file.status} — a pull request can use it to weaken its own review`,
        explain: `Matched the configured config path "${configDiffPath}"`,
      };
    },
  };
}

/**
 * Ignore patterns come from the repository under review, so they must not be
 * able to hide a change to the reviewer's own config, and a rename is hidden
 * only when both its old and new paths are ignored.
 */
function filterIgnored(
  files: ChangedFile[],
  patterns: string[],
  protectedPaths: string[],
): ChangedFile[] {
  if (patterns.length === 0) return files;
  const protectedLower = protectedPaths.map((p) => p.toLowerCase());
  const isProtected = (p: string) =>
    REVIEWER_CONFIG_PATH.test(p) || protectedLower.includes(p.toLowerCase());
  return files.filter((f) => {
    const paths = [f.path, f.previousPath].filter(
      (p): p is string => p !== undefined,
    );
    if (paths.some(isProtected)) return true;
    return !paths.every((p) => isIgnored(p, patterns));
  });
}

/**
 * Review a change the way the CLI does: load the config (from `configRef`
 * when given), build the rules, read the changed files and added lines with
 * `git diff base...head`, apply `ignore` without letting it hide the
 * reviewer's own config, and attach CODEOWNERS owners read from the base.
 *
 * Throws `ReviewError` when the config, options, rules, or git diff are
 * invalid. Never writes files or reaches the network.
 */
export function reviewChanges(options: ReviewOptions = {}): ReviewResult {
  const cwd = resolve(options.cwd ?? process.cwd());

  let config: Config | null;
  try {
    config = options.configRef
      ? loadConfigFromRef(options.configRef, options.configPath, cwd)
      : loadConfig(
          options.configPath ? resolve(cwd, options.configPath) : undefined,
          cwd,
        );
  } catch (err) {
    throw new ReviewError("config", errorMessage(err));
  }

  const base = options.base ?? config?.base ?? "main";
  const head = options.head ?? "HEAD";
  const failOn = options.failOn ?? config?.failOn ?? "high";
  if (!RISK_LEVELS.includes(failOn)) {
    throw new ReviewError(
      "options",
      `failOn "${String(failOn)}" is not valid. Allowed values: ${RISK_LEVELS.join(", ")}`,
    );
  }

  const presets = [
    ...new Set([...(config?.presets ?? []), ...(options.presets ?? [])]),
  ];
  const invalidPresets = presets.filter(
    (p) => !BUILTIN_PRESET_NAMES.includes(p),
  );
  if (invalidPresets.length > 0) {
    throw new ReviewError(
      "options",
      `presets contain invalid value(s): ${invalidPresets.join(", ")}. Allowed values: ${BUILTIN_PRESET_NAMES.join(", ")}`,
    );
  }

  const configDiffPath = customConfigDiffPath(options.configPath, cwd);
  const configRules = configDiffPath ? [customConfigRule(configDiffPath)] : [];

  let rules;
  try {
    rules = applyRuleSettings(
      [
        ...DEFAULT_RULES,
        ...configRules,
        ...(presets.length ? buildPresetRules(presets) : []),
        ...(config?.extraRiskPaths
          ? buildExtraRules(config.extraRiskPaths)
          : []),
      ],
      config?.rules,
    );
  } catch (err) {
    throw new ReviewError("rules", errorMessage(err));
  }

  let allFiles: ChangedFile[];
  if (options.changedFiles) {
    allFiles = options.changedFiles;
  } else {
    try {
      allFiles = getChangedFiles(base, head, cwd);
    } catch (err) {
      throw new ReviewError("changes", errorMessage(err), { base, head });
    }
  }

  const files = filterIgnored(
    allFiles,
    config?.ignore ?? [],
    configDiffPath ? [configDiffPath] : [],
  );
  const report = buildReport(base, head, files, rules);

  // GitHub enforces the base branch's CODEOWNERS, so read it from there.
  const codeowners = loadCodeowners(
    options.changedFiles ? undefined : base,
    cwd,
  );
  if (codeowners.length > 0) {
    report.findings = report.findings.map((f) => {
      const owners = ownersFor(codeowners, f.file);
      return owners.length > 0 ? { ...f, owners } : f;
    });
  }

  return {
    report,
    base,
    head,
    failOn,
    failed: shouldFail(report.overallRisk, failOn),
    config,
  };
}
