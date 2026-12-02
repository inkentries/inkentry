# CLAUDE.md — inkentry

Developer guide for AI agents (and humans) working on this codebase.

---

## Agent workflow — use inkentry on this codebase

This project is indexed with inkentry. Use it — don't just use Read/Grep/Glob.

**At the start of every session:**
```bash
inkentry context                                   # pull prior decisions, handoffs, questions, requirements (compact by default; --budget <N> caps output tokens)
inkentry index .                                   # bring the index up to date (idempotent, blake3-gated; only if indexed)
```

**Before reading any file, search first:**
```bash
inkentry search "<topic>"                           # unified search over code + memory (best available)
inkentry search "<symbol>" --graph                  # a symbol's chunk plus its 1-hop call-graph neighbours
inkentry search "<topic>" --only-text               # full-text only (no embedding, no server needed)
inkentry plumbing graph-edges --symbol <symbol>     # exact call-graph edges as JSONL (for scripts/agents)
```

inkentry retrieves context — you synthesise the answer.

**Store decisions as you make them** — don't wait until the end:
```bash
inkentry memory add --kind decision --title "..." --body "why, what alternatives, what breaks"
inkentry memory add --kind requirement --title "..." --body "..."   # when user states a constraint
inkentry memory add --kind note --title "..."                       # surprising/non-obvious facts
```

**At the end of every session:**
```bash
inkentry memory add --kind handoff --title "Handoff: <summary>" --body "what's done, what's next, open questions"
# Optional: re-index if you've indexed the project
inkentry index .
```

Full reference: `docs/agent-guide.md`, and the agent skill at https://github.com/inkentries/agent-plugin.

---

## What This Project Is

`inkentry` is a Rust CLI and context retrieval engine for AI agents.

**Built-in (no inference server or cloud dependency):** git-notes memory, full-text search, code graph (AST + call edges), tree-sitter chunking. `search` requires an index: an uninitialised directory funnels to `inkentry init`. Once `init` has parsed the tree, full-text search is available immediately (over both code and memory) while semantic ranking builds in the background; the call graph is surfaced through `search --graph` and `inkentry plumbing graph-edges`.

**Semantic search via inkentry-server:** from v0.9.0 the default UX runs a local `inkentry-server` (auto-bound on `127.0.0.1`). The server bundles an embedder (codefuse-ai/F2LLM-v2-330M, 896-dim, llama.cpp engine; Metal on macOS, Vulkan on Windows/Linux, CPU elsewhere) — no external embedding endpoint required. Semantic search and `inkentry harvest` route through the server's inference endpoints (`harvest` is the only feature that needs an LLM at all; chunk summaries are composed offline with no model); the CLI talks to it via `server_client.rs`. Manage the daemon with `inkentry server start|stop|status|logs`. This **auto-discovered loopback server is an inference backend only** — it embeds queries and runs LLM calls, but it is **never** a memory store. A project's memory always lives in its local `memory.db`; the loopback server holds no authoritative memory.

**Optional: team memory server** (`server_url` *explicitly* set in config, pointing at a shared instance): share memory (decisions, requirements) across a team. Setting an explicit `server_url`, or setting `cloud = true` to opt into the hosted inkentry cloud instead (mutually exclusive with `server_url`; resolves to the fixed cloud URL internally, ADR-095), is the **only** way memory moves off the local `memory.db`, and how it moves is governed by the `mode` config (see `SyncMode` in `sync_mode.rs`): the default `local_first` keeps reads and writes in the local store with the server as a converging replica; `mode = "cloud_first"` relocates the store of record to the shared server, and reads/writes fail loudly when it is unreachable (no silent local fallback). `cloud = true` does not imply `cloud_first`: like `server_url` it defaults to `local_first`, and `cloud_first` is an explicit opt-in. Each developer's code stays local. (Note the distinction: an auto-discovered loopback server provides inference and never owns memory; an explicit team `server_url` does own memory. They must not be conflated.) `project_id` is sent to the server exactly as configured, slug or UUID: both a self-hosted inkentry-server and the hosted cloud API accept either, so there is no resolution step and nothing is cached (see ADR-005).

You search with inkentry, then reason over the results yourself.

---

## Workspace Structure

This is a Cargo workspace with five crates:

```
Cargo.toml                    — workspace root; [workspace.dependencies] for shared versions

crates/
  inkentry-core/               — library: storage, embeddings, search, config, registry
  inkentry-index/              — library: the code indexer (parsers, tree-sitter grammars,
                                 chunker, graph edges, document readers); depends on
                                 inkentry-core. inkentry-server does not depend on it
  inkentry-cli/                — `inkentry` binary; depends on inkentry-core + inkentry-index
  inkentry-embed/              — library: F2LLM-v2-330M embedder (llama.cpp); owns the
                                 EmbeddingBackend trait. A leaf crate — inkentry-core
                                 depends on it, not the other way round
  inkentry-server/             — `inkentry-server` binary + lib; depends on inkentry-core + inkentry-embed
```

## Module Map

### inkentry-core (`crates/inkentry-core/src/`)

```
lib.rs           — crate root; re-exports public modules
error.rs         — InkentryError enum
config/
  mod.rs         — Config struct; load from ~/.config/inkentry/config.toml
  caller.rs      — ADR-098 D5/D6: CallerDeclaration (Trigger, ActorKind), read once
                   from INKENTRY_TRIGGER/ACTOR/SESSION_REF/TOOL/MODEL at Config::load
                   into Config::caller; session_ref is hashed here, never kept raw
  sync_mode.rs   — SyncMode enum: offline / local_first / cloud_first mode selection
  project_id.rs  — project-id derivation from git remote / local fallback
  paths.rs       — config-dir + project/db discovery
  persist.rs     — config.toml read-write; legacy [auth] cleanup + migration
  predicates.rs  — URL/UUID/env predicates
  tls.rs         — custom CA trust-anchor application
  secret_store.rs — OS keychain / file secret-store backend
  server_keys.rs — per-origin server-key map + bearer_for() resolution (ADR-071);
                   cloud kind is keyed on the auth token's own issuing origin,
                   not an env-derived cloud origin (ADR-095)
  org_tokens.rs  — per-organization WorkOS session cache (ADR-074): one secret-store
                   entry keyed by org id, with an `active` pointer; the migration
                   target for the retired plaintext [auth] table
  llm_key.rs     — LLM endpoint credential: INKENTRY_LLM_KEY / secret-store resolution,
                   plus the INKENTRY_LLM_URL / INKENTRY_LLM_MODEL variable names. Deliberately
                   not a Config field and never read by Config::load; only the daemon-spawn
                   path resolves it
utils/
  mod.rs         — strip_ansi(), misc helpers
  dates.rs       — date parsing helpers
registry.rs      — global project registry (~/.config/inkentry/registry.db)
secrets.rs       — contains_secret(): regex scanner, drops credential chunks and refuses
                   secret-bearing memory input
reachability.rs  — remembers that a connect to an origin just failed, so the several
                   subsystems one command points at the same absent server do not each
                   spend a full connect timeout rediscovering it. This is what makes a
                   cloud_first command against an unreachable server fail in seconds

conventions/
  mod.rs         — ConventionRecord type; re-exports ConventionExtractor
  extractor.rs   — ConventionExtractor: heuristic AST pass over stored chunks
  rules/
    mod.rs       — per-language rule dispatch
    generic.rs   — language-agnostic convention rules
    rust.rs      — Rust-specific convention rules
    typescript.rs — TypeScript-specific convention rules

embeddings/
  mod.rs         — EmbeddingBackend trait, vec_to_blob/blob_to_vec helpers

metrics/
  mod.rs         — ADR-098 snapshot facade: Header/Snapshot types, build_snapshot
                   (full `inkentry metrics snapshot`) and build_status_summary (the
                   cheap subset `inkentry status` prints). State + events sources;
                   no eval (the CLI never runs one, D7)
  git.rs         — plain commit-history facts for a window: HEAD's sha/commit
                   time, and commits reachable from it with (for the full
                   snapshot) their `git log --numstat` line counts, or (for
                   status's cheaper path) just their shas
  state.rs       — the rec.*/cmp.* metric computations themselves, against a
                   MemoryStore and the git facts above
  events.rs      — the use.*/auto.* metric computations (D3) over EventRow rows
                   from the local `events` table (D5): session grouping,
                   automation rates, per-command call counts, latency/token
                   medians, `use.reconcile_outcomes`

storage/
  mod.rs         — re-exports Database
  db.rs          — Database struct; open/migrate; connection setup; SUMMARY_SCHEME
  files.rs       — file record CRUD (insert, lookup, delete)
  chunks.rs      — chunk CRUD (insert, fetch, delete by file)
  conventions.rs — conventions table CRUD (no dependency on conventions/)
  search.rs      — KNN search queries against sqlite-vec
  graph.rs       — graph_edges CRUD; Edge / EdgeKind, the rows edge extraction writes
  embed_scope.rs — is_text_only_row: which chunks skip embedding and stay
                   full-text only (tests, in-file Rust test code, changelogs,
                   JSON, unnamed code windows; ADR-104)
  specs.rs       — spec record CRUD
  stats.rs       — aggregate statistics queries
  note_record.rs — NoteRecord struct (memory entry)
  origin.rs      — Origin (ADR-098 D6): who/what produced an entry (actor_kind,
                   tool, model), not part of entity_id. from_caller derives it from
                   Config::caller; harvest() is the only way actor_kind = harvest
  entity_id.rs   — entity_id: the content-addressed identity a memory entry carries
                   across the local store, refs/notes/inkentry and a server. A pure
                   function of (kind, title, body), so two machines recording the
                   same decision land on the same id (ADR-068; the handle users
                   quote is a prefix of it, ADR-093)
  git_notes/
    mod.rs         — GitNotesBackend struct + helpers; append_to_git_notes free
                     function; append_anchor_record/commit_patch_id/is_ancestor/
                     commits_reachable_from_any_ref/resolve_source_ref (ADR-099 D3/D3a)
    backend_impl.rs — MemoryBackend trait impl for GitNotesBackend
    fold.rs        — collapses the per-machine copies of one entity that the
                     append-only notes ref accumulates into a single entry;
                     the fold rules converge under any merge order (ADR-068).
                     all_anchor_commits/anchors_for_entity/resolve_source_ref
                     read `op: "anchor"` records (ADR-099 D3) separately from
                     the ordinary write-time attachment fold_group resolves
  memory/
    mod.rs       — NoteStore: memory entries CRUD + list_filtered
    edges.rs     — memory relationship edges CRUD
    import.rs    — writes entries and carried edges that arrived from a portable
                   dump, keeping their identity, creation time and provenance
                   verbatim rather than minting new ones
    notes.rs     — note insert/fetch/delete; hydrates `note_tags`/`note_files`
                   onto every returned `Note`
    migrate.rs   — the forward migration ladder (steps 12..MEMORY_SCHEMA_VERSION)
    tags.rs      — normalize_tag: tag normalisation (ADR-101 D2), the one
                   choke point every write path funnels a raw tag through
    file_links.rs — resolve_file_link: linked-file path normalisation + git/disk
                   state resolution (ADR-101 D3)
    search.rs    — memory FTS + semantic search; MEMORY_MAX_QA_DISTANCE (ADR-083) and
                   MEMORY_DUPLICATE_DISTANCE (ADR-100 D1) relevance/duplicate floors;
                   classify_candidates + MemoryStore::find_candidates, the shared
                   pre-write banding `memory add`, `harvest` and inkentry-server call (D5)
    events.rs    — ADR-098 D5: the local `events` table. record_event_at is the
                   one best-effort, short-busy-timeout write path every recording
                   call site funnels through; events_in_window/
                   events_command_counts_since/clear_events back the metrics
                   events source, status's 7-day usage summary, and `metrics clear`;
                   ReconcileMode/ResolutionKind name the `reconcile`/`resolution`
                   columns a `memory add` row carries
    anchors.rs   — ADR-099 D1/D3a: `pending_anchors` CRUD (record/claim/list/
                   reassign) and the `patch_id_cache` seen-set; both local
                   working state, never carried by the git-notes carrier
    tests.rs     — integration tests for NoteStore
  backend.rs     — StorageBackend trait (local vs remote); Resolution + AddOutcome and
                   MemoryBackend::add_with_reconcile (ADR-100 D2/D4) — every backend but
                   RemoteMemoryBackend just passes through to `add`, since the local
                   sqlite path resolves D2 in the CLI layer before it ever calls `add`
  remote/
    mod.rs         — RemoteMemoryBackend struct + URL helpers + MemoryBackend impl
    session.rs     — Bearer + SessionRefresher: the CLI installs a refresher at
                     startup so a remote memory backend rotates an expired cloud
                     session before its first request, and once more after a 401
                     (core cannot reach WorkOS itself). Self-hosted keys pass through
    wire_types.rs  — HTTP request/response structs (AddNoteRequest, NoteResponse, etc.)
    tests.rs       — #[cfg(test)] tests for URL encoding and search wire format

search/
  mod.rs         — SearchResult struct; RRF_K, the reciprocal-rank-fusion
                   constant shared by memory's hybrid fusion and the
                   cross-corpus code+memory fusion (ADR-081). Code's hybrid
                   fusion combines normalised scores (storage/search.rs)
  lexical.rs     — identifier splitting (camelCase/snake_case) and the code
                   FTS5 query builder, shared by indexing and search (ADR-103)
  tokens.rs      — token-budget helpers

migrations/  (crates/inkentry-core/migrations/)
  index_001_initial.sql  — index.db at schema version 17, frozen; a fresh index
                           is created from it and climbs the registry in
                           storage/index_migrate.rs (see storage/db.rs)
  index_018.sql          — step 18 (ADR-097): graph_edges.target_file
  index_019.sql          — step 19 (ADR-103): code full-text index rebuilt for
                           retrieval: stemmed, contentless, over name/path/
                           docstring/summary/content plus identifier sub-words
  index_020.sql          — step 20 (ADR-104): chunks.text_only, the chunks the
                           embed queue skips
  memory_001_initial.sql — memory.db at schema version 11, frozen; a fresh
                           store is created from it and climbs the ladder
  memory_012.sql, memory_012_drop_legacy_columns.sql — step 12 (ADR-101):
                           tags and linked files into rows
  memory_013.sql — step 13 (ADR-098 D5/D6): the `events` table and the
                           nullable notes.origin_actor_kind/origin_tool/origin_model
                           columns; both pure additions, no data pass
  memory_014.sql — step 14 (ADR-099 D1): `pending_anchors` (a `memory add`
                           write's worktree/HEAD, until a commit claims it)
                           and `patch_id_cache` (D3a's seen-set); both local
                           working state, never carried or synced
  memory_015.sql — step 15: nullable `events.reconcile`/`events.resolution`
                           columns (what `memory add` did about its neighbours);
                           pure additions, no data pass
```

### inkentry-index (`crates/inkentry-index/src/`)

```
lib.rs         — crate root; re-exports Chunk, ChunkKind, SourceParser
error.rs       — IndexError enum
chunker.rs     — Chunk / ChunkKind structs; sliding_window fallback
docparser.rs   — document-level parsing helpers
filter.rs      — index-time file filter: generated, vendored, minified and
                 machine-data files, plus the `[index]` config excludes
mmr.rs         — maximal-marginal-relevance selection for title-less chunks (tier 3)
pagerank.rs    — PageRank over the code graph
pdf.rs         — PDF text extraction
summariser.rs  — deterministic structural chunk summaries (no model, no key, no network)
graph/
  mod.rs       — EdgeExtractor: walks the tree, resolves and dedups edges
  edges.rs     — per-language import/call/extends edge helpers
  builtins.rs  — built-in symbol skip-list
  locals.rs    — intra-file binding of a call's callee (same-file definition,
                 shadowing parameter/local, import alias) → target_file
  aliases.rs   — the imported name behind a renaming import, per grammar
  initialisers.rs — whether a binding's initialiser is a function, lambda
                 or class expression (what lets a file-level binding claim
                 its file)
  visibility.rs — where a callable is reachable by its bare name (file,
                 enclosing function, or same type body with an implicit
                 receiver)
  receivers.rs — which receivers a file can place: its type's own,
                 unrebound self-reference, or a qualifier naming one of its
                 file-scope types or its own module; and the type a call or
                 method is in
  queries.rs   — compiles the vendored locals queries once per language
  queries/     — vendored upstream locals.scm files (provenance in README.md)
parser/
  mod.rs       — SourceParser; detect_language; SUPPORTED_LANGUAGES; fill_gaps
  ruby_body.rs — cuts a large Ruby class's body into runs of one kind of
                 declaration (associations, scopes, validations, ...)
  text.rs      — plain-text / sliding-window parser
  ts_walker.rs — tree-sitter AST walker
```

### inkentry-cli (`crates/inkentry-cli/src/`)

```
main.rs          — entry point: parse CLI, dispatch to commands
notice.rs        — the one sink for informational stderr notices (enotice!), and the
                   single place `search --quiet` is honoured. Errors and the
                   multi-user server warning deliberately do not route through it,
                   so `--quiet` can never hide either
capability/      — Tier 0/1 capability detection (server reachable probe, cached per-process)
  mod.rs         — module doc + re-exports
  state.rs       — Capabilities / EmbedderState / ServerLimits: data parsed from `/v1/health`
  tier.rs        — the Tier enum itself
  probe.rs       — loopback auto-discovery, explicit server_url health probing, the Tier cache
  diagnostics.rs — probe-failure classification + TLS error rendering
  guard.rs       — require_tier1 / require_explicit_server_url: feature-gating checks
  llm_route.rs:    LlmRoute + resolve_llm_route: where LLM calls go (local tier /
                   explicit server_url / nowhere-with-a-reason). Separate from embed
                   routing; never consults Config::resolve_inference_url
  llm_message.rs:  no_llm_message: the user-facing text over (NoLlmReason x LlmFeature),
                   used by harvest, the only LLM-backed feature
server_client.rs:  ServerInferenceClient, the single HTTP client for inkentry-server's
                   inference endpoints; callers use its methods directly, with no trait
                   adapter. Embedding and LLM can resolve to different base URLs, so a
                   caller needing both builds two clients

cli/
  mod.rs         — clap structs (Cli, Command, *Args)
  cmd/
    mod.rs       — re-exports one pub fn per subcommand
    auth.rs      — `inkentry auth set-key/list-servers` handlers (ADR-071); `--llm` stores
                   the LLM endpoint credential. `remove-key` removes any stored
                   credential: one origin, all of them, or the LLM key (ADR-090)
    auth_api.rs  — HTTP client for the WorkOS device-authorization grant. The CLI
                   talks to WorkOS directly as a public client (client_id, no
                   secret); auth no longer proxies through cloud-api
    login.rs     — `inkentry login`: runs the device grant and persists the session
    logout.rs    — `inkentry logout`: clears every cached org session, or one with
                   `--org`. Never removes self-hosted server keys as a side effect
                   (ADR-071 D3) — that is `inkentry auth remove-key`
    org.rs       — `inkentry org list/switch`: re-scopes the session to another
                   cached organisation without a new device login
    context.rs   — `inkentry context` handler (agent session entry point)
    daemon_llm.rs — LlmSpawn: resolves the spawned daemon's LLM url/model/credential and
                   splits them across argv (url, model) and the child environment (all
                   three, pinned so nothing is left to inheritance)
    events.rs    — ADR-098 D5: `record()`, the one call every recording command
                   (search, context, memory add/supersede/list/show, harvest, sync)
                   funnels through. Gates on a local sqlite store existing and not
                   being remote-primary; builds EventFields from Config::caller;
                   `record_memory_add` also carries the reconcile mode/resolution
    fusion.rs    — cross-corpus rank fusion + the unified code/memory result envelope (ADR-081)
    harvest.rs   — `inkentry harvest` handler (top-level; capture memory from
                   git history + session logs). Shares its implementation and
                   memory-store resolution with the deprecated `memory harvest`
    helpers.rs   — shared output / progress helpers
    hooks.rs     — `inkentry hooks` handler
    init.rs      — `inkentry init` handler
    link.rs      — `inkentry link/unlink/autoclean` handlers
    links.rs     — `inkentry links` handler
    import.rs    — `inkentry import` handler (portable dump; see docs/dump-format.md)
    metrics.rs   — `inkentry metrics snapshot`/`clear` handlers and the compact
                   sections `status` prints (state metrics, and "Use, last 7
                   days" from the events block); CLI-thin, resolves the project
                   and renders what `inkentry_core::metrics` computes (ADR-098)
    misc.rs      — `inkentry chunks` / `inkentry languages` handlers
    search.rs    — `inkentry search` handler (unified code+memory, RRF fusion, corpus filters)
    server.rs    — `inkentry server start/stop/status/logs` daemon management
    status.rs    — `inkentry status` handler
    ui.rs        — TUI helpers (private)
    index/
      mod.rs         — `inkentry index` entry point
      background_log.rs — the lifecycle lines the detached continuation child writes
                        to index-background.log: a start line with the pid, throttled
                        batch progress, and a finish line or the reason it stopped
                        early. Plain text with a UTC timestamp, never colour, since
                        that stderr is a file
      continuation.rs — detached-child spawn and run-lock handoff: the shared argv
                        for the two re-exec'd children, and the check that a spawned
                        child really became the run lock's new holder
      embed_phase.rs — embedding phase of indexing
      parse_phase.rs — parse/chunk phase of indexing
      graph_pass.rs  — graph edges during the parse phase: per-file extraction,
                        and the re-extraction a migrated index owes for
                        unchanged files
      phases.rs      — pre-embed (PageRank, summaries) and post-embed (tier-3 MMR,
                        conventions) phase runners, shared by the foreground path and
                        both continuation children, plus the embedder-readiness wait
      summaries.rs   — composes each chunk's structural summary during index (offline)
      worktree.rs    — git worktree handling for index
    memory/
      mod.rs          — `inkentry memory` dispatch
      add.rs          — memory add subcommand; ADR-100 D1/D2/D2a: embeds ahead of the
                        write, computes duplicate/related candidates via
                        MemoryStore::find_candidates, and blocks (exit 3, EXIT_RECONCILE_
                        CANDIDATES) on an unresolved duplicate-band one under --reconcile
                        or [memory] reconcile = "block" — local sqlite path only; the
                        remote path reconciles server-side via add_with_reconcile
      anchor.rs       — ADR-099: `memory anchor` (D2 claim rule + the D4 escape
                        hatches), and `reconcile_anchors` (D3a, called from
                        `inkentry index`). Plumbing: always exits 0, never
                        prints, so a hook can never fail a commit over it
      archive.rs      — memory archive subcommand
      failures.rs     — `inkentry memory failures` handler
      graph_cmd.rs    — memory graph subcommand
      harvest.rs      — deprecated `memory harvest` alias + shared harvest
                        implementation (harvest_clients), reused by the top-level
                        `inkentry harvest`
      harvest_claude.rs — harvest from ~/.claude/history.jsonl (Claude Code sessions)
      corpus.rs       — memory-corpus retrieval for unified search (the folded-in
                        former `memory search`: hybrid/FTS + expand-graph + cross-project)
      list.rs         — memory list subcommand
      outbox.rs       — entries saved before their search vector arrived; `memory
                        reindex` and the next `sync` drain it
      reconcile.rs    — memory reconcile subcommand (import from server.db)
      resolve.rs      — resolves the token a user typed to the entry the backend
                        holds: the backend's own id first, then an entity-id handle
                        (ADR-093 D4). An ambiguous handle resolves nothing rather
                        than guessing, and a backend that could not read far enough
                        to know is an error, not a "no such entry"
      show.rs         — memory show subcommand
      supersede.rs    — memory supersede subcommand
      tags.rs         — `inkentry memory tags`: tag vocabulary + counts (ADR-101)
      timeline.rs     — memory timeline subcommand
    plumbing/
      mod.rs               — PlumbingArgs/PlumbingCommand; dispatch; exit-2 on error
      cat_chunks.rs        — emit indexed chunks for a file as JSONL
      embed_cmd.rs         — read stdin lines, emit embedding vectors as JSONL
      graph_edges.rs       — emit code graph edges as JSONL
      hash_file.rs         — blake3 hash a file; check index currency
      knn.rs               — KNN vector search, JSONL output
      ls_files.rs          — list indexed files as JSONL; exit 1 if no results
      parse_file.rs        — parse a file and emit chunks as JSONL (no DB write)
      pull.rs              — one-way server->local memory pull; JSONL report
      push.rs              — one-way local->server memory push; JSONL report
      read_memory.rs       — emit memory entries as JSONL
```

### inkentry-server (`crates/inkentry-server/src/`)

```
main.rs            — entry point: parse args, register sqlite-vec, start Axum server
lib.rs             — AppState, router, auth_middleware, AppError, ApiDoc (utoipa)
db.rs              — ServerDb: SQLite schema, memory CRUD, KNN search, embedding dim guard;
                     find_candidates (ADR-100 D1/D5, vector-only — this schema carries no
                     FTS index over notes) and add_note_with_resolutions (D2/D4, one
                     transaction) via inkentry-core's shared classify_candidates
handlers/
  mod.rs           — shared validation/rate-limit helpers, module re-exports
  health.rs        — GET /v1/health; advertises memory.reconcile (ADR-100 D4)
  projects.rs      — list_projects, project_stats
  notes.rs         — note CRUD wire types + add/list/get/search/delete/archive/supersede handlers;
                     add_note computes candidates before storing and honours reconcile/
                     resolutions (ADR-100 D1/D2/D4); no longer writes contradicts from a
                     bare similarity check
  batch.rs         — POST /memory/batch (wire parity with cloud-api)
  sync.rs          — harvested_shas, GET /memory/since, GET /memory/stream (SSE)
  index.rs         — POST /index/embed (server-side embedding, not stored)
  search.rs        — POST /search (query-embedding proxy for CLI-side KNN)
  llm.rs           — POST /llm/complete (generic streaming completion primitive)
  tests/           — #[cfg(test)] suite, split by theme; see mod.rs for the file list
    support.rs     — shared app/router builders + HTTP helpers used by every theme
    *_tests.rs     — one file per theme (notes, health, embed, search, llm, batch,
                     batch dedupe, sync, timeout, concurrency, liveness-under-embed,
                     wire shape)
repair.rs          — background fill-in for memory rows stored without a vector. A write
                     is never failed for want of an embedder; the row is stored text-only
                     and this pass embeds it later. Driven by signals (embedder ready, a
                     vectorless row stored), never a timer; runs on the Bulk lane
llm_backend.rs     — LlmBackend trait, Message struct, Token type: the seam between the
                     /llm/complete handler and ServerLlm (or a test double)
server_llm.rs      — ServerLlm: the external chat-completions HTTP shim behind `--llm-url`,
                     plus resolve_llm_key (--llm-key / --llm-key-file / INKENTRY_LLM_KEY) and
                     check_llm_transport, which refuses to start when a credential would
                     travel in the clear
embed_hub/         — Hugging Face Hub download path for the bundled embedder (gated by
                     `embed-llama`); fetches the canonical llama.cpp GGUF to disk, then
                     calls inkentry-embed's `LlamaEmbedder::load_from_path`. The only place in the
                     workspace that depends on `hf-hub`. `mod.rs` is the loader (cache + device
                     resolution); `tests.rs` its unit tests.

migrations/  (crates/inkentry-server/migrations/)
  server_001.sql — projects + server memory schema
  server_002.sql — server memory FTS
```

The embedder engine lives in the `inkentry-embed` crate (below). The
server's `embed-llama` feature enables the optional `inkentry-embed` dep (and
the server's own hf-hub download path); `llama-metal`/`llama-vulkan` add the GPU
backends. `inkentry-embed` gates the llama.cpp engine behind its own
default-on `llama` feature. `inkentry-core` depends on it with
`default-features = false` to get only the `EmbeddingBackend` trait + `MODEL_ID`
(no engine): inkentry-cli only ever calls inference over HTTP via
`server_client.rs`, never constructs a `LlamaEmbedder`, so it has no reason to
statically link the C++ engine. inkentry-server keeps `embed-llama` on, since
it's the one binary that actually constructs one.

### inkentry-embed (`crates/inkentry-embed/src/`)

```
lib.rs             - crate root; re-exports LlamaEmbedder + DIM behind the default-on
                     `llama` feature; trait + MODEL_ID stay available with
                     `default-features = false`
embedder_llama.rs  — llama.cpp embedder (F2LLM-v2-330M, 896-dim; Metal on macOS,
                     Vulkan on Windows/Linux, CPU elsewhere).
                     LlamaEmbedder::load_from_path(gguf, ...) loads a canonical llama.cpp
                     GGUF already on disk with zero network access — the crate's only load
                     entry point, and it carries no download/fetch dependency. Implements
                     this crate's own EmbeddingBackend. inkentry-server's embed_hub module (above)
                     resolves the GGUF via the Hugging Face Hub before calling it.
backend.rs         — the EmbeddingBackend trait itself (this crate owns it; inkentry-core
                     re-exports it at the historical path), plus EmbedLane
                     (Interactive / Bulk). The two lanes hold separate admission slots
                     and separate warm contexts, so an interactive embed is never shed
                     nor left queued behind a bulk index batch (ADR-096)
examples/          — embed_bench (synthetic sequence-length sweep) and embed_throughput
                     (chunks/s over a JSONL corpus of real embedding texts; --dump/--compare
                     check that vectors are unchanged)
vector.rs          — L2 normalisation for the embedder's output vectors
error.rs           — EmbedError: the engine's failure kinds, kept distinct from a bare
                     anyhow::Error so the server's handlers can match on the kind
                     instead of string-matching a message
```

---

## Inference Backend

All AI inference goes through **inkentry-server**. The CLI calls the server via
`ServerInferenceClient` in `crates/inkentry-cli/src/server_client.rs`: the only
place in inkentry-cli that issues AI inference requests. Its `llm_complete`,
`embed_text` and `search_query` methods are called directly — there is no trait
adapter on the CLI side, and no `ServerLlmAdapter`, `ServerEmbedAdapter`,
`ServerLlmClient` or `ServerEmbedClient`. Those names survive only in the
blocklist `capability/llm_message.rs` asserts no user-facing message leaks.
The one `LlmBackend` implementation is `ServerLlm`, server-side.

`EmbeddingBackend` is defined in `inkentry-embed` (`backend.rs`) and re-exported
by `inkentry-core::embeddings` at its historical path. `LlmBackend` is defined in
inkentry-server (`llm_backend.rs`), alongside its one implementation. Neither
inkentry-core nor inkentry-embed ships an LLM implementation. The embedding
*engine* lives in the `inkentry-embed` crate (`LlamaEmbedder`, local-path load
only); inkentry-server's `embed_hub` module
owns the Hugging Face Hub download path that resolves the (pre-quantized)
model artifacts before handing them to it. There is no external embedder
backend: embedding always runs through the bundled native engine. The LLM
backend (with its own external HTTP shim, `--llm-url`) lives in inkentry-server
(`server_llm.rs`). The endpoint, model and credential that shim runs on are
resolved client-side by `inkentry-cli`'s `cli/cmd/daemon_llm.rs` and handed to
the spawned daemon: url and model in argv, the credential in the child
environment only, because the detached daemon must never open the keychain
itself.

`capability/` probes server availability at startup and exposes a `Tier`
enum so commands degrade gracefully when no server is configured.

**Embed routing and LLM routing are separate rules and can resolve to different
servers in one command.** Embedding uses `Config::resolve_inference_url` plus
`capability::get_inference_tier`, unchanged: under the default `local_first`
mode it prefers the local tier even when `server_url` is set. LLM inference uses
`capability::resolve_llm_route` (`capability/llm_route.rs`), which never
consults `resolve_inference_url`. Its order is: explicit offline gives nothing
and probes nothing; a local tier advertising `llm.complete` wins; a set
`llm_url` whose local server does not serve an LLM **stops** rather than falling
through to the remote (the privacy guard, which by construction does not apply
in `cloud_first`, where the inference tier already is `server_url`); otherwise an
LLM-capable `server_url`; otherwise nothing. `Capabilities.llm_complete`
(`capability/state.rs`) is the availability signal, parsed from `/v1/health`.
Keying on a coarser capability would misfire across version skew, since a server
can advertise legacy capabilities without serving `/llm/complete`. A call site
needing both concerns builds two clients: see
`cli/cmd/memory/harvest.rs::harvest_clients` for the shape. The
user-facing text for every no-LLM outcome comes from
`capability::no_llm_message`, never from an ad-hoc string at the call site.

**Inference vs. memory storage are separate concerns.** Reaching the server for inference does **not** mean memory is stored there. For an auto-discovered loopback server, memory CRUD (`add`, `list`, `search`, `timeline`, `context`, `harvest`, `read-memory`) resolves to the project's local `memory.db`; the server is used only to embed the query for `memory search`, with the vector KNN run locally against `memory.db`. Memory lives on a server **only** when an explicit team `server_url` is configured with `mode = "cloud_first"`; under the default `local_first` mode, reads and writes stay in `memory.db` and the server is a converging replica. See `docs/adr/004-unified-memory-storage.md` and the sync-mode table in `crates/inkentry-core/src/config/sync_mode.rs`.

---

## Key Design Decisions

### Chunking strategy
Tree-sitter extracts **named semantic nodes** (functions, structs, impls, etc.)
rather than naive line splits. A token-aware sliding window is the fallback
for unsupported file types and for re-windowing oversized semantic nodes:
whole lines accumulate up to `MAX_CHUNK_TOKENS` (512) with ~12.5% token
overlap between windows, and the source node's `name`/`docstring`/
`parent_scope` are copied onto every window it produces (so a re-windowed
function still embeds with its symbol name instead of `title: none`). Markdown
uses ATX heading-based chunking (each `# Heading` + body = one
`ChunkKind::Section`). In JS/TS a module-level `const`/`let`/`var` bound to a
function (`export const Picker = (props) => …`, `memo(…)`, `forwardRef(…)`) is
a named function chunk. Code outside every matched node (module-level
statements, the body of a container too large to keep whole) is windowed as
`verbatim` chunks rather than dropped (`fill_gaps` in
`inkentry-index`'s `parser/mod.rs`); a chunk's docstring counts as covering the lines
above it. The walker records each suppressed container's span
(`SuppressedScope` in `ts_walker.rs`); a stretch is cut where it crosses a
container boundary, except that a bare header (`module Billing` above `class
Invoice`) stays with the container it opens. The window holding a container's
declaration (a Python model's fields, a Ruby class's header and includes)
takes the innermost container's `name` and its own `parent_scope`, exactly as
the container's re-windowed chunk would. Windows between its members and
module-level windows stay unnamed: naming every `private` window after its
class crowded the class's methods out of queries naming it. Inside a Ruby
class, a gap is further cut into runs of one kind of declaration
(`crates/inkentry-index/src/parser/ruby_body.rs`): associations, validations, scopes,
callbacks, attributes (`enum`, `monetize`, `attribute`, …), delegations and
constants, each named `<Class> <kind>`. A statement of no known kind extends
the run before it, and a short run of none joins a neighbour. One window
holding a model's whole macro block embedded as the model in general and
ranked below full-text search for any particular declaration. Changing which
nodes become chunks, or what they are named, bumps `rules` in
`chunker_config_id`, which is what tells an existing index to re-chunk.

### Embedding input format
F2LLM-v2-330M (Qwen3 decoder, 896-dim) uses:
- **Documents:** raw text — `title: {name | "none"} [| scope: {parent_scope}] | path: {file path} [| summary: {summary}] | text: {docstring + content}` (no instruction prefix). `scope` is the enclosing container (`impl Foo`, `class Invoice`, `type T`); `summary` is a file or module chunk's structural summary.
- **Queries:** `Instruct: <instruction>\nQuery: {q}`
  - Code search: `Instruct: Given a code search query, retrieve the relevant code snippets\nQuery: {q}`
  - Memory/QA: `Instruct: Given a question, retrieve passages that answer the question\nQuery: {q}`

Document format is produced by `compose_embedding_text()` in
`crates/inkentry-index/src/chunker.rs`, shared by `Chunk::embedding_text()` at
parse time and the embed queue's reconstruction from stored rows. A change to
the shape bumps `SUMMARY_SCHEME`. Query prefixes are applied by
`handlers.rs` (server-side code search), `embed_query_vec()` in `helpers.rs`
(the CLI-side memory/QA embed), and `embed_cmd.rs` (plumbing embed --query).
Unified `search` embeds the one query under **both** prefixes — the code prefix
(server `/search`) and the QA prefix (`embed_query_vec`) — and fuses the two
per-corpus ranked lists by reciprocal rank fusion (ADR-081); the second embed is
elided when `--only-code`/`--only-memory`/`--only-text` makes it redundant.

### SQLite + sqlite-vec
No separate vector DB. The sqlite-vec extension adds a `vec0` virtual table
for KNN queries. The extension is registered via `sqlite3_auto_extension`
before any connection is opened (see `crates/inkentry-cli/src/main.rs` and
`crates/inkentry-server/src/main.rs`).

Chunk embeddings are stored as `INT8[896]` (F2LLM vectors are
L2-normalised, so int8 is lossless enough for ranking and ~4x smaller on disk);
the int8 L2 distance is rescaled back to the f32 scale by `INT8_SCALE` on read
(`storage/search.rs`). Memory-entry embeddings stay
`FLOAT[896]`.

Each store has one initial schema file and stamps `PRAGMA user_version`.
Both are frozen at the shape 1.0 and 1.1 shipped (`memory_001_initial.sql`
at 11, `index_001_initial.sql` at 17): a fresh store is created from its file
and climbs the numbered steps (`migrations/memory_0NN.sql`; the
`INDEX_MIGRATIONS` registry) to the current version, the same road an
existing store takes, so the ladder is never collapsed into an initial file
again. Below the version its own old ladder last stamped, both are
still refused or rebuilt, never converted: `memory.db` **refuses** an earlier
product's store and points at `inkentry import`, because its rows are
authored; `index.db` **rebuilds** — discarding the old file and recreating it
empty, carrying only `usage` across — because everything else in it is
derived from the source tree and `inkentry index` reproduces it. Above that
floor, both stores **migrate forward in place**: `memory.db` unconditionally,
`index.db` unless a step registered in `storage/index_migrate.rs` between the
found and target version asks to rebuild instead, for a change (a different
embedding space, a chunking change) that invalidates stored data outright
rather than one a step can fix in place — that registry entry is what
decides, never the shared ladder in `storage/migration_ladder.rs`, which
stays ignorant of rebuilding so `memory.db`, which must never rebuild, can
share it unchanged. Both constants sit above the highest version their old
ladders ever stamped, so a store from an older build reads as older rather
than as one from the future.

### Incremental indexing
Each file is hashed with blake3. On re-index, unchanged files are skipped.
Changed files: delete old chunks + embeddings, reparse, re-embed.

### What gets embedded
Not every chunk gets a vector. `storage::embed_scope::is_text_only_row` leaves
test files, changelogs, JSON and unnamed windows of code to the full-text
index alone, and so does test code the syntax marks inside a source file (Rust
`#[cfg(test)]`/`#[test]`: the walker records those spans, and a chunk inside one
carries `in_test_code` in its metadata); the flag is stored as
`chunks.text_only` when a chunk is written,
and the embed queue, tier 3 and embedding coverage in `status`/`search` all
exclude those chunks (ADR-104). On Lago that is two thirds of the tokens, and
leaving tests out of the vector side improved hybrid recall.

### Multi-project registry
`~/.config/inkentry/registry.db` tracks all indexed projects and their
dependency links. `inkentry search` automatically queries all linked project DBs
and merges results by rank. Additionally, `inkentry search` (its memory corpus),
`inkentry memory list`, and `inkentry context` surface `locked`- or
`cross-project`-tagged `decision` and `requirement` entries from linked
projects' memory stores (ADR-003). Each cross-project result is tagged with its
source project so decisions remain attributable. Pass `--local-only` to any of
these commands to query only the primary project's memory. See
`docs/memory.md#cross-project-visibility`.

### Secret scanning
`crates/inkentry-core/src/secrets.rs` runs before each chunk is stored, scanning the full
text that will be persisted and embedded (docstring + content; each composed structural summary is scanned
separately when generated, since summaries don't exist yet at store time and the
composition can lift a salient literal out of the code). Chunks matching known
credential patterns (AWS keys, PEM headers, GitHub PATs, etc.) are silently dropped — including
their docstring, so nothing lands in stored metadata either — and a warning naming only the
symbol is logged; a secret-bearing summary is replaced with an empty string instead of being
stored. **This is best-effort defense-in-depth, not a security boundary**: a finite regex list
cannot catch every credential format. The real boundary is that code never leaves the local
machine unless a team `server_url` is explicitly configured (see above); the scanner only reduces
the chance of a credential being embedded/stored (and, on that explicit-server path, transmitted)
by accident. That boundary is enforced by `crates/inkentry-cli/tests/egress_containment.rs`, which
traps every outbound connection across local-tier CLI flows (`init`, `index`, `search`, `memory`,
`plumbing graph-edges`, plumbing) and fails loudly, naming the destination, on any escape past loopback.

---

## Supported Languages

Rust, Go, Python, TypeScript, JavaScript, JSX, TSX, Java, C, C++, PHP, Ruby,
C#, Swift, Kotlin, JSON, HTML, CSS, HCL, Proto, SQL, Markdown, plain text,
Jupyter notebooks (`notebook`, `.ipynb`).

That is the set every build parses; `notebook` is in it and not behind a
feature, being a custom JSON parser rather than a tree-sitter grammar or a
binary-document reader. `SUPPORTED_LANGUAGES`
(`crates/inkentry-index/src/parser/mod.rs`) is `cfg`-gated, so the
`rich-formats` feature adds `docx`, `spreadsheet` and `pdf` to it, and
`inkentry languages` prints whichever set the running binary was built with.
`rich-formats` is a default feature of `inkentry-cli`, forwarded to
`inkentry-index`, so release binaries and
a plain `cargo build` both list all three; only a `--no-default-features`
build leaves them out.

---

## Code Comment Conventions

Default to no comment. Add one only when it earns its place.

- **Why, never what.** A comment states something the code itself cannot: a
  hidden constraint, a non-obvious invariant, the specific bug a piece of
  logic guards against, or the reason one approach was chosen over another.
  If a comment only restates the next line in English, delete it.

  ```rust
  // Bad: restates the line below
  // Insert the row into the notes table.
  self.conn.execute("INSERT INTO notes ...", params)?;

  // Good: the invariant isn't visible from the code alone
  // Losers are deleted in id order; clearing their `superseded_by` first
  // avoids a live FK reference regardless of that order.
  self.clear_superseded_by(&loser_ids)?;
  ```

- **Self-documenting code first.** If a comment exists only to explain what a
  poorly-named variable, function, or type actually holds or does, rename it
  instead and delete the comment. Reach for a comment only after naming has
  been tried.

- **No `///`/`//!` doc-comments in test code.** Doc-comment syntax exists for
  rustdoc, which is never generated for `#[cfg(test)]` modules or `#[test]`
  functions — using it there is a category error, not a style choice. Use a
  plain `//` comment if a note is genuinely needed, but prefer a descriptive
  test name and clear assertions over a comment at all.

- **Even a real comment should be terse.** State the invariant or constraint
  directly; cut the surrounding narration, the "here's why we're telling you
  this" preamble, and any restated history. A comment that takes three
  sentences to say one thing is a candidate for a one-clause rewrite, not a
  trim.

---

## Common Commands

```bash
# Build all crates
cargo build
cargo build --release

# Build specific binaries
cargo build -p inkentry-cli
cargo build -p inkentry-server

# Run the CLI
cargo run -p inkentry-cli -- index ./some/project
cargo run -p inkentry-cli -- search "how does authentication work"
cargo run -p inkentry-cli -- status
cargo run -p inkentry-cli -- status --all
cargo run -p inkentry-cli -- search <symbol> --graph
cargo run -p inkentry-cli -- plumbing graph-edges --symbol <symbol>
cargo run -p inkentry-cli -- chunks src/some/file.rs
cargo run -p inkentry-cli -- languages
cargo run -p inkentry-cli -- sync              # two-way: push local memory to server, pull teammates' entries down
cargo run -p inkentry-cli -- plumbing push     # one-way: seed the server from local memory only

# Run the server
cargo run -p inkentry-server -- --port 4655

# Verbose logging
RUST_LOG=debug cargo run -p inkentry-cli -- index .

# Tests (all crates)
cargo test

# Tests for a specific crate
cargo test -p inkentry-core
cargo test -p inkentry-index
cargo test -p inkentry-cli
cargo test -p inkentry-server

# Security audit (requires cargo-audit)
cargo audit
```

---

## Dependency Notes

- Tree-sitter grammars are dependencies of `inkentry-index` only, and come from
  **`ast-grep-language`** (a single crate, ABI-aligned to the `tree-sitter`
  core). Bump that one crate instead of many `tree-sitter-*` deps. `proto` and `sql` are the only exceptions —
  ast-grep-language doesn't ship them, so they stay on the standalone
  `tree-sitter-proto` / `tree-sitter-sequel` crates. If you bump the
  `tree-sitter` core, check that `ast-grep-language` (and the two standalone
  grammars) still resolve to the same runtime line. (The `ast-grep-core`
  structural-search engine is gone: `search` degrades to full-text, never a
  working-tree scan.)
- `sqlite-vec` is loaded at runtime via `sqlite3_auto_extension` (see
  `crates/inkentry-cli/src/main.rs` and `crates/inkentry-server/src/main.rs`).
  The extension binary is bundled by the crate — no system install needed.
- `regex` backs the secret scanner (`crates/inkentry-core/src/secrets.rs`), the
  convention rules and `inkentry-index`'s generated-file marker. The scanner's
  patterns are compiled once via `OnceLock` at the start of `inkentry index`.
- `ignore` (`inkentry-cli`'s file walk and `inkentry-index`'s file filter)
  respects `.gitignore`, `.ignore`, and global gitignore rules during
  file traversal. Sensitive file patterns (`.env*`, `*.pem`, etc.) are
  excluded unconditionally via `OverrideBuilder`.
- Shared dependency versions are declared in the workspace root `Cargo.toml`
  under `[workspace.dependencies]`. Individual crates inherit them with
  `{ workspace = true }` — bump versions there, not in each crate's `Cargo.toml`.
