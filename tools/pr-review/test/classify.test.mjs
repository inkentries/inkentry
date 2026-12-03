import { test } from "node:test";
import assert from "node:assert/strict";
import { classify, reviewersForTier } from "../src/classify.mjs";

const docs = ["**/*.md", "docs/**", "LICENSE", ".github/ISSUE_TEMPLATE/**"];

test("no paths is skip", () => {
  assert.equal(classify([], docs).tier, "skip");
});

test("docs-only is simple", () => {
  assert.equal(classify(["README.md", "docs/a.txt", "LICENSE"], docs).tier, "simple");
});

test("one code file forces full and is named", () => {
  const result = classify(["README.md", "crates/x/src/lib.rs"], docs);
  assert.equal(result.tier, "full");
  assert.deepEqual(result.reasons, ["non-docs path: crates/x/src/lib.rs"]);
});

test("reasons are capped at five plus a count", () => {
  const paths = Array.from({ length: 8 }, (_, i) => `src/f${i}.rs`);
  const { reasons } = classify(paths, docs);
  assert.equal(reasons.length, 6);
  assert.equal(reasons[5], "and 3 more");
});

test("reviewer override wins over the tier", () => {
  const byTier = { simple: ["product-fit"], full: ["product-fit", "code-quality"] };
  assert.deepEqual(reviewersForTier("full", byTier, null), ["product-fit", "code-quality"]);
  assert.deepEqual(reviewersForTier("full", byTier, ["code-quality"]), ["code-quality"]);
});
