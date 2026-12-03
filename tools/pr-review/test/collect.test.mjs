import { test } from "node:test";
import assert from "node:assert/strict";
import { parseCommits, parseNameStatus, parseNumstat } from "../src/collect.mjs";

test("parses name-status and numstat", () => {
  assert.equal(parseNameStatus("M\ta.rs\nA\tb/c.rs\n").get("b/c.rs"), "A");
  const stats = parseNumstat("3\t1\ta.rs\n-\t-\timg.png\n");
  assert.deepEqual(stats.get("a.rs"), { additions: 3, deletions: 1 });
  assert.deepEqual(stats.get("img.png"), { additions: 0, deletions: 0 });
});

test("parses commit records", () => {
  const raw = "abc\x1fsubject one\x1fbody line\x1e\ndef\x1fsubject two\x1f\x1e\n";
  assert.deepEqual(parseCommits(raw), [
    { sha: "abc", subject: "subject one", body: "body line" },
    { sha: "def", subject: "subject two", body: "" },
  ]);
});
