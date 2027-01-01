# knowledge

Hybrid retrieval library for the homelab knowledge base: ingest sources into Postgres, rank chunks with BM25 and pgvector, and fuse the two rankings into one deterministic list of cited chunks. It ends at ranked chunks; there is no answer generation.

The two services compile to one Bun executable (`dist/knowledge`) in one image. Each Deployment selects its subcommand, `ingest` or `retrieval` (see `deploy/knowledge/README.md`). The same binary also runs `personal-publish`, which extracts iMessage from a copied `chat.db`, walks the NAS corpus, and posts `/v1/ingest/version` plus `/v1/ingest/inventory`:

- **`server/ingest.ts`** (`server/ingest/`) runs the durable queue: `source_sync` jobs call `src/git/`, and `document-version` jobs call `processDocumentVersion`. `document-version` jobs come from git syncs, from `POST /v1/ingest/version`, which accepts inline content and derives the same document identity a git sync would have, or from the [personal backlog](#personal-backlog). While the worker is enabled, ingest also enqueues a GitHub `source_sync` for every registered GitHub source every 30 minutes (`KNOWLEDGE_INGEST_SYNC_INTERVAL_MS`, `0` disables). File sources have no crawler: a publisher that replaces a tree posts `POST /v1/ingest/inventory` with the current `externalIds`, and paths missing from that list are tombstoned.
- **`server/retrieval.ts`** (`server/retrieval/`) serves `POST /v1/search` using the channel queries here and RRF fusion. Without `DATABASE_URL` it falls back to an in-memory store.

Shared HTTP, auth, logging and store errors are in `src/`. The executable embeds the JavaScript dependencies; ingest also uses the image's `git` CLI.

## Run

```sh
npm test -w apps/knowledge       # compiles the executable, then runs the suites
npm run typecheck -w apps/knowledge
npm run eval -w apps/knowledge   # retrieval eval; --json, --subset, --out run.json
```

The live-database tests are skipped unless `DATABASE_URL` points at a Postgres with pgvector and pg_textsearch whose user can create databases. The `ci.yaml` workflow's `e2e` job runs them against `tests/postgres/Dockerfile` when the Knowledge Postgres suite is in scope. To match it locally:

```sh
docker build -t knowledge-pg apps/knowledge/tests/postgres   # amd64; add --platform linux/amd64 elsewhere
docker run -d --rm -p 5432:5432 -e POSTGRES_PASSWORD=knowledge -e POSTGRES_DB=knowledge knowledge-pg
DATABASE_URL=postgresql://postgres:knowledge@localhost:5432/knowledge \
  npm test -w apps/knowledge
```

`src/embed/smoke.test.ts` calls a real embedding provider only when `KNOWLEDGE_EMBEDDING_SMOKE_URL` is set.

## Personal backlog

Notes, saved articles and loose documents enter the `personal` namespace through `POST /v1/backlog` with `{sourceId, externalId, content}` (UTF-8 text, at most 1 MiB). It needs no registration: the first item creates `sourceId` as a `file` source, and a source that already belongs to something else is refused. The backlog is the `ingest_job` table, so the worker drains it with the same retry and backoff as every other job.

- An agent posts to the route. A person runs the CLI, which posts to the same route:

  ```sh
  KUBECONFIG=~/kubeconfig-homelab kubectl -n agents port-forward svc/knowledge-ingest 3100 &
  export KNOWLEDGE_INGEST_BASE_URL=http://localhost:3100 KNOWLEDGE_INGEST_TOKEN_FILE=~/.config/knowledge/token
  bun apps/knowledge/server/main.ts backlog add --source manual notes/idea.md
  bun apps/knowledge/server/main.ts backlog list --status dead
  ```

- `externalId` names the document within its source; the CLI uses the relative path, or the file name for a path outside the working directory. Resubmitting unchanged content returns the existing job and writes nothing. Changed content, including a return to an earlier text, is a new version, and a late retry of a replaced version is dropped (it finishes `succeeded` with no documents).
- `GET /v1/backlog` (optionally `?status=`) returns the newest 200 items with source, submission time, status, attempts and last error. It covers every `document-version` job in `personal`, so a git source in that namespace shows up too. Those jobs are never pruned; their text is dropped once they finish.
- A `dead` item stays listed with its error. Resubmit the file to try again.
- Deleting the source tombstones its documents and removes its job history.
- `GET /v1/sources` includes `stale`: true when `lastSyncAt` is missing or older than one hour for a GitHub source, or two days for a file or URL source. Retrieval `/metrics` exposes `knowledge_sources_stale`.

## Modules

| File | Role |
| --- | --- |
| `src/schema/` | Every table and index, as numbered migrations that knowledge-ingest applies under an advisory lock; retrieval only checks the applied version. Also the corpus statement builders. |
| `src/git/` | Incremental Git sync into whole-file documents, emitted as `document-version` ingest jobs. |
| `src/chunk/` | Deterministic markdown/code/text chunking with citation anchors. |
| `src/embed/` | Embedding providers plus a batched, bounded, retrying request engine. |
| `src/ingest/` | Chunk, embed, and persist one document version. |
| `src/search/bm25.ts` | Keyword channel over a partial pg_textsearch index. |
| `src/search/pgvector.ts` | Semantic channel over a partial HNSW cosine index. |
| `src/search/fusion.ts` | Reciprocal Rank Fusion, used by `/v1/search` and the eval. |
| `server/postgres.ts` | The `@homelab/pg` client ingest runs migrations and writes on. |
| `server/postgres.ts` | Configures the shared Effect SQL layer for ingest and retrieval via `@homelab/pg`. |
| `src/shared/` | Bearer check, request id, JSON logger, and the 503 store error, shared by both services. |

## Key contracts

- **Idempotent ingest.** Chunks are content-addressed on `(document_id, content_hash)`, and chunk ids hash `(documentId, chunkerVersion, idx, contentHash)`. Re-ingesting unchanged content writes nothing and never re-embeds. Bump `CHUNKER_VERSION` on any change that affects boundaries or ids. Version ids are manifest-relative (`<documentId>-v<n>`), so a replay from a deleted manifest can recompute an id an older version already claimed; ingest resolves the id first (`buildDocumentVersionIdLookup`) — a pkey-violating insert would abort the transaction — and records the row under a generated id (`buildDocumentVersionInsertGenerated`).
- **Live chunks only.** Both channels filter on `valid_to IS NULL`, which matches their partial indexes. Tombstoning a document supersedes its chunks immediately. Hard delete is a separate GC job.
- **One embedding generation per index.** The `vector(384)` column pins the dimension (`BAAI/bge-small-en-v1.5`, cosine). Each chunk is tagged with `embedding_model`, and search filters on it. A chunk whose embedding failed is still stored with a NULL embedding: BM25 still serves it, and `countChunksNeedingBackfill` reports it.
- **Per-document cap.** After fusion, `/v1/search` keeps at most two chunks from one document so a long digest cannot fill every slot. The live vector channel drops cosine similarity below 0.2, matching the eval harness floor.
- **Ranks, not scores.** BM25 scores (negative, query-dependent) and cosine distances are not comparable. Fusion sums `1 / (k + rank)` per channel (`k = 60`, `windowSize = 100`). Ties break on the best single-channel rank, then chunk id.
- **Embedding config** comes from `KNOWLEDGE_EMBEDDING_PROVIDER` (`fake` by default, or `openai` for any OpenAI-compatible `/embeddings` endpoint at `KNOWLEDGE_EMBEDDING_BASE_URL`), together with `_MODEL`, `_DIMENSIONS`, `_API_KEY`, `_BATCH_SIZE`, `_CONCURRENCY`, `_TIMEOUT_MS`, `_MAX_RETRIES`, and `_BASE_DELAY_MS`.
- **Fake vectors are labelled fake.** The fake provider tags every vector `fake/<dims>`, whatever `_MODEL` says, and refuses any other tag. While it is configured, retrieval serves every search as BM25 and reports `mode: "bm25"`. At startup it logs whether stored vectors match the configured model, and `/metrics` exposes `knowledge_vector_search_enabled` and `knowledge_embedding_model_mismatch_chunks`.
- **Git auth and secrets.** The token comes from `GitSourceConfig.token`, `GIT_SOURCE_TOKEN_FILE`, or `GIT_SOURCE_TOKEN`, and reaches git only through `GIT_CONFIG_*` env vars. URLs with embedded credentials are rejected. A rejected token makes GitHub refuse even a public clone, so ingest retries that clone or fetch without credentials and keeps later blob reads on the same choice. Private repositories still need a valid token. Clone and fetch failures name a stable reason such as `authentication failed` and never include the token. Secret-looking files are never ingested, even with `applyDefaultExcludes: false`.
- **No bodies in logs.** Log entries carry identifiers and counts only.
- **Namespaces.** `POST /v1/search` still accepts a single `namespace`. `namespaces` searches several corpora in one request; `["*"]` searches every namespace. The search token remains limited to its configured namespace. Omitting both fields still uses `KNOWLEDGE_DEFAULT_NAMESPACE`.
- **Path filter.** `POST /v1/search` accepts `filters.pathPrefixes`. A prefix matches that path or anything under it as a directory. `/v1/ingest/version` refuses `tools/` and source-file extensions. Ingest applies `tombstone-personal-tooling` on boot so already indexed personal tooling leaves the live index.
- **Citations.** A GitHub blob URL is enough to cite `kind: github` with the repository as `sourceId`; `commit_sha` is preferred, and the commit in the URL is the fallback. Other documents cite the registered ingest `sourceId` when the ledger still has one. Titles use the first markdown heading, otherwise the path. Ingest applies `document-version-commit-from-url` on boot to fill missing `commit_sha` values from stored blob URLs.

## Evaluation

`eval/` compares BM25-only, vector-only, and fused retrieval over a small committed corpus (`eval/corpus.ts`) and hand-labeled channel fixtures (`eval/fixtures.ts`). Channel rankings come from eval-local scorers (`eval/rank.ts`), not from `src/`, so a broken retriever shows up as a metric drop. Fusion is the real `src/search/fusion.ts`. The production path is gated separately: `tests/retrieval/eval-production.test.ts` ingests the same corpus with `processDocumentVersion` and scores `/v1/search` against Postgres.

The metrics are Recall@5, MRR@5, precision, citation accuracy, no-answer correctness, and latency. Every run records git SHA, schema version, embedding model, chunker version, and retrieval config.

`eval/thresholds.ts` is a regression gate, and the eval exits non-zero when a floor fails. Raise a floor when retrieval genuinely improves. Never lower one to make a run pass.

### Real BGE + Postgres

`npm run eval` stays offline. The separate `eval:real` command uses 55 curated operator questions and pinned GitHub document summaries (`eval/golden-set.ts`). Start [knowledge-embedder](../knowledge-embedder/README.md) with its pinned BGE model and point the eval at a **disposable** Postgres database with `vector` and `pg_textsearch`; the connection role must be able to apply the Knowledge migrations. Set `KNOWLEDGE_EVAL_DATABASE_URL` (or `DATABASE_URL`) in your environment before running:

```sh
KNOWLEDGE_EMBEDDING_PROVIDER=openai \
KNOWLEDGE_EMBEDDING_BASE_URL=http://127.0.0.1:8080 \
KNOWLEDGE_EMBEDDING_MODEL=BAAI/bge-small-en-v1.5 \
npm --prefix apps/knowledge run eval:real -- --k 5 --out real-eval.json
```

The CLI rejects fake providers. It migrates the database, creates a unique eval namespace, ingests historical versions before current ones, and deletes the namespace and its documents afterward, even if a threshold fails. Pass `--keep-namespace` to retain it for inspection. Use `npm --silent --prefix apps/knowledge run eval:real -- --json` for JSON-only stdout; `--out <file>` saves the same full report. A provider error or failing hybrid quality gate exits non-zero.

The report compares hybrid, BM25, and vector ranking overall and by question category, including search latency. Recall counts distinct relevant documents in the top K chunks; MRR uses the first relevant chunk's rank. Citation accuracy checks relevant hits for the expected current commit and canonical GitHub blob URL. A query without relevant hits has no citation to score and counts as a retrieval miss instead. Unanswerable questions score only on whether the eval abstains. The eval abstains if neither enabled channel meets its fixed evidence floor (BM25 score 4 or cosine similarity 0.60). This is an eval policy, not a change to `/v1/search`. The hybrid report is gated; the single-channel reports help diagnose regressions.
