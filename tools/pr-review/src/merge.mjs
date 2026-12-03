import { createHash } from "node:crypto";

const SEVERITIES = ["critical", "warning", "suggestion"];
const MAX_TITLE = 80;
const MAX_BODY = 600;

/**
 * @typedef {object} Finding
 * @property {"critical" | "warning" | "suggestion"} severity
 * @property {string} file
 * @property {number | null} line
 * @property {string} title
 * @property {string} body
 * @property {string} reviewer
 * @property {string} fingerprint
 */

/** @param {string} text @param {number} max */
function clip(text, max) {
  return text.length <= max ? text : `${text.slice(0, max - 1).trimEnd()}…`;
}

/**
 * @param {string} file
 * @param {number | null} line
 * @param {string} title
 */
export function fingerprint(file, line, title) {
  return createHash("sha1").update(`${file}|${line ?? ""}|${title}`).digest("hex");
}

/**
 * @param {unknown} raw
 * @param {string} reviewer
 * @param {Set<string>} diffPaths
 * @returns {Finding[]}
 */
export function normalizeFindings(raw, reviewer, diffPaths) {
  if (!Array.isArray(raw)) return [];
  const findings = [];
  for (const item of raw) {
    if (!item || typeof item !== "object") continue;
    const { severity, file, line, title, body } = /** @type {Record<string, unknown>} */ (item);
    if (!SEVERITIES.includes(/** @type {string} */ (severity))) continue;
    if (typeof file !== "string" || !diffPaths.has(file)) continue;
    if (typeof title !== "string" || !title.trim()) continue;
    const cleanLine = Number.isInteger(line) && /** @type {number} */ (line) > 0 ? /** @type {number} */ (line) : null;
    const cleanTitle = clip(title.trim(), MAX_TITLE);
    findings.push({
      severity: /** @type {Finding["severity"]} */ (severity),
      file,
      line: cleanLine,
      title: cleanTitle,
      body: clip(typeof body === "string" ? body.trim() : "", MAX_BODY),
      reviewer,
      fingerprint: fingerprint(file, cleanLine, cleanTitle),
    });
  }
  return findings;
}

/** @param {Finding[]} findings */
export function dedupeAndOrder(findings) {
  const ordered = [...findings].sort((a, b) => SEVERITIES.indexOf(a.severity) - SEVERITIES.indexOf(b.severity));
  const seen = new Set();
  return ordered.filter((f) => {
    const key = `${f.file}|${f.line ?? ""}|${f.title.toLowerCase()}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

/**
 * @param {Finding[]} findings
 * @param {string | undefined} scopeVerdict
 * @returns {"significant_concerns" | "minor_issues" | "approved_with_comments" | "approved"}
 */
export function verdictFor(findings, scopeVerdict) {
  if (findings.some((f) => f.severity === "critical")) return "significant_concerns";
  const warnings = findings.filter((f) => f.severity === "warning").length;
  if (scopeVerdict === "undescribed" || warnings >= 3) return "minor_issues";
  return findings.length > 0 ? "approved_with_comments" : "approved";
}

const SCOPE_VERDICTS = ["none", "described", "undescribed"];
const EFFECTS = ["extends", "changes", "contradicts", "removes"];

/**
 * @param {any} raw
 * @returns {{ scope_verdict: string, impact_statement: string, affected_statements: {id: string, effect: string, explanation: string}[], new_scope: string[] } | null}
 */
export function normalizeProductFit(raw) {
  if (!raw || typeof raw !== "object" || !SCOPE_VERDICTS.includes(raw.scope_verdict)) return null;
  const strings = (list) => (Array.isArray(list) ? list.filter((s) => typeof s === "string" && s.trim()) : []);
  return {
    scope_verdict: raw.scope_verdict,
    impact_statement: typeof raw.impact_statement === "string" ? raw.impact_statement.trim() : "",
    affected_statements: (Array.isArray(raw.affected_statements) ? raw.affected_statements : [])
      .filter((s) => s && typeof s.id === "string" && EFFECTS.includes(s.effect))
      .map((s) => ({ id: s.id, effect: s.effect, explanation: String(s.explanation ?? "") })),
    new_scope: strings(raw.new_scope),
  };
}
