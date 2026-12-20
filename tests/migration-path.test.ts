import { describe, it, expect } from "vitest";
import {
  applyRules,
  DEFAULT_RULES,
  isNestedSqlMigration,
} from "../src/rules.js";
import type { ChangedFile } from "../src/types.js";

// The expression isNestedSqlMigration replaces. It rescans the rest of the
// path from every `/migrations/`, so it is kept only here, to compare against.
const NESTED_SQL_MIGRATION = /\/migrations\/.*\.sql$/i;

// mulberry32: a small seeded generator, so a failure can be replayed.
function random(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const PIECES = [
  "/",
  "migrations",
  "MIGRATIONS",
  "MiGrAtIoNs",
  "migration",
  "/migrations/",
  ".sql",
  ".SQL",
  ".Sql",
  ".sq",
  "sql",
  ".",
  "a",
  "db",
  "\n",
  "\r",
  " ",
  " ",
  "ı", // dotless i: upper-cases to I, but `i` does not fold it to ASCII
  "ſ", // long s: likewise for S
  "İ", // dotted capital I: lower-cases to two characters
];

const CASES = 20_000;

const file = (path: string): ChangedFile => ({ path, status: "added" });

describe("isNestedSqlMigration", () => {
  it(`matches what the expression matches on ${CASES} random paths`, () => {
    const next = random(0x5eed);
    let matched = 0;
    for (let i = 0; i < CASES; i++) {
      let path = "";
      const length = Math.floor(next() * 12);
      for (let j = 0; j < length; j++)
        path += PIECES[Math.floor(next() * PIECES.length)];
      if (next() < 0.5) path += ".sql";
      const expected = NESTED_SQL_MIGRATION.test(path);
      if (expected) matched++;
      expect(isNestedSqlMigration(path), JSON.stringify(path)).toBe(expected);
    }
    expect(matched).toBeGreaterThan(CASES / 20);
  });

  it("still names the expression in the finding", () => {
    const [finding] = applyRules(
      [file("db/migrations/001_init.sql")],
      DEFAULT_RULES,
    ).filter((f) => f.id === "migration-changed");
    expect(finding?.explain).toBe(
      "Matched built-in path pattern /\\/migrations\\/.*\\.sql$/i",
    );
  });

  // About 1 MiB of `migrations/` directories with no `.sql` at the end; the
  // expression took about 40 seconds on it. The budget leaves room for a
  // heavily loaded machine.
  it("stays linear on a long path of nested migrations directories", () => {
    const path = `a/${"migrations/".repeat(95_000)}x.sq`;
    const started = performance.now();
    expect(isNestedSqlMigration(path)).toBe(false);
    applyRules([file(path)], DEFAULT_RULES);
    expect(performance.now() - started).toBeLessThan(5_000);
  });
});
