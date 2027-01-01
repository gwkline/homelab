# Knowledge

Two Deployments in `agents` over the `knowledge` database ([deploy/postgres](../postgres/README.md)), both running the `knowledge` image ([apps/knowledge](../../apps/knowledge/README.md)) with their own entrypoint:

- `knowledge-ingest`: queue API (`/v1/ingest`, `/v1/ingest/version`, `/v1/backlog`, `/v1/sources`, `/v1/sync-jobs`) and a worker that fetches git sources or URLs, chunks, embeds, and upserts. Cluster-internal only. `/v1/ingest/version` publishes inline document content directly (the git-free path); the other event kinds still resolve content from their source.
- `knowledge-retrieval`: `POST /v1/search` (BM25 + vector, RRF fusion, cited chunks), plus a passthrough to ingest so clients need one base URL. Exposed at `https://knowledge.<tailnet>`.

## Prerequisites

- `pg-primary` is healthy with the `knowledge` database.
- 1Password items `knowledge-db` and `knowledge-api-token` (contracts in `base/externalsecret.yaml`). Optionally `knowledge-search-token`, which allows search, source listing, GitHub source sync, and job lookup in `KNOWLEDGE_RETRIEVAL_SEARCH_NAMESPACE` (`personal` in the home deployment), but not raw ingestion, version publishing, or the personal backlog. A configured scoped token without a valid namespace fails startup rather than becoming cluster-wide. The `knowledge-db` password must match Secret `database/pg-primary-knowledge-owner`.
- `github-token` in `agents` (for private git sources).

## Apply

The deployer applies the Knowledge Deployments, NetworkPolicies, CronJob, and ExternalSecrets after its image and RBAC include those kinds. A rebuild still uses the app stack in the [rebuild runbook](../../docs/rebuild-runbook.md).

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

The deployer applies `knowledge-reconcile` with the rest of the Knowledge base. That CronJob syncs registered GitHub sources every 30 minutes: it calls only the ingest service, waits up to eight minutes for each source's sync job, and reports a JSON summary. The default budgets allow zero failed jobs and require a successful sync in the last hour. Set `KNOWLEDGE_RECONCILE_NAMESPACE` to restrict the run to one corpus. knowledge-ingest also enqueues the same GitHub syncs on boot and every 30 minutes while its worker is enabled, so a Deployment rollout catches sources up even before the next CronJob tick. Schema migrations, including citation backfills, run on ingest boot under the advisory lock. GitHub rejects a clone that sends an expired or invalid `github-token`, including clones of the public `gwkline/homelab` repository. Ingest retries that failure without credentials so public sources still sync; `launchpad-docs` stays private and needs a valid token. `GET /v1/sources` `lastError` names the clone reason, such as `authentication failed`.

File sources such as `personal` have no Git crawler. The corpus lives on the NAS at `/srv/nas/files/personal-knowledge`, which is the Samba share the Mac mounts at `/Volumes/Files`. `knowledge-personal-publish` runs in `backup` daily at 08:36 America/New_York, extracts iMessage markdown from the copied `chat.db`, posts each file to `/v1/ingest/version`, and posts `/v1/ingest/inventory`. The Mac only copies that database; see [tools/personal-knowledge](../../tools/personal-knowledge/README.md). `GET /v1/sources` marks a source `stale` when it falls behind, and retrieval `/metrics` exposes `knowledge_sources_stale`.

Re-embed after a provider outage or model change by running `knowledge backfill` with the ingest database and embedding configuration. Use `--dry-run` to count work without calling the provider, `--namespace` to scope it, and `--max-chunks` to bound a run. Pass the summary's `lastChunkId` as `--cursor` to continue after it. A new run without a cursor skips current vectors and revisits any failures behind the previous cursor.

Remove a registered source with authenticated `DELETE /v1/corpora/<namespace>/sources/<id>`. This removes its registration and sync state and takes its live documents out of default search results.

Both services go NotReady (`/readyz`) while Postgres is unreachable and reconnect on their own. Pool size and statement timeouts are set by `KNOWLEDGE_INGEST_PG_POOL_MAX`, `KNOWLEDGE_INGEST_STATEMENT_TIMEOUT_MS`, `KNOWLEDGE_PG_POOL_MAX`, and `KNOWLEDGE_TIMEOUT_MS` (retrieval's request deadline doubles as its statement timeout). Finished ingest jobs drop their document text, and after `KNOWLEDGE_INGEST_JOB_RETENTION_DAYS` (14) they are deleted, except each source's latest sync and failure and the `personal` namespace's `document-version` jobs, which are the [backlog](../../apps/knowledge/README.md#personal-backlog) audit trail.

## Ingest private content from a Mac

The Mac extracts the content; the cluster cannot read the Mac's filesystem or call its local gateways. Choose the transport based on how the content is maintained:

| Source kind | How content reaches Knowledge |
| --- | --- |
| `github` | Use a private Git repository for a recurring collection, such as rendered mail digests or message history. The crawler reads the registered repository and ref. |
| `url` / `web` | A `document` job sent to `/v1/ingest` fetches content from a URL reachable by ingest. |
| `file` | There is no filesystem crawler. A `document` job sent to `/v1/ingest` with this kind fails because it needs a mounted filesystem. Submit the text inline through `/v1/ingest/version` or `/v1/backlog`; a local path alone is not enough. After publishing a full tree, post `/v1/ingest/inventory` with the current `externalIds` so deleted paths are tombstoned. |

### Recurring collections via private Git

1. Use a private repository and ref already registered as a `github` source in `personal`. The cluster's `github-token` must be able to read it; the Mac needs its own Git credentials to push. Keep credentials out of the repository.
2. Run the extractor on the Mac on a schedule (for example, daily). Render deterministic Markdown at stable paths, commit additions, updates, and deletions, then push to the registered ref before triggering a sync. If non-secret extractor state needs to travel with the repository, keep it in a crawler-excluded directory such as `.cache/`, not alongside the Markdown. The Git sync is incremental, deduplicates unchanged content by hash, and tombstones deleted documents.
3. From the Mac on the tailnet, set `KNOWLEDGE_BASE_URL` to the retrieval URL (`https://knowledge.<tailnet>`, without a trailing slash), load the shared API bearer into `KNOWLEDGE_TOKEN` from your secret store, and set `SOURCE_ID` to the registered source ID. Trigger and check the sync through retrieval (requires `curl` and `jq`):

   ```sh
   knowledge_api() {
     curl --fail-with-body --silent --show-error \
       --header "Authorization: Bearer ${KNOWLEDGE_TOKEN:?load the shared API bearer}" "$@"
   }

   knowledge_api --request POST "$KNOWLEDGE_BASE_URL/v1/sources/$SOURCE_ID/sync"
   ```

   Set `JOB_ID` to the returned `jobId`, then repeat the status request until the sync job is `succeeded` or `dead`. Acceptance is not proof that documents were indexed: the sync queues document versions separately. Check the source while those versions publish:

   ```sh
   knowledge_api "$KNOWLEDGE_BASE_URL/v1/sync-jobs/$JOB_ID"
   knowledge_api "$KNOWLEDGE_BASE_URL/v1/sources" |
     jq -e --arg id "$SOURCE_ID" \
       '.sources[] | select(.namespace == "personal" and .sourceId == $id) |
        {documentCount, lastError, lastSyncAt, currentJob}'
   ```

   Check that `lastSyncAt` advances and `currentJob` clears, and compare `documentCount` with the previous run. The count is not proof that individual edits or deletions took effect; verify those in `personal` search. If `lastError` is non-null, check its timestamp and message (`lastError` can refer to an older failure), fix any current error, and retry.

### Individual documents via the personal backlog

For notes, saved articles, or loose documents that don't need a Git mirror, send `POST /v1/backlog` through the same retrieval base URL with `{sourceId, externalId, content}`. Supply UTF-8 text (at most 1 MiB), not a path for ingest to fetch. Backlog calls require the shared API bearer; the scoped search token cannot use them.

The first submission auto-registers the source as `file` in `personal`; use a separate ID from your Git source. Keep `externalId` stable per document within that source. An unchanged submission returns its existing job, changed text creates a new version, and resubmitting a `dead` item retries it. A successful `POST` queues work; use `GET /v1/backlog` to check job status or `GET /v1/backlog?status=dead` to see failures. The listing shows up to 200 recent `document-version` jobs in `personal`, including Git jobs, so match the submission by source and job ID. The [personal backlog CLI](../../apps/knowledge/README.md#personal-backlog) provides `knowledge backlog add` and `knowledge backlog list` for the same API.
