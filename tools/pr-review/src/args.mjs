import { parseArgs } from "node:util";

const REVIEW_OPTIONS = {
  base: { type: "string", default: "origin/main" },
  head: { type: "string", default: "HEAD" },
  pr: { type: "string" },
  tier: { type: "string", default: "auto" },
  reviewers: { type: "string" },
  github: { type: "boolean", default: false },
  out: { type: "string" },
  "dry-run": { type: "boolean", default: false },
};

const BENCH_OPTIONS = {
  cases: { type: "string", default: "tools/pr-review/bench/cases.json" },
  "dry-run": { type: "boolean", default: false },
  out: { type: "string" },
};

/**
 * @param {string[]} argv
 */
export function parseCli(argv) {
  const command = argv[0] === "bench" || argv[0] === "review" ? argv[0] : "review";
  const rest = argv[0] === command ? argv.slice(1) : argv;
  const { values } = parseArgs({
    args: rest,
    options: command === "bench" ? BENCH_OPTIONS : REVIEW_OPTIONS,
    strict: true,
  });
  if (command === "bench") {
    return { command, cases: values.cases, dryRun: values["dry-run"], out: values.out ?? null };
  }
  if (!["auto", "simple", "full"].includes(values.tier)) {
    throw new Error(`--tier must be auto, simple or full, got "${values.tier}"`);
  }
  const pr = values.pr === undefined ? null : Number(values.pr);
  if (pr !== null && !Number.isInteger(pr)) throw new Error(`--pr must be a number, got "${values.pr}"`);
  if (values.github && pr === null) throw new Error("--github needs --pr");
  return {
    command,
    base: values.base,
    head: values.head,
    pr,
    tier: values.tier,
    reviewers: values.reviewers ? values.reviewers.split(",").map((s) => s.trim()).filter(Boolean) : null,
    github: values.github,
    out: values.out ?? null,
    dryRun: values["dry-run"],
  };
}
