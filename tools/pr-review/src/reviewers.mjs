import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { fenceUntrusted } from "./sanitize.mjs";

const TOOL_ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");

const FINDING_SCHEMA = {
  type: "object",
  properties: {
    severity: { type: "string", enum: ["critical", "warning", "suggestion"] },
    file: { type: "string", description: "Path of a file in the diff." },
    line: { type: ["integer", "null"], description: "Line in the NEW version of the file." },
    title: { type: "string", description: "At most 80 characters." },
    body: { type: "string", description: "At most 600 characters: what is wrong and what to do." },
  },
  required: ["severity", "file", "line", "title", "body"],
};

const PRODUCT_FIT_SCHEMA = {
  type: "object",
  properties: {
    scope_verdict: { type: "string", enum: ["none", "described", "undescribed"] },
    impact_statement: { type: "string", description: "Two to four sentences, domain language." },
    affected_statements: {
      type: "array",
      items: {
        type: "object",
        properties: {
          id: { type: "string", description: "A PRODUCT.md statement ID such as MEM-3." },
          effect: { type: "string", enum: ["extends", "changes", "contradicts", "removes"] },
          explanation: { type: "string" },
        },
        required: ["id", "effect", "explanation"],
      },
    },
    new_scope: { type: "array", items: { type: "string" } },
    findings: { type: "array", items: FINDING_SCHEMA },
  },
  required: ["scope_verdict", "impact_statement", "affected_statements", "new_scope", "findings"],
};

const CODE_QUALITY_SCHEMA = {
  type: "object",
  properties: { findings: { type: "array", items: FINDING_SCHEMA, description: "At most 10." } },
  required: ["findings"],
};

/**
 * @typedef {object} ReviewerDefinition
 * @property {string} name
 * @property {string} promptFile
 * @property {object} schema
 * @property {("product" | "productBrief" | "style")[]} docs repo documents the reviewer is given
 */

/** @type {Record<string, ReviewerDefinition>} */
export const REVIEWERS = {
  "product-fit": {
    name: "product-fit",
    promptFile: "prompts/product-fit.md",
    schema: PRODUCT_FIT_SCHEMA,
    docs: ["product"],
  },
  "code-quality": {
    name: "code-quality",
    promptFile: "prompts/code-quality.md",
    schema: CODE_QUALITY_SCHEMA,
    docs: ["productBrief", "style"],
  },
};

/**
 * @param {string} productMd
 * @returns {string} the Identity section only
 */
export function productBrief(productMd) {
  const match = /^## Identity\n[\s\S]*?(?=^## )/m.exec(productMd);
  return match ? match[0].trim() : productMd.split("\n").slice(0, 20).join("\n");
}

/** @param {string} text */
function fenceCode(text, info = "") {
  let fence = "```";
  while (text.includes(fence)) fence += "`";
  return `${fence}${info}\n${text.replace(/\n$/, "")}\n${fence}`;
}

/** @param {{ path: string, status?: string, additions: number, deletions: number, excluded: string | null }} file */
function describeFile(file) {
  const note = file.excluded ? ` (excluded from review: ${file.excluded})` : "";
  return `- ${file.status ?? "?"} ${file.path} +${file.additions} -${file.deletions}${note}`;
}

/**
 * @param {{ title: string, body: string, issueComments: {author: string, body: string}[], reviewComments: {author: string, path: string, line: number | null, body: string}[] } | null} pr
 * @param {string} nonce
 */
export function renderPrText(pr, nonce) {
  if (!pr) return "No pull request text is available for this review (local run). Judge against the commit messages.";
  const parts = [`Title:\n${fenceUntrusted(pr.title, nonce)}`, `Description:\n${fenceUntrusted(pr.body || "(empty)", nonce)}`];
  for (const c of pr.issueComments) parts.push(`Comment by ${c.author}:\n${fenceUntrusted(c.body, nonce)}`);
  for (const c of pr.reviewComments) {
    parts.push(`Review comment by ${c.author} on ${c.path}${c.line ? `:${c.line}` : ""}:\n${fenceUntrusted(c.body, nonce)}`);
  }
  return parts.join("\n\n");
}

/** @param {{sha: string, subject: string, body: string}[]} commits @param {string} nonce */
export function renderCommits(commits, nonce) {
  if (commits.length === 0) return "(no commits in range)";
  return commits
    .map((c) => `${c.sha.slice(0, 10)}\n${fenceUntrusted(c.body ? `${c.subject}\n\n${c.body}` : c.subject, nonce)}`)
    .join("\n\n");
}

/**
 * @param {object} input
 * @param {ReviewerDefinition} input.reviewer
 * @param {string} input.instructions contents of the reviewer's prompt file
 * @param {{ productMd: string, styleMd: string }} input.docs
 * @param {ReturnType<typeof import("./collect.mjs").collectGit> & { pr: any }} input.bundle
 * @param {string} input.nonce
 */
export function buildPrompt({ reviewer, instructions, docs, bundle, nonce }) {
  const sections = [instructions.trim()];
  if (reviewer.docs.includes("product")) sections.push(`# PRODUCT.md\n\n${docs.productMd.trim()}`);
  if (reviewer.docs.includes("productBrief")) {
    sections.push(`# PRODUCT.md (identity only)\n\n${productBrief(docs.productMd)}`);
  }
  if (reviewer.docs.includes("style")) sections.push(`# STYLE.md\n\n${docs.styleMd.trim()}`);
  sections.push(`# Pull request text\n\n${renderPrText(bundle.pr, nonce)}`);
  sections.push(`# Commit messages\n\n${renderCommits(bundle.commits, nonce)}`);
  sections.push(`# Changed files\n\n${bundle.files.map(describeFile).join("\n") || "(none)"}`);
  sections.push(`# Diff\n\n${fenceCode(bundle.diff, "diff")}`);
  return `${sections.join("\n\n")}\n`;
}

/** @param {ReviewerDefinition} reviewer */
export function loadInstructions(reviewer) {
  return readFileSync(join(TOOL_ROOT, reviewer.promptFile), "utf8");
}
