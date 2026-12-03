import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { classify, reviewersForTier } from "./classify.mjs";
import { collectGit, git, repoRoot, repoSlug } from "./collect.mjs";
import { fetchPrContext, postReview, upsertSummary } from "./github.mjs";
import { dedupeAndOrder, normalizeFindings, normalizeProductFit, verdictFor } from "./merge.mjs";
import { inlineCommentBody, renderSummary } from "./report.mjs";
import { REVIEWERS, buildPrompt, loadInstructions, renderCommits, renderPrText } from "./reviewers.mjs";
import { newNonce } from "./sanitize.mjs";
import { totalsOf, writeRunRecord } from "./telemetry.mjs";
import { guardPrompt } from "./tokens.mjs";

const TOOL_ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");

export function loadConfig() {
  return JSON.parse(readFileSync(join(TOOL_ROOT, "config.json"), "utf8"));
}

/** @param {Date} date */
function stamp(date) {
  return date.toISOString().replace(/[-:]/g, "").replace(/\..*/, "").replace("T", "-");
}

/**
 * @param {any} args parsed `review` flags
 * @param {{ prContext?: any, agentCwd?: string, log?: (line: string) => void, runJobs?: Function }} [deps]
 *   `agentCwd` is the tree the agents read; it must hold `head`, or they read the wrong code.
 */
export async function runReview(args, deps = {}) {
  const log = deps.log ?? ((line) => process.stderr.write(`${line}\n`));
  const config = loadConfig();
  const root = repoRoot(process.cwd());
  const started = new Date();
  const runId = `${stamp(started)}${args.pr ? `-pr${args.pr}` : ""}-${newNonce().slice(0, 4)}`;
  const outDir = args.out ?? join(root, ".pr-review", runId);
  mkdirSync(outDir, { recursive: true });

  const repo = repoSlug(root);
  const github = { repo, token: process.env.GITHUB_TOKEN };
  const bundle = { ...collectGit({ base: args.base, head: args.head, cwd: root, excludes: config.excludes }), pr: null };
  if (!deps.agentCwd && !args.dryRun && bundle.headSha !== git(["rev-parse", "HEAD"], root).trim()) {
    log("note: --head is not the checked-out commit; reviewers will read surrounding code from the working tree");
  }
  if (deps.prContext !== undefined) bundle.pr = deps.prContext;
  else if (args.pr && repo) {
    try {
      bundle.pr = await fetchPrContext(github, args.pr);
    } catch (error) {
      log(`could not fetch PR text, reviewing without it: ${error.message}`);
    }
  }

  const keptPaths = bundle.kept.map((f) => f.path);
  const classification =
    args.tier === "auto"
      ? classify(keptPaths, config.docsGlobs)
      : { tier: args.tier, reasons: [`--tier ${args.tier}`] };
  const names = classification.tier === "skip" ? [] : reviewersForTier(classification.tier, config.tiers, args.reviewers);
  const unknown = names.filter((n) => !REVIEWERS[n]);
  if (unknown.length > 0) throw new Error(`unknown reviewer: ${unknown.join(", ")}`);

  const docs = {
    productMd: readFileSync(join(root, "PRODUCT.md"), "utf8"),
    styleMd: readFileSync(join(root, "STYLE.md"), "utf8"),
  };
  const nonce = newNonce();
  const jobs = [];
  /** @type {Record<string, any>} */
  const records = {};
  for (const name of names) {
    const reviewer = REVIEWERS[name];
    const prompt = buildPrompt({ reviewer, instructions: loadInstructions(reviewer), docs, bundle, nonce });
    writeFileSync(join(outDir, `prompt-${name}.md`), prompt);
    const guard = guardPrompt(prompt, config);
    records[name] = { name, status: "skipped", reason: guard.reason ?? (args.dryRun ? "dry run" : ""), model: null, est_input_tokens: guard.estimate, tokens: null, cost_usd: null, latency_ms: null, findings: 0 };
    if (guard.fits && !args.dryRun) jobs.push({ name, prompt, schema: reviewer.schema, maxSteps: config.maxSteps[name] });
  }

  writeBundle(outDir, bundle, nonce);

  const diffPaths = new Set(keptPaths);
  const results = jobs.length > 0 ? await (deps.runJobs ?? (await import("./opencode.mjs")).runJobs)({ jobs, config, cwd: deps.agentCwd ?? root, log }) : new Map();
  const allFindings = [];
  let productFit = null;
  for (const [name, result] of results) {
    const record = records[name];
    Object.assign(record, { status: result.status, reason: result.reason, model: result.model, tokens: result.tokens, cost_usd: result.cost_usd, latency_ms: result.latency_ms });
    if (result.status !== "ok") continue;
    if (name === "product-fit") productFit = normalizeProductFit(result.output);
    const findings = normalizeFindings(result.output.findings, name, diffPaths).slice(0, name === "code-quality" ? 10 : 20);
    record.findings = findings.length;
    allFindings.push(...findings);
  }
  const findings = dedupeAndOrder(allFindings);
  const verdict = verdictFor(findings, productFit?.scope_verdict);
  const reviewers = names.map((n) => records[n]);
  const totals = totalsOf(reviewers);

  let inlineFingerprints = new Set();
  let inlineFailure = null;
  if (args.github && github.token && repo) {
    const commentable = new Map(bundle.kept.map((f) => [f.path, f.commentableLines]));
    const inline = findings
      .filter((f) => f.line !== null && commentable.get(f.file)?.has(f.line))
      .map((f) => ({ fingerprint: f.fingerprint, path: f.file, line: /** @type {number} */ (f.line), body: inlineCommentBody(f) }));
    const outcome = await postReview(github, args.pr, bundle.headSha, inline);
    inlineFingerprints = new Set([...outcome.posted, ...outcome.existing]);
    inlineFailure = outcome.failed;
    if (outcome.failed) log(`inline review failed: ${outcome.failed}`);
  }

  const summary = renderSummary({ verdict, classification, productFit, findings, inlineFingerprints, inlineFailure, excluded: bundle.excluded, reviewers, totals });
  const run = {
    schema: "pr-review.run/1",
    run_id: runId,
    started_at: started.toISOString(),
    finished_at: new Date().toISOString(),
    repo,
    pr: args.pr,
    base: bundle.mergeBase,
    head: bundle.headSha,
    tier: classification.tier,
    tier_reasons: classification.reasons,
    config_model: config.model,
    verdict,
    scope_verdict: productFit?.scope_verdict ?? null,
    reviewers,
    totals,
  };
  writeRunRecord(outDir, run, summary);

  if (args.github && github.token && repo) {
    try {
      await upsertSummary(github, args.pr, summary);
    } catch (error) {
      log(`could not post summary comment: ${error.message}`);
    }
  } else if (args.github) {
    log("--github needs GITHUB_TOKEN and a resolvable repository; nothing was posted");
  }
  return { run, summary, findings, outDir };
}

/** @param {string} outDir @param {any} bundle @param {string} nonce */
function writeBundle(outDir, bundle, nonce) {
  writeFileSync(join(outDir, "diff.patch"), bundle.diff);
  writeFileSync(join(outDir, "files.json"), `${JSON.stringify(bundle.files, null, 2)}\n`);
  writeFileSync(join(outDir, "commits.md"), `${renderCommits(bundle.commits, nonce)}\n`);
  writeFileSync(join(outDir, "pr.md"), `${renderPrText(bundle.pr, nonce)}\n`);
}
