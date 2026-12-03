import { execFileSync } from "node:child_process";
import { appendFileSync, mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { git, repoRoot, repoSlug } from "./collect.mjs";
import { fetchPrContext } from "./github.mjs";
import { formatDuration } from "./report.mjs";
import { runReview } from "./review.mjs";

/**
 * @param {number} pr
 * @param {string} root
 */
function resolveMergedPr(pr, root) {
  const raw = execFileSync("gh", ["pr", "view", String(pr), "--json", "mergeCommit,state"], { encoding: "utf8", cwd: root });
  const meta = JSON.parse(raw);
  const oid = meta.mergeCommit?.oid;
  if (!oid) throw new Error(`PR #${pr} has no merge commit (state: ${meta.state})`);
  try {
    git(["cat-file", "-e", `${oid}^{commit}`], root);
  } catch {
    git(["fetch", "origin", oid], root);
  }
  const parents = git(["rev-list", "--parents", "-n", "1", oid], root).trim().split(" ").slice(1);
  return parents.length >= 2 ? { base: parents[0], head: parents[1] } : { base: parents[0], head: oid };
}

/**
 * Agents read surrounding code from disk, so each case needs a tree at its own head.
 *
 * @param {string} root
 * @param {string} sha
 */
function checkoutHead(root, sha) {
  const path = join(root, ".pr-review", "bench-trees", sha.slice(0, 12));
  git(["worktree", "add", "--force", "--detach", path, sha], root);
  return {
    path,
    remove: () => {
      try {
        git(["worktree", "remove", "--force", path], root);
      } catch {
        // a leftover tree under .pr-review/ is harmless and gitignored
      }
    },
  };
}

/** @param {any[]} findings */
function bySeverity(findings) {
  const count = (severity) => findings.filter((f) => f.severity === severity).length;
  return { critical: count("critical"), warning: count("warning"), suggestion: count("suggestion") };
}

/** @param {{ cases: string, dryRun: boolean, out: string | null }} args */
export async function runBench(args) {
  const root = repoRoot(process.cwd());
  const cases = JSON.parse(readFileSync(args.cases, "utf8"));
  const resultsDir = join(root, "tools/pr-review/bench/results");
  mkdirSync(resultsDir, { recursive: true });
  const resultsFile = join(resultsDir, `${new Date().toISOString().replace(/[:.]/g, "-")}.jsonl`);
  const repo = repoSlug(root);
  const rows = [];

  for (const testCase of cases) {
    let row;
    let tree = null;
    try {
      const range = resolveMergedPr(testCase.pr, root);
      if (!args.dryRun) tree = checkoutHead(root, range.head);
      const prContext = repo ? await fetchPrContext({ repo, token: process.env.GITHUB_TOKEN }, testCase.pr) : null;
      const { run, findings } = await runReview(
        {
          base: range.base,
          head: range.head,
          pr: testCase.pr,
          tier: "auto",
          reviewers: null,
          github: false,
          dryRun: args.dryRun,
          out: args.out ? join(args.out, `pr-${testCase.pr}`) : null,
        },
        { prContext, agentCwd: tree?.path },
      );
      row = {
        pr: testCase.pr,
        note: testCase.note ?? null,
        expect: testCase.expect ?? null,
        tier: run.tier,
        scope_verdict: run.scope_verdict,
        verdict: run.verdict,
        cost_usd: run.totals.cost_usd,
        input_tokens: run.totals.input_tokens,
        output_tokens: run.totals.output_tokens,
        latency_ms: run.totals.latency_ms,
        findings: bySeverity(findings),
        reviewers: run.reviewers,
        run_id: run.run_id,
      };
    } catch (error) {
      row = { pr: testCase.pr, error: error.message };
    } finally {
      tree?.remove();
    }
    rows.push(row);
    appendFileSync(resultsFile, `${JSON.stringify(row)}\n`);
  }
  process.stdout.write(`${renderBenchTable(rows)}\nresults: ${resultsFile}\n`);
  return rows;
}

/** @param {any[]} rows */
export function renderBenchTable(rows) {
  const header = ["pr", "tier", "cost", "in", "out", "latency", "crit/warn/sugg", "scope (expected)"];
  const lines = rows.map((r) => {
    if (r.error) return [`#${r.pr}`, "error", "", "", "", "", "", r.error.slice(0, 60)];
    const expectedScope = r.expect?.scope_verdict;
    const scope = `${r.scope_verdict ?? "-"}${expectedScope ? ` (${expectedScope}${expectedScope === r.scope_verdict ? "" : " MISMATCH"})` : ""}`;
    const tier = `${r.tier}${r.expect?.tier && r.expect.tier !== r.tier ? ` (${r.expect.tier} MISMATCH)` : ""}`;
    return [
      `#${r.pr}`,
      tier,
      `$${r.cost_usd.toFixed(4)}`,
      String(r.input_tokens),
      String(r.output_tokens),
      formatDuration(r.latency_ms),
      `${r.findings.critical}/${r.findings.warning}/${r.findings.suggestion}`,
      scope,
    ];
  });
  const widths = header.map((h, i) => Math.max(h.length, ...lines.map((l) => l[i].length)));
  const render = (cells) => cells.map((c, i) => c.padEnd(widths[i])).join("  ").trimEnd();
  return [render(header), ...lines.map(render)].join("\n");
}
