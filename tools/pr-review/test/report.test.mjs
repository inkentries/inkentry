import { test } from "node:test";
import assert from "node:assert/strict";
import { inlineCommentBody, renderSummary } from "../src/report.mjs";
import { SUMMARY_MARKER } from "../src/github.mjs";
import { fingerprint } from "../src/merge.mjs";

const finding = (i) => ({ severity: "warning", file: "a.rs", line: i, title: `T${i}`, body: "x".repeat(600), reviewer: "code-quality", fingerprint: fingerprint("a.rs", i, `T${i}`) });
const base = {
  verdict: "approved_with_comments",
  classification: { tier: "full", reasons: ["non-docs path: a.rs"] },
  productFit: { scope_verdict: "described", impact_statement: "Impact.", affected_statements: [{ id: "MEM-3", effect: "changes", explanation: "e|x" }], new_scope: [] },
  findings: [],
  inlineFingerprints: new Set(),
  excluded: [{ path: "Cargo.lock", reason: "excluded by config" }],
  reviewers: [{ name: "product-fit", status: "ok", reason: "", model: "m", est_input_tokens: 10, tokens: { input: 8, output: 2, reasoning: 1, cache_read: 0 }, cost_usd: 0.01, latency_ms: 65000, findings: 0 }],
  totals: { cost_usd: 0.01, input_tokens: 8, output_tokens: 2, latency_ms: 65000 },
};

test("summary starts with the marker and carries impact, table and telemetry", () => {
  const md = renderSummary(base);
  assert.equal(md.split("\n")[0], SUMMARY_MARKER);
  assert.match(md, /### Business impact\n\nImpact\./);
  assert.match(md, /\| MEM-3 \| changes \| e\\\|x \|/);
  assert.match(md, /<details><summary>Telemetry<\/summary>/);
  assert.match(md, /0\.0100/);
  assert.match(md, /1m05s/);
  assert.match(md, /Not reviewed: `Cargo.lock`/);
});

test("inline findings are brief, others carry their body", () => {
  const f = [finding(1), finding(2)];
  const md = renderSummary({ ...base, findings: f, inlineFingerprints: new Set([f[0].fingerprint]) });
  assert.match(md, /`a.rs:1`: T1 \(inline\)/);
  assert.match(md, /`a.rs:2`: \*\*T2\*\*: x{10}/);
});

test("summary is truncated under the GitHub limit with a note", () => {
  const many = Array.from({ length: 300 }, (_, i) => finding(i + 1));
  const md = renderSummary({ ...base, findings: many });
  assert.ok(md.length <= 65_536);
  assert.match(md, /more findings omitted/);
});

test("inline comment carries a stable fingerprint", () => {
  const f = finding(4);
  assert.match(inlineCommentBody(f), new RegExp(`<!-- pr-review:fp=${f.fingerprint} -->`));
  assert.equal(f.fingerprint.length, 40);
});
