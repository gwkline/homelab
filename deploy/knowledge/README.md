# Knowledge

Two Deployments in `agents` over the `knowledge` database ([deploy/postgres](../postgres/README.md)), both running the `knowledge` image ([apps/knowledge](../../apps/knowledge/README.md)) with their own entrypoint:

- `knowledge-ingest`: queue API (`/v1/ingest`, `/v1/ingest/version`, `/v1/backlog`, `/v1/sources`, `/v1/sync-jobs`) and a worker that fetches git sources or URLs, chunks, embeds, and upserts. Cluster-internal only. `/v1/ingest/version` publishes inline document content directly (the git-free path); the other event kinds still resolve content from their source.
- `knowledge-retrieval`: `POST /v1/search` (BM25 + vector, RRF fusion, cited chunks), plus a passthrough to ingest so clients need one base URL. Exposed at `https://knowledge.<tailnet>`.

## Prerequisites

- `pg-primary` is healthy with the `knowledge` database.
- 1Password items `knowledge-db` and `knowledge-api-token` (contracts in `base/externalsecret.yaml`). Optionally `knowledge-search-token`, which allows search, source listing, GitHub source sync, and job lookup in `KNOWLEDGE_RETRIEVAL_SEARCH_NAMESPACE` (`personal` in the home deployment), but not raw ingestion, version publishing, or the personal backlog. A configured scoped token without a valid namespace fails startup rather than becoming cluster-wide. The `knowledge-db` password must match Secret `database/pg-primary-knowledge-owner`.
- `github-token` in `agents` (for private git sources).

## Apply

```sh
kubectl apply -k deploy/knowledge/base
kubectl -n agents rollout status deploy/knowledge-ingest deploy/knowledge-retrieval
```

knowledge-ingest applies pending schema migrations on boot under a Postgres advisory lock. Retrieval never issues DDL; it answers 503 until the schema version it needs is in place, so the two can start in either order.

## Verify

```sh
TOKEN="$(kubectl -n agents get secret knowledge-api-token -o jsonpath='{.data.token}' | base64 -d)"
curl -sS -H "authorization: Bearer $TOKEN" \
  -d '{"query":"restart the postgres primary","namespace":"homelab-docs"}' \
  http://knowledge-retrieval-http.agents.svc:3000/v1/search
```

## Notes

Vector search is on: a `knowledge-embedder` sidecar ([apps/knowledge-embedder](../../apps/knowledge-embedder/README.md)) serves `BAAI/bge-small-en-v1.5` (384-d) at `http://knowledge-embedder.agents.svc.cluster.local:8080`, and both Deployments set `KNOWLEDGE_EMBEDDING_PROVIDER=openai` against it. Ingest tags every chunk with `KNOWLEDGE_EMBEDDING_MODEL` (the model is baked into the sidecar image, pinned by revision); retrieval embeds queries with the same model and fuses BM25 + vector ranks (`mode: "hybrid"` on `/v1/search`). If the sidecar is down, chunks keep flowing: they persist with NULL embeddings, BM25 keeps serving, and `countChunksNeedingBackfill` reports the queue until a re-embed catches up. `knowledge_embedding_model_mismatch_chunks` on retrieval's `/metrics` counts vectors from another model, e.g. after a model switch.

The `knowledge-reconcile` CronJob syncs registered GitHub sources every 30 minutes. It calls only the ingest service, waits up to eight minutes for each source's sync job, and reports a JSON summary. The default budgets allow zero failed jobs and require a successful sync in the last hour. Set `KNOWLEDGE_RECONCILE_NAMESPACE` to restrict the run to one corpus. The deployer does not manage this CronJob: after merge, apply it manually with the signed Knowledge image digest from the release, and ensure the NetworkPolicies have rolled out.

Re-embed after a provider outage or model change by running `knowledge backfill` with the ingest database and embedding configuration. Use `--dry-run` to count work without calling the provider, `--namespace` to scope it, and `--max-chunks` to bound a run. Pass the summary's `lastChunkId` as `--cursor` to continue after it. A new run without a cursor skips current vectors and revisits any failures behind the previous cursor.

Remove a registered source with authenticated `DELETE /v1/corpora/<namespace>/sources/<id>`. This removes its registration and sync state and takes its live documents out of default search results.

Both services go NotReady (`/readyz`) while Postgres is unreachable and reconnect on their own. Pool size and statement timeouts are set by `KNOWLEDGE_INGEST_PG_POOL_MAX`, `KNOWLEDGE_INGEST_STATEMENT_TIMEOUT_MS`, `KNOWLEDGE_PG_POOL_MAX`, and `KNOWLEDGE_TIMEOUT_MS` (retrieval's request deadline doubles as its statement timeout). Finished ingest jobs drop their document text, and after `KNOWLEDGE_INGEST_JOB_RETENTION_DAYS` (14) they are deleted, except each source's latest sync and failure and the `personal` namespace's `document-version` jobs, which are the [backlog](../../apps/knowledge/README.md#personal-backlog) audit trail.
