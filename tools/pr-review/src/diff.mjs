import { matchesAny } from "./glob.mjs";

/**
 * @typedef {object} FileDiff
 * @property {string} path path in the new tree (old path for deletions)
 * @property {boolean} binary
 * @property {boolean} deleted
 * @property {string} text the file's section of the unified diff
 * @property {Set<number>} commentableLines new-file lines a RIGHT-side review comment can attach to
 */

const HUNK_HEADER = /^@@ -\d+(?:,\d+)? \+(\d+)(?:,\d+)? @@/;

/** @param {string[]} lines */
function pathFromHeader(lines) {
  const renamed = lines.find((l) => l.startsWith("rename to "));
  if (renamed) return renamed.slice("rename to ".length);
  const added = lines.find((l) => l.startsWith("+++ b/"));
  if (added) return added.slice("+++ b/".length);
  const removed = lines.find((l) => l.startsWith("--- a/"));
  if (removed) return removed.slice("--- a/".length);
  const rest = lines[0].slice("diff --git ".length);
  const side = (rest.length - " b/".length - "a/".length) / 2;
  return Number.isInteger(side) ? rest.slice(2, 2 + side) : rest.split(" b/").pop() ?? rest;
}

/** @param {string[]} lines */
function commentableLinesOf(lines) {
  const commentable = new Set();
  let newLine = 0;
  let inHunk = false;
  for (const line of lines) {
    const header = HUNK_HEADER.exec(line);
    if (header) {
      newLine = Number(header[1]);
      inHunk = true;
    } else if (!inHunk || line === "" || line.startsWith("\\") || line.startsWith("-")) {
      continue;
    } else {
      commentable.add(newLine);
      newLine += 1;
    }
  }
  return commentable;
}

/**
 * @param {string} diffText
 * @returns {FileDiff[]}
 */
export function parseUnifiedDiff(diffText) {
  const sections = diffText.split(/^(?=diff --git )/m).filter((s) => s.startsWith("diff --git "));
  return sections.map((text) => {
    const lines = text.split("\n");
    return {
      path: pathFromHeader(lines),
      binary: lines.some((l) => l.startsWith("Binary files ") || l === "GIT binary patch"),
      deleted: lines.some((l) => l.startsWith("deleted file mode")),
      text,
      commentableLines: commentableLinesOf(lines),
    };
  });
}

/**
 * @param {FileDiff[]} files
 * @param {string[]} excludeGlobs
 * @returns {{ kept: FileDiff[], excluded: { path: string, reason: string }[] }}
 */
export function filterDiff(files, excludeGlobs) {
  const kept = [];
  const excluded = [];
  for (const file of files) {
    if (file.binary) excluded.push({ path: file.path, reason: "binary" });
    else if (matchesAny(file.path, excludeGlobs)) excluded.push({ path: file.path, reason: "excluded by config" });
    else kept.push(file);
  }
  return { kept, excluded };
}

/** @param {FileDiff[]} files */
export function renderDiff(files) {
  return files.map((f) => (f.text.endsWith("\n") ? f.text : `${f.text}\n`)).join("");
}
