import { appendFileSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

/**
 * @param {any[]} reviewers
 */
export function totalsOf(reviewers) {
  const sum = (pick) => reviewers.reduce((acc, r) => acc + (pick(r) ?? 0), 0);
  return {
    cost_usd: sum((r) => r.cost_usd),
    input_tokens: sum((r) => r.tokens?.input),
    output_tokens: sum((r) => r.tokens?.output),
    latency_ms: Math.max(0, ...reviewers.map((r) => r.latency_ms ?? 0)),
  };
}

/**
 * @param {string} outDir
 * @param {object} run the review-run.json document
 * @param {string} summaryMarkdown
 */
export function writeRunRecord(outDir, run, summaryMarkdown) {
  mkdirSync(outDir, { recursive: true });
  writeFileSync(join(outDir, "review-run.json"), `${JSON.stringify(run, null, 2)}\n`);
  writeFileSync(join(outDir, "summary.md"), summaryMarkdown);
  if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${summaryMarkdown}\n`);
}
