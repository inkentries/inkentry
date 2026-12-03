#!/usr/bin/env node
import { parseCli } from "./args.mjs";

async function main() {
  const args = parseCli(process.argv.slice(2));
  if (args.command === "bench") {
    const { runBench } = await import("./bench.mjs");
    await runBench(args);
    return;
  }
  const { runReview } = await import("./review.mjs");
  const { summary } = await runReview(args);
  process.stdout.write(`${summary}\n`);
}

main().catch((error) => {
  process.stderr.write(`pr-review: ${error.message}\n`);
  process.exitCode = 1;
});
