import { test } from "node:test";
import assert from "node:assert/strict";
import { parseCli } from "../src/args.mjs";

test("review is the default command with defaults", () => {
  const args = parseCli([]);
  assert.equal(args.command, "review");
  assert.equal(args.base, "origin/main");
  assert.equal(args.tier, "auto");
});

test("parses flags", () => {
  const args = parseCli(["--pr", "7", "--github", "--reviewers", "a,b", "--dry-run"]);
  assert.equal(args.pr, 7);
  assert.deepEqual(args.reviewers, ["a", "b"]);
  assert.ok(args.github && args.dryRun);
});

test("rejects bad input", () => {
  assert.throws(() => parseCli(["--tier", "huge"]));
  assert.throws(() => parseCli(["--github"]));
  assert.throws(() => parseCli(["--pr", "x"]));
});

test("bench has its own flags", () => {
  assert.equal(parseCli(["bench", "--cases", "c.json"]).cases, "c.json");
});
