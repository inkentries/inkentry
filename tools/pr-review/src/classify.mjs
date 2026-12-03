import { matchesAny } from "./glob.mjs";

const MAX_REASONS = 5;

/**
 * @param {string[]} paths changed paths after exclusions
 * @param {string[]} docsGlobs
 * @returns {{ tier: "skip" | "simple" | "full", reasons: string[] }}
 */
export function classify(paths, docsGlobs) {
  if (paths.length === 0) return { tier: "skip", reasons: ["no reviewable changes"] };
  const nonDocs = paths.filter((p) => !matchesAny(p, docsGlobs));
  if (nonDocs.length === 0) return { tier: "simple", reasons: ["documentation-only change"] };
  const shown = nonDocs.slice(0, MAX_REASONS).map((p) => `non-docs path: ${p}`);
  if (nonDocs.length > MAX_REASONS) shown.push(`and ${nonDocs.length - MAX_REASONS} more`);
  return { tier: "full", reasons: shown };
}

/**
 * @param {string} tier
 * @param {Record<string, string[]>} reviewersByTier
 * @param {string[] | null} override
 */
export function reviewersForTier(tier, reviewersByTier, override) {
  if (override) return override;
  return reviewersByTier[tier] ?? [];
}
