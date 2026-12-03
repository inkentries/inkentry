/** @param {string} text */
export function estimateTokens(text) {
  return Math.ceil(Buffer.byteLength(text, "utf8") / 3);
}

/**
 * @param {string} prompt
 * @param {{ overheadTokens: number, outputReserveTokens: number, contextLimit: number }} limits
 * @returns {{ estimate: number, fits: boolean, reason: string | null }}
 */
export function guardPrompt(prompt, limits) {
  const estimate = estimateTokens(prompt) + limits.overheadTokens;
  const fits = estimate + limits.outputReserveTokens <= limits.contextLimit;
  return {
    estimate,
    fits,
    reason: fits ? null : `input ~${estimate} tokens exceeds the model's context limit`,
  };
}
