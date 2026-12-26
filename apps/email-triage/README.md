# email-triage

Deterministic Gmail triage as an Effect app: list the unread inbox, classify each message, apply the auto-archive **guard**, execute exactly one `batchModify` (remove `INBOX`, keep `UNREAD`), verify every write by readback, and log. No LLM in the loop anywhere — this is a port of the three Python scripts in `email-classifier-local` (`triage.py`, `classify.py`, `auto_archive.py`) into the repo as a first-class Effect app, ready to run as an in-cluster CronJob once its image and deploy manifests land.

> Authority (Gavin, 2026-11-21, verbatim): _"I want you to take action for super high prob actions. If >.9, you have permission to archive."_

Eligibility is decided **entirely** by the guard (`src/guard.ts`): only rows scored by the neural model (`model_version` starting with `neural-`), predicted `archive`, with `P(archive) > 0.9` and `P(respond) < 0.05` (strict), outside six deliberately over-inclusive protected classes (security, shipping, receipt, calendar, travel, GovDash), within the run cap. A false protect only leaves mail in the inbox; the pipeline never widens eligibility and refuses any plan whose write form is not exactly `removeLabelIds: ["INBOX"]`.

## Running

The CronJob image runs a standalone executable compiled with Bun. To build and run it locally with the repo's pinned Bun version:

```sh
bun run --cwd apps/email-triage build
apps/email-triage/dist/email-triage [--dry-run]
```

You can also run the TypeScript source for local development:

```sh
node --experimental-strip-types apps/email-triage/src/main.ts [--dry-run]
```

`--dry-run` runs the full pipeline through the plan, prints what would be archived plus skip counts, and writes nothing.

Exit codes: `0` for a healthy run, a skipped lock, or graceful degradation; `1` for a write/verification/pipeline failure or the once-per-outage escalation.

## Gmail transports

`GMAIL_TRANSPORT` selects one of two live layers behind the same `GmailTransport` interface:

- **`executor`** (default; the in-cluster production path): JSON-RPC over HTTP to `EXECUTOR_URL` (default `http://executor.agents.svc:8080/mcp`, the self-hosted Executor v2 Service in `agents`). Bearer token from `EXECUTOR_TOKEN` (the org PAT, e.g. from the `executor-pat` secret), else parsed from `~/.hermes/config.yaml` or `~/.hermes/profiles/homelab/config.yaml` (the `kb_ingest.py` approach; the token is never logged). Sessions rotate every 20 calls. Gmail rides the v2 tool surface: `tools.gmail.search` ({query, max}) lists the batch, `tools.gmail.readMessage` ({messageId}) fetches metadata and verification rows, and the write is ONE `tools.gmail.modify` ({threadIds, removed: ["INBOX"]}) — message ids are mapped to threads first so the write form is fully known before any mutation. Org PATs auto-approve app writes (no pause); if a deployment ever pauses writes, the echoed arguments are deep-compared to the exact planned write (same threadIds, `removed: ["INBOX"]` only) and a mismatch is declined and fails the run, never retried.
- **`oauth`** (alternative): exchanges `GMAIL_CLIENT_ID` / `GMAIL_CLIENT_SECRET` / `GMAIL_REFRESH_TOKEN` for an access token at `oauth2.googleapis.com`, caches it until expiry, and speaks Gmail REST directly through the repo `@effect/platform` HttpClient. No pause; the same verify-by-readback step runs. Dormant: the in-cluster deploy uses the executor transport.

## Classifier

`CLASSIFIER_URL` is the predict endpoint (default `http://email-classifier.email-agent.svc.cluster.local/predict`; the Mac overrides with the tailnet URL). The health probe derives `/healthz` from it. Rows whose `model_version` does not start with `neural-` never qualify for auto-archive — a classical-fallback or mixed day degrades gracefully to zero (or partial) writes with a briefing note in the plan.

## Logs and artifacts

`LOG_SINK=file` (default) appends JSONL rows to `EMAIL_CLASSIFIER_LOG` (Mac default `~/git-dev/email-classifier-local/predictions/predictions.jsonl` — the same file the Python pipeline writes). `LOG_SINK=stdout` emits JSON lines to stdout for `kubectl logs` (cluster mode). Snippets are never logged.

Each run leaves `batch.json`, `classify-output.json`, `plan.json`, `verified.json` and `summary.json` under `RUNS_DIR/triage-<timestamp>/` (default `~/git-dev/email-classifier-local/runs`), plus `triage-state.json` (degradation streak) and `.triage.lock` (single-consumer guard, broken after `LOCK_STALE_S`).

## Env knobs

| Knob | Default | Meaning |
| --- | --- | --- |
| `GMAIL_TRANSPORT` | `executor` | `executor` or `oauth` |
| `EXECUTOR_URL` | `http://executor.agents.svc:8080/mcp` | executor MCP endpoint |
| `EXECUTOR_TOKEN` | (config.yaml) | executor bearer token |
| `GMAIL_CLIENT_ID` / `GMAIL_CLIENT_SECRET` / `GMAIL_REFRESH_TOKEN` | — | oauth transport credentials |
| `CLASSIFIER_URL` | in-cluster predict URL | classifier endpoint |
| `EMAIL_CLASSIFIER_TIMEOUT` | `8` | per-request timeout (s) |
| `EMAIL_CLASSIFIER_BUDGET` | `90` | whole-batch budget (s) |
| `EMAIL_CLASSIFIER_WORKERS` | `1` | concurrent in-flight predicts |
| `QUERY` | `is:unread in:inbox` | Gmail list query |
| `MAX_PER_RUN` | `40` | messages classified per run |
| `CAP` | `50` | max auto-archives per run (the guard's cap) |
| `META_BATCH` | `40` | metadata gets per batched call |
| `META_PAUSE_S` | `1.5` | pause between metadata batches (s) |
| `GMAIL_RETRIES` | `3` | attempts per Gmail step |
| `GMAIL_BACKOFF_S` | `45` | backoff between Gmail retries (s) |
| `DEGRADED_STREAK_ESCALATE` | `12` | consecutive degraded runs before the once-per-outage escalation |
| `LOCK_STALE_S` | `900` | lock staleness break (s) |
| `LOG_SINK` | `file` | `file` or `stdout` |
| `EMAIL_CLASSIFIER_LOG` | Mac predictions.jsonl | JSONL log path |
| `RUNS_DIR` | `~/git-dev/email-classifier-local/runs` | artifacts + state |

## CronJob

The app is shaped like `apps/factory/orchestrator` (a tick that exits): the later deploy PR will run the image built from this directory (`apps/email-triage/Dockerfile`, discovered automatically by CI's image scope) as a k8s CronJob in the `email-agent` namespace with `GMAIL_TRANSPORT=oauth`, `LOG_SINK=stdout` and `CLASSIFIER_URL` pointed at the in-cluster service. Gmail OAuth credentials for that manifest are pre-registered in `docs/secrets-inventory.md` (`gmail-oauth`). A classifier outage or a degraded gate means no writes and a single escalation after 12 consecutive degraded runs; write or verification failures exit 1 so the CronJob surfaces them.

## Tests

`npm test -w apps/email-triage` runs the guard tests (each fixture cross-checked byte-for-byte against the recorded output of the real Python `auto_archive.py plan`), the pipeline tests (faked transports and log sink, no network) and the tests for `models/email-classifier/fetch/export-gmail.ts`, which shares the `executor` transport's MCP session.
