import { execFile } from "node:child_process";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);

export const SUMMARY_MARKER = "<!-- inkentry-pr-review -->";
const FINGERPRINT = /pr-review:fp=([0-9a-f]{40})/g;
const API = "https://api.github.com";
const DEFAULT_BOT = "github-actions[bot]";

/**
 * @typedef {object} GithubContext
 * @property {string} repo owner/name
 * @property {string | undefined} token
 * @property {typeof fetch} [fetchImpl]
 */

/**
 * @param {GithubContext} ctx
 * @param {string} method
 * @param {string} path
 * @param {unknown} [body]
 */
async function request(ctx, method, path, body) {
  const response = await (ctx.fetchImpl ?? fetch)(path.startsWith("http") ? path : `${API}${path}`, {
    method,
    headers: {
      Accept: "application/vnd.github+json",
      Authorization: `Bearer ${ctx.token}`,
      "X-GitHub-Api-Version": "2022-11-28",
      "User-Agent": "inkentry-pr-review",
      ...(body === undefined ? {} : { "Content-Type": "application/json" }),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  if (!response.ok) {
    const detail = (await response.text()).slice(0, 500);
    throw new Error(`GitHub ${method} ${path} failed: ${response.status} ${detail}`);
  }
  return response;
}

/**
 * @param {GithubContext} ctx
 * @param {string} path
 */
async function getJson(ctx, path) {
  if (ctx.token) return (await request(ctx, "GET", path)).json();
  const { stdout } = await execFileAsync("gh", ["api", path], { maxBuffer: 64 * 1024 * 1024 });
  return JSON.parse(stdout);
}

/**
 * @param {GithubContext} ctx
 * @param {string} path
 * @returns {Promise<any[]>}
 */
async function getAll(ctx, path) {
  const separator = path.includes("?") ? "&" : "?";
  if (!ctx.token) {
    const { stdout } = await execFileAsync(
      "gh",
      ["api", "--paginate", "--slurp", `${path}${separator}per_page=100`],
      { maxBuffer: 256 * 1024 * 1024 },
    );
    return JSON.parse(stdout).flat();
  }
  const items = [];
  let next = `${API}${path}${separator}per_page=100`;
  while (next) {
    const response = await request(ctx, "GET", next);
    items.push(...(await response.json()));
    next = /<([^>]+)>;\s*rel="next"/.exec(response.headers.get("link") ?? "")?.[1] ?? "";
  }
  return items;
}

/**
 * @param {GithubContext} ctx
 * @param {number} pr
 */
export async function fetchPrContext(ctx, pr) {
  const [meta, issueComments, reviewComments] = await Promise.all([
    getJson(ctx, `/repos/${ctx.repo}/pulls/${pr}`),
    getAll(ctx, `/repos/${ctx.repo}/issues/${pr}/comments`),
    getAll(ctx, `/repos/${ctx.repo}/pulls/${pr}/comments`),
  ]);
  const ownReview = (c) => c.body.includes(SUMMARY_MARKER) || c.body.includes("pr-review:fp=");
  return {
    title: meta.title ?? "",
    body: meta.body ?? "",
    issueComments: issueComments
      .filter((c) => !ownReview(c))
      .map((c) => ({ author: c.user?.login ?? "unknown", body: c.body })),
    reviewComments: reviewComments
      .filter((c) => !ownReview(c))
      .map((c) => ({ author: c.user?.login ?? "unknown", path: c.path, line: c.line ?? null, body: c.body })),
  };
}

/** @param {GithubContext} ctx */
async function botLogin(ctx) {
  try {
    return (await getJson(ctx, "/user")).login;
  } catch {
    return process.env.PR_REVIEW_BOT_LOGIN ?? DEFAULT_BOT;
  }
}

/**
 * @param {GithubContext} ctx
 * @param {number} pr
 * @param {string} body
 */
export async function upsertSummary(ctx, pr, body) {
  const [comments, login] = await Promise.all([
    getAll(ctx, `/repos/${ctx.repo}/issues/${pr}/comments`),
    botLogin(ctx),
  ]);
  const existing = comments.find((c) => c.body.includes(SUMMARY_MARKER) && c.user?.login === login);
  if (existing) {
    await request(ctx, "PATCH", `/repos/${ctx.repo}/issues/comments/${existing.id}`, { body });
  } else {
    await request(ctx, "POST", `/repos/${ctx.repo}/issues/${pr}/comments`, { body });
  }
}

/**
 * @typedef {object} InlineComment
 * @property {string} fingerprint
 * @property {string} path
 * @property {number} line
 * @property {string} body
 */

/**
 * Posts one review; never throws. `posted` and `existing` are fingerprints that
 * now appear on the PR, `failed` carries the reason when the POST was rejected.
 *
 * @param {GithubContext} ctx
 * @param {number} pr
 * @param {string} headSha
 * @param {InlineComment[]} comments
 * @returns {Promise<{ posted: Set<string>, existing: Set<string>, failed: string | null }>}
 */
export async function postReview(ctx, pr, headSha, comments) {
  const posted = new Set();
  const existing = new Set();
  try {
    const prior = await getAll(ctx, `/repos/${ctx.repo}/pulls/${pr}/comments`);
    const known = new Set(prior.flatMap((c) => [...c.body.matchAll(FINGERPRINT)].map((m) => m[1])));
    const fresh = [];
    for (const comment of comments) {
      if (known.has(comment.fingerprint)) existing.add(comment.fingerprint);
      else fresh.push(comment);
    }
    if (fresh.length === 0) return { posted, existing, failed: null };
    await request(ctx, "POST", `/repos/${ctx.repo}/pulls/${pr}/reviews`, {
      commit_id: headSha,
      event: "COMMENT",
      body: `inkentry PR review: ${fresh.length} inline comment${fresh.length === 1 ? "" : "s"}.`,
      comments: fresh.map((c) => ({ path: c.path, line: c.line, side: "RIGHT", body: c.body })),
    });
    for (const comment of fresh) posted.add(comment.fingerprint);
    return { posted, existing, failed: null };
  } catch (error) {
    return { posted, existing, failed: error instanceof Error ? error.message : String(error) };
  }
}
