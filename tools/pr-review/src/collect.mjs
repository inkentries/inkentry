import { execFileSync } from "node:child_process";
import { filterDiff, parseUnifiedDiff, renderDiff } from "./diff.mjs";

/**
 * @param {string[]} args
 * @param {string} cwd
 */
export function git(args, cwd) {
  return execFileSync("git", ["-c", "core.quotePath=false", ...args], {
    cwd,
    encoding: "utf8",
    maxBuffer: 512 * 1024 * 1024,
    stdio: ["ignore", "pipe", "pipe"],
  });
}

/** @param {string} text */
export function parseNameStatus(text) {
  /** @type {Map<string, string>} */
  const statuses = new Map();
  for (const line of text.split("\n")) {
    const [status, path] = line.split("\t");
    if (status && path) statuses.set(path, status[0]);
  }
  return statuses;
}

/** @param {string} text */
export function parseNumstat(text) {
  /** @type {Map<string, { additions: number, deletions: number }>} */
  const stats = new Map();
  for (const line of text.split("\n")) {
    const [added, deleted, path] = line.split("\t");
    if (!path) continue;
    stats.set(path, { additions: Number(added) || 0, deletions: Number(deleted) || 0 });
  }
  return stats;
}

/** @param {string} text */
export function parseCommits(text) {
  return text
    .split("\x1e")
    .map((record) => record.trim())
    .filter(Boolean)
    .map((record) => {
      const [sha, subject, body] = record.split("\x1f");
      return { sha, subject, body: (body ?? "").trim() };
    });
}

/**
 * @param {{ base: string, head: string, cwd: string, excludes: string[] }} options
 */
export function collectGit({ base, head, cwd, excludes }) {
  const mergeBase = git(["merge-base", base, head], cwd).trim();
  const headSha = git(["rev-parse", head], cwd).trim();
  const range = [mergeBase, headSha];
  const diffArgs = ["--no-renames", "--no-color", "-U3"];
  const rawDiff = git(["diff", ...diffArgs, ...range], cwd);
  const statuses = parseNameStatus(git(["diff", "--no-renames", "--name-status", ...range], cwd));
  const stats = parseNumstat(git(["diff", "--no-renames", "--numstat", ...range], cwd));
  const commits = parseCommits(
    git(["log", "--reverse", "--format=%H%x1f%s%x1f%b%x1e", `${mergeBase}..${headSha}`], cwd),
  );

  const parsed = parseUnifiedDiff(rawDiff);
  const { kept, excluded } = filterDiff(parsed, excludes);
  const excludedPaths = new Map(excluded.map((e) => [e.path, e.reason]));
  const files = [...statuses.keys()].sort().map((path) => ({
    path,
    status: statuses.get(path),
    additions: stats.get(path)?.additions ?? 0,
    deletions: stats.get(path)?.deletions ?? 0,
    excluded: excludedPaths.get(path) ?? null,
  }));

  return {
    mergeBase,
    headSha,
    commits,
    files,
    kept,
    excluded,
    diff: renderDiff(kept),
  };
}

/** @param {string} cwd */
export function repoRoot(cwd) {
  return git(["rev-parse", "--show-toplevel"], cwd).trim();
}

/** @param {string} cwd */
export function repoSlug(cwd) {
  if (process.env.GITHUB_REPOSITORY) return process.env.GITHUB_REPOSITORY;
  try {
    const url = git(["remote", "get-url", "origin"], cwd).trim();
    const match = /github\.com[:/]([^/]+\/[^/]+?)(?:\.git)?$/.exec(url);
    return match ? match[1] : null;
  } catch {
    return null;
  }
}
