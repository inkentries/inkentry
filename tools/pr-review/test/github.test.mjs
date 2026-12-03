import { test } from "node:test";
import assert from "node:assert/strict";
import { SUMMARY_MARKER, postReview, upsertSummary } from "../src/github.mjs";

function fakeFetch(routes, calls) {
  return async (url, init) => {
    const method = init.method;
    calls.push({ method, url, body: init.body ? JSON.parse(init.body) : null });
    const handler = routes.find((r) => r.method === method && url.includes(r.match));
    if (!handler) throw new Error(`unrouted ${method} ${url}`);
    const status = handler.status ?? 200;
    return { ok: status < 400, status, headers: { get: () => null }, json: async () => handler.json, text: async () => JSON.stringify(handler.json) };
  };
}

const ctx = (routes, calls) => ({ repo: "o/r", token: "t", fetchImpl: fakeFetch(routes, calls) });

test("upsert patches the bot's own marker comment", async () => {
  const calls = [];
  await upsertSummary(
    ctx([
      { method: "GET", match: "/user", status: 403, json: {} },
      { method: "GET", match: "/issues/1/comments", json: [{ id: 5, body: SUMMARY_MARKER, user: { login: "someone" } }, { id: 6, body: SUMMARY_MARKER, user: { login: "github-actions[bot]" } }] },
      { method: "PATCH", match: "/issues/comments/6", json: {} },
    ], calls),
    1,
    "new body",
  );
  assert.equal(calls.at(-1).method, "PATCH");
  assert.match(calls.at(-1).url, /comments\/6$/);
});

test("upsert posts when no own comment exists", async () => {
  const calls = [];
  await upsertSummary(
    ctx([
      { method: "GET", match: "/user", status: 403, json: {} },
      { method: "GET", match: "/issues/1/comments", json: [] },
      { method: "POST", match: "/issues/1/comments", json: {} },
    ], calls),
    1,
    "b",
  );
  assert.equal(calls.at(-1).method, "POST");
});

test("review skips fingerprints already on the PR", async () => {
  const fp = "a".repeat(40);
  const calls = [];
  const outcome = await postReview(
    ctx([
      { method: "GET", match: "/pulls/1/comments", json: [{ body: `x <!-- pr-review:fp=${fp} -->` }] },
      { method: "POST", match: "/pulls/1/reviews", json: {} },
    ], calls),
    1,
    "sha",
    [
      { fingerprint: fp, path: "a", line: 1, body: "old" },
      { fingerprint: "b".repeat(40), path: "a", line: 2, body: "new" },
    ],
  );
  const review = calls.find((c) => c.method === "POST");
  assert.equal(review.body.comments.length, 1);
  assert.equal(review.body.event, "COMMENT");
  assert.deepEqual([...outcome.existing], [fp]);
  assert.equal(outcome.posted.size, 1);
});

test("a rejected review is reported, not thrown", async () => {
  const outcome = await postReview(
    ctx([
      { method: "GET", match: "/pulls/1/comments", json: [] },
      { method: "POST", match: "/pulls/1/reviews", status: 422, json: { message: "bad line" } },
    ], []),
    1,
    "sha",
    [{ fingerprint: "c".repeat(40), path: "a", line: 9, body: "x" }],
  );
  assert.match(outcome.failed, /422/);
  assert.equal(outcome.posted.size, 0);
});
