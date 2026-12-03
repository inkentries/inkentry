# pr-review

Advisory pull request review for this repository. Two reviewers run on a PR:

- **product-fit** judges the change against `PRODUCT.md` statement IDs and checks that the PR text describes it.
- **code-quality** judges the diff against `STYLE.md`.

The result is one sticky summary comment plus inline comments. It never blocks a merge. Every run writes `review-run.json` with tokens, cost and latency per reviewer, so reviewers can be benchmarked and costed.

Plain ESM JavaScript, Node 20 or newer, no build step. Only `src/opencode.mjs` imports the SDK; every other module is pure.

## Run locally

```sh
npm ci --prefix tools/pr-review
export DEEPSEEK_API_KEY=...

# Review the current branch against origin/main
node tools/pr-review/src/cli.mjs

# Collect, classify, build prompts and count tokens; no model calls, costs nothing
node tools/pr-review/src/cli.mjs --dry-run

# Review with a PR's title, body and comments (needs GITHUB_TOKEN or an authenticated `gh`)
node tools/pr-review/src/cli.mjs --pr 442 --base <sha> --head <sha>
```

Flags: `--base`, `--head`, `--pr <n>`, `--tier auto|simple|full`, `--reviewers a,b`, `--github`, `--out <dir>`, `--dry-run`. Output lands in `.pr-review/<run-id>/` (gitignored): `diff.patch`, `files.json`, `commits.md`, `pr.md`, `prompt-<reviewer>.md` (the exact prompt sent), `review-run.json`, `summary.md`.

Without `--pr` there is no PR text, and reviewers judge against commit messages.

The pinned `opencode` binary from `node_modules/.bin` is always used, not a global install.

## Tiers

`classify.mjs` is deterministic. No changed paths: skip. Only documentation paths (`docsGlobs` in `config.json`): `simple`, which runs product-fit. Anything else: `full`, which runs both reviewers. Excluded paths (lockfiles, generated spec, fuzz corpus, binaries) are dropped from the diff and listed as not reviewed.

## CI

`.github/workflows/pr-review.yml` runs on same-repository, non-draft PRs and on manual dispatch with a PR number. It needs the `DEEPSEEK_API_KEY` secret and skips with a notice when it is absent. The run record is uploaded as an artifact.

`node --test tools/pr-review/test/*.test.mjs` runs the unit tests with no install and no network.

## Benchmarking

`bench/cases.json` lists merged PRs: `{ "pr": 442, "note": "...", "expect": { "tier": "full", "scope_verdict": "described" } }`.

```sh
node tools/pr-review/src/cli.mjs bench --cases tools/pr-review/bench/cases.json
```

Each case is reviewed from its merge commit (first parent to second parent, or the parent for a squash) without posting, and appended to `bench/results/<timestamp>.jsonl` (gitignored). `--dry-run` passes through.

## Cost notes

- Model: `deepseek/deepseek-flash` through opencode's built-in `deepseek` provider. The model the API reports is recorded per reviewer.
- Input estimate is bytes / 3 plus `overheadTokens` from `config.json`; it is recorded next to the actual input tokens so it can be calibrated. A reviewer whose estimate plus `outputReserveTokens` exceeds `contextLimit` is skipped.
- Reported input tokens exclude cache reads, which are listed separately. Cost and tokens are summed over every model step, tool calls included.
- opencode is started with sharing, auto-update, snapshots, LSP and formatters off, and `OPENCODE_DISABLE_CLAUDE_CODE` / `OPENCODE_DISABLE_EXTERNAL_SKILLS` set, so a reviewer sees only the context this tool builds. The repository's `CLAUDE.md` is not loaded (opencode prefers `AGENTS.md`, which is tiny here).
- Agents may read, grep, glob and list the repository. Everything else, the shell included, is denied.
- Each reviewer has its own step budget (`maxSteps` in `config.json`). A reviewer that spends it without returning its structured answer is asked once more, in the same session and with its tools removed, to answer from what it has read. The retry reuses the cached context, so it costs little.
- The bench checks each case's head out into a detached worktree under `.pr-review/bench-trees/`, so agents read the code as it was in that PR. A local `review` reads from the working tree, so check out `--head` first when it is not `HEAD`.
