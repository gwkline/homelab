# email-triage

Deterministic Gmail triage as an Effect app: list the unread inbox, classify each message, and apply the auto-archive **guard**. In write mode, execute one `batchModify` if any messages qualify (remove `INBOX`, keep `UNREAD`), then verify every write by readback. No LLM in the loop — this is a port of the Python scripts `triage.py`, `classify.py`, and `auto_archive.py` in `email-classifier-local`.

> Authority (Gavin, 2026-11-21, verbatim): _"I want you to take action for super high prob actions. If >.9, you have permission to archive."_

Eligibility is decided **entirely** by the guard (`src/guard.ts`): only rows scored by the neural model (`model_version` starting with `neural-`), predicted `archive`, with `P(archive) > 0.9` and `P(respond) < 0.05` (strict), outside six deliberately over-inclusive protected classes (security, shipping, receipt, calendar, travel, GovDash), within the run cap. A false protect only leaves mail in the inbox; the pipeline never widens eligibility and refuses any plan whose write form is not exactly `removeLabelIds: ["INBOX"]`.

## Running

The CronJob image runs a standalone executable compiled with Bun. To build and run it locally with the repo's pinned Bun version:

```sh
bun run --cwd apps/email-triage build
apps/email-triage/dist/email-triage --dry-run
```

You can also run the TypeScript source for local development:

```sh
node --experimental-strip-types apps/email-triage/src/main.ts --dry-run
```

`--dry-run` or `TRIAGE_MODE=dry-run` reads and classifies mail, prints aggregate plan counts, and never changes the mailbox. Guarded writes require `TRIAGE_MODE=write` with no `--dry-run` flag. The flag takes precedence over write mode. An invalid mode, or an absent mode without the flag, exits before contacting Gmail. Use these commands with a live account only after the operator gate below.

Exit codes: `0` for a healthy run, a skipped lock, or graceful degradation; `1` for a configuration, write, verification, or pipeline failure, or the once-per-outage escalation.

## Gmail transports

`GMAIL_TRANSPORT` selects one of two live layers behind the same `GmailTransport` interface:

- **`executor`** (default; the in-cluster production path): JSON-RPC over HTTP to `EXECUTOR_URL` (default `http://executor.agents.svc:8080/mcp`, the self-hosted Executor v2 Service in `agents`). Bearer token from `EXECUTOR_TOKEN` (the org PAT, e.g. from the `executor-pat` secret), else parsed from `~/.hermes/config.yaml` or `~/.hermes/profiles/homelab/config.yaml` (the `kb_ingest.py` approach; the token is never logged). Sessions rotate every 20 calls. Gmail rides the v2 tool surface: `tools.gmail.search` ({query, max}) lists the batch, `tools.gmail.readMessage` ({messageId}) fetches metadata and verification rows, and the write is ONE `tools.gmail.modify` ({threadIds, removed: ["INBOX"]}) — message ids are mapped to threads first so the write form is fully known before any mutation. Org PATs auto-approve app writes (no pause); if a deployment ever pauses writes, the echoed arguments are deep-compared to the exact planned write (same threadIds, `removed: ["INBOX"]` only) and a mismatch is declined and fails the run, never retried.
- **`oauth`** (alternative): exchanges `GMAIL_CLIENT_ID` / `GMAIL_CLIENT_SECRET` / `GMAIL_REFRESH_TOKEN` for an access token at `oauth2.googleapis.com`, caches it until expiry, and speaks Gmail REST directly through the repo `@effect/platform` HttpClient. No pause; the same verify-by-readback step runs. Dormant: the in-cluster deploy uses the executor transport.

## Classifier

`CLASSIFIER_URL` is the predict endpoint (default `http://email-classifier.email-agent.svc.cluster.local/predict`; the Mac overrides with the tailnet URL). The health probe derives `/healthz` from it. Rows whose `model_version` does not start with `neural-` never qualify for auto-archive — a classical-fallback or mixed day degrades gracefully to zero (or partial) writes with a briefing note in the plan.

## Logs and artifacts

`LOG_SINK=stdout` (default and CronJob mode) emits only aggregate counts and fixed status and failure classes to stdout and stderr. It does not emit senders, subjects, snippets, message IDs, classifier response text, briefing notes, or provider errors. This mode keeps the lock and degradation state, but does not persist message-level run artifacts.

`LOG_SINK=file` explicitly opts in to the local feedback path. It appends prediction and verified-archive rows to `EMAIL_CLASSIFIER_LOG` (Mac default `~/git-dev/email-classifier-local/predictions/predictions.jsonl`, also used by the Python pipeline) and retains local run artifacts under `RUNS_DIR/triage-<timestamp>/`. They contain private message data. Use file mode only on an approved private path with access and retention limits; don't ship these files to shared logs, Console, or review artifacts. Keep it disabled if there is no approved private sink.

## Env knobs

| Knob | Default | Meaning |
| --- | --- | --- |
| `TRIAGE_MODE` | — | `dry-run` or explicitly authorized `write`; `--dry-run` overrides `write` |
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
| `LOG_SINK` | `stdout` | Aggregate `stdout` or explicitly private `file` |
| `EMAIL_CLASSIFIER_LOG` | Mac predictions.jsonl | JSONL log path |
| `RUNS_DIR` | `~/git-dev/email-classifier-local/runs` | lock and state; run artifacts only in file mode |

## CronJob

The standalone base in `deploy/email-triage` defines a CronJob in `agents` using the Executor transport and aggregate stdout logs. It ships with `spec.suspend: true`, `TRIAGE_MODE=dry-run`, and `--dry-run`. Suspension prevents scheduled Jobs; a manually created child Job still inherits the two dry-run settings. Keep the live schedule paused by default.

Future activation is operator-only:

1. Before any live shadow run, verify the target mailbox, account scope and authorization, confirm the pinned image contains the redacted logging code, and ensure no other scheduler or active consumer (including the Mac pipeline) is running. Leave the CronJob suspended and obtain authorization for a one-off shadow Job using the unchanged dry-run template.
2. Review the aggregate dry-run output, including the guard's qualifying and skip counts. Obtain separate, explicit approval before enabling any writes. Only then, through reviewed deployment changes, set `TRIAGE_MODE=write` and remove `--dry-run`. Resume scheduling only if approved and the CronJob will be the sole consumer.
3. To pause or roll back, restore suspension and both dry-run settings through Git and have the operator apply the approved change. Suspension does not stop existing Jobs; stop any active write Job and verify that no other consumer is active. This prevents future writes; it does not undo archives already made.

This activation gate is separate from the #984 reconciliation library. A classifier outage still means no mailbox writes and at most one escalation per outage; write or verification failures exit 1.

## Tests

`npm test -w apps/email-triage` runs the guard tests (each fixture cross-checked byte-for-byte against the recorded output of the real Python `auto_archive.py plan`), the pipeline tests (faked transports and log sink, no network) and the tests for `models/email-classifier/fetch/export-gmail.ts`, which shares the `executor` transport's MCP session.
