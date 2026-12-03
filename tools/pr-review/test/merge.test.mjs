import { test } from "node:test";
import assert from "node:assert/strict";
import { dedupeAndOrder, normalizeFindings, normalizeProductFit, verdictFor } from "../src/merge.mjs";

const paths = new Set(["a.rs"]);
const finding = (over = {}) => ({ severity: "warning", file: "a.rs", line: 3, title: "T", body: "b", ...over });

test("drops findings for files outside the diff and malformed ones", () => {
  const out = normalizeFindings([finding(), finding({ file: "z.rs" }), finding({ severity: "bad" }), null], "r", paths);
  assert.equal(out.length, 1);
});

test("clamps title and body and nulls bad lines", () => {
  const [f] = normalizeFindings([finding({ title: "x".repeat(200), body: "y".repeat(900), line: 0 })], "r", paths);
  assert.equal(f.title.length, 80);
  assert.equal(f.body.length, 600);
  assert.equal(f.line, null);
});

test("dedupes on file, line and lowercased title, keeping the higher severity", () => {
  const found = normalizeFindings([finding({ severity: "suggestion", title: "Same" }), finding({ severity: "critical", title: "same" })], "r", paths);
  const out = dedupeAndOrder(found);
  assert.equal(out.length, 1);
  assert.equal(out[0].severity, "critical");
});

test("orders by severity", () => {
  const found = normalizeFindings([finding({ severity: "suggestion", title: "s" }), finding({ severity: "critical", title: "c", line: 1 }), finding({ title: "w", line: 2 })], "r", paths);
  assert.deepEqual(dedupeAndOrder(found).map((f) => f.severity), ["critical", "warning", "suggestion"]);
});

test("verdict rules", () => {
  const mk = (severity) => ({ severity });
  assert.equal(verdictFor([mk("critical")], "none"), "significant_concerns");
  assert.equal(verdictFor([], "undescribed"), "minor_issues");
  assert.equal(verdictFor([mk("warning"), mk("warning"), mk("warning")], "none"), "minor_issues");
  assert.equal(verdictFor([mk("suggestion")], "described"), "approved_with_comments");
  assert.equal(verdictFor([], undefined), "approved");
});

test("product-fit normalisation rejects unknown verdicts and defaults lists", () => {
  assert.equal(normalizeProductFit({ scope_verdict: "maybe" }), null);
  const out = normalizeProductFit({ scope_verdict: "none", impact_statement: " x ", affected_statements: [{ id: "A", effect: "bogus" }] });
  assert.deepEqual(out, { scope_verdict: "none", impact_statement: "x", affected_statements: [], new_scope: [] });
});
