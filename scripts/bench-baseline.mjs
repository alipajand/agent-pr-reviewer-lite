#!/usr/bin/env node
// Writes bench/main-baseline.json: the findings (rule id and severity) that a
// reference build reports for every sensitive-labeled path in
// bench/paths.json and every path in bench/guard-paths.txt.
// tests/bench-paths.test.ts checks that the current rules keep at least
// those findings at the same or a higher severity.
//
// Build the reference first, then pass its dist/rules.js and commit:
//   git worktree add ../reviewer-main origin/main
//   (cd ../reviewer-main && pnpm install --frozen-lockfile && pnpm build)
//   node scripts/bench-baseline.mjs ../reviewer-main/dist/rules.js \
//     "$(git rev-parse origin/main)"
//   pnpm exec prettier --write bench/main-baseline.json
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const [rulesPath, ref] = process.argv.slice(2);
if (!rulesPath || !/^[0-9a-f]{40}$/.test(ref ?? "")) {
  console.error(
    "usage: node scripts/bench-baseline.mjs <reference dist/rules.js> <reference commit sha>",
  );
  process.exit(2);
}

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const { applyRules, DEFAULT_RULES } = await import(
  pathToFileURL(resolve(rulesPath)).href
);

const SENSITIVE = new Set([
  "sensitive-auth",
  "sensitive-billing",
  "sensitive-security",
  "pricing-copy",
]);

const corpus = JSON.parse(
  readFileSync(resolve(root, "bench/paths.json"), "utf8"),
);
const changes = corpus
  .filter((entry) => SENSITIVE.has(entry.label))
  .map((entry) => ({ path: entry.path }));

for (const line of readFileSync(
  resolve(root, "bench/guard-paths.txt"),
  "utf8",
).split("\n")) {
  if (!line.trim() || line.startsWith("#")) continue;
  const [path, previousPath] = line.split(" <- ");
  changes.push(previousPath ? { path, previousPath } : { path });
}

const seen = new Set();
const entries = [];
for (const change of changes) {
  const key = `${change.path} <- ${change.previousPath ?? ""}`;
  if (seen.has(key)) continue;
  seen.add(key);
  const file = change.previousPath
    ? { ...change, status: "renamed" }
    : { ...change, status: "modified" };
  const findings = applyRules([file], DEFAULT_RULES)
    .map((f) => `${f.id}:${f.severity}`)
    .sort();
  entries.push({ ...change, findings: [...new Set(findings)] });
}

writeFileSync(
  resolve(root, "bench/main-baseline.json"),
  `${JSON.stringify({ ref, entries }, null, 2)}\n`,
);
console.log(`wrote ${entries.length} entries for ${ref}`);
