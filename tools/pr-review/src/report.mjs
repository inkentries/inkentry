import { SUMMARY_MARKER } from "./github.mjs";

const MAX_COMMENT_CHARS = 65_000;

const VERDICT_TEXT = {
  significant_concerns: "Significant concerns",
  minor_issues: "Minor issues",
  approved_with_comments: "Approved with comments",
  approved: "Approved",
};

const BADGE = { critical: "CRITICAL", warning: "WARNING", suggestion: "SUGGESTION" };
const SEVERITY_ORDER = ["critical", "warning", "suggestion"];

/** @param {string} text */
const cell = (text) => text.replace(/\|/g, "\\|").replace(/\n/g, " ");

/** @param {import("./merge.mjs").Finding} f */
const location = (f) => (f.line ? `${f.file}:${f.line}` : f.file);

/** @param {import("./merge.mjs").Finding} f */
export function inlineCommentBody(f) {
  return `**${BADGE[f.severity]}: ${f.title}**\n\n${f.body}\n\n<!-- pr-review:fp=${f.fingerprint} -->`;
}

/** @param {number} usd */
const usd = (usd) => usd.toFixed(4);

/** @param {number} ms */
export function formatDuration(ms) {
  const seconds = Math.round(ms / 1000);
  return seconds < 60 ? `${seconds}s` : `${Math.floor(seconds / 60)}m${String(seconds % 60).padStart(2, "0")}s`;
}

/** @param {any[]} reviewers */
function telemetryTable(reviewers, totals) {
  const rows = reviewers.map((r) =>
    [
      r.name,
      r.status,
      r.model ?? "-",
      `${r.est_input_tokens} / ${r.tokens?.input ?? "-"}`,
      `${r.tokens?.output ?? "-"} / ${r.tokens?.reasoning ?? "-"}`,
      r.tokens?.cache_read ?? "-",
      r.cost_usd == null ? "-" : usd(r.cost_usd),
      r.latency_ms == null ? "-" : formatDuration(r.latency_ms),
    ].join(" | "),
  );
  return [
    "<details><summary>Telemetry</summary>",
    "",
    "| Reviewer | Status | Model | Input tokens (est. / actual) | Output / reasoning | Cache read | Cost (USD) | Latency |",
    "|---|---|---|---|---|---|---|---|",
    ...rows.map((r) => `| ${r} |`),
    "",
    `Totals: ${usd(totals.cost_usd)} USD, ${totals.input_tokens} input tokens, ${totals.output_tokens} output tokens, ${formatDuration(totals.latency_ms)} wall time.`,
    "",
    "</details>",
  ].join("\n");
}

/**
 * @param {object} input
 * @param {string} input.verdict
 * @param {{ tier: string, reasons: string[] }} input.classification
 * @param {any} input.productFit product-fit output, or null
 * @param {import("./merge.mjs").Finding[]} input.findings
 * @param {Set<string>} input.inlineFingerprints findings that are (or already were) posted inline
 * @param {{ path: string, reason: string }[]} input.excluded
 * @param {any[]} input.reviewers run telemetry per reviewer
 * @param {{ cost_usd: number, input_tokens: number, output_tokens: number, latency_ms: number }} input.totals
 * @param {string | null} [input.inlineFailure] why inline comments could not be posted
 * @param {number} [omitted] findings dropped to fit the comment limit
 */
export function renderSummary(input, omitted = 0) {
  const { verdict, classification, productFit, findings, inlineFingerprints, excluded, reviewers, totals } = input;
  const out = [SUMMARY_MARKER, `## PR review: ${VERDICT_TEXT[verdict]}`, ""];
  out.push(`Tier: **${classification.tier}** (${classification.reasons.join("; ")})`, "");

  if (productFit) {
    out.push("### Business impact", "", productFit.impact_statement, "");
    out.push(`Scope: **${productFit.scope_verdict}**`, "");
    if (productFit.affected_statements.length > 0) {
      out.push("| Statement | Effect | Explanation |", "|---|---|---|");
      for (const s of productFit.affected_statements) out.push(`| ${cell(s.id)} | ${cell(s.effect)} | ${cell(s.explanation)} |`);
      out.push("");
    }
    if (productFit.new_scope.length > 0) {
      out.push("Behaviour PRODUCT.md does not cover:", ...productFit.new_scope.map((s) => `- ${s}`), "");
    }
  }

  if (findings.length > 0) {
    out.push("### Findings", "");
    if (input.inlineFailure) out.push(`Inline comments could not be posted (${input.inlineFailure}); findings are listed here.`, "");
    for (const severity of SEVERITY_ORDER) {
      const group = findings.filter((f) => f.severity === severity);
      if (group.length === 0) continue;
      out.push(`**${BADGE[severity]}** (${group.length})`, "");
      for (const f of group) {
        if (inlineFingerprints.has(f.fingerprint)) out.push(`- \`${location(f)}\`: ${f.title} (inline)`);
        else out.push(`- \`${location(f)}\`: **${f.title}**: ${f.body.replace(/\n+/g, " ")}`);
      }
      out.push("");
    }
  }

  const unfinished = reviewers.filter((r) => r.status !== "ok");
  if (unfinished.length > 0) {
    out.push("### Reviewers that did not finish", "");
    for (const r of unfinished) out.push(`- ${r.name}: ${r.status}${r.reason ? `, ${r.reason}` : ""}`);
    out.push("");
  }

  if (excluded.length > 0) {
    out.push(`Not reviewed: ${excluded.map((e) => `\`${e.path}\` (${e.reason})`).join(", ")}`, "");
  }

  if (omitted > 0) out.push(`_${omitted} more findings omitted to fit GitHub's comment limit; see the run artifact._`, "");
  out.push(telemetryTable(reviewers, totals), "", "_Advisory only; this review never blocks a merge._");
  const markdown = out.join("\n");
  if (markdown.length <= MAX_COMMENT_CHARS) return markdown;
  const keep = Math.floor(findings.length / 2);
  if (findings.length === 0) return markdown.slice(0, MAX_COMMENT_CHARS);
  return renderSummary({ ...input, findings: findings.slice(0, keep) }, omitted + findings.length - keep);
}
