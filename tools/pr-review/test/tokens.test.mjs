import { test } from "node:test";
import assert from "node:assert/strict";
import { estimateTokens, guardPrompt } from "../src/tokens.mjs";

test("estimate is bytes over three, rounded up", () => {
  assert.equal(estimateTokens("abcd"), 2);
  assert.equal(estimateTokens("é"), 1);
});

test("guard adds overhead and rejects over-limit prompts", () => {
  const limits = { overheadTokens: 10, outputReserveTokens: 20, contextLimit: 100 };
  assert.deepEqual(guardPrompt("a".repeat(30), limits), { estimate: 20, fits: true, reason: null });
  const big = guardPrompt("a".repeat(300), limits);
  assert.equal(big.fits, false);
  assert.match(big.reason, /input ~110 tokens exceeds the model's context limit/);
});
