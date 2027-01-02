# email-triage

Deterministic Gmail triage for an operator-approved, exclusively personal mailbox. The worker defaults to Executor v2 for read-only scoring and never falls back to OAuth automatically. Executor write mode fails closed before any mailbox call: its mutation operates on whole threads.

## Operator gates

Keep the cluster CronJob suspended and in dry-run until separately approved. The app changes neither deployment nor existing Gmail permissions. For Executor v2, configure a trusted `EXECUTOR_URL`, its `EXECUTOR_TOKEN`, the exact `TRIAGE_PERSONAL_ACCOUNT` email and `TRIAGE_PERSONAL_ACCOUNT_ID`, and `TRIAGE_PERSONAL_ONLY=true` as a private operator attestation. Using that PAT on the same origin, the worker verifies the organization and Gmail OAuth link before making any account-scoped Gmail call. Missing, ambiguous or mismatched scope blocks all reads; redirects are not followed.

For an approved direct OAuth run, select `GMAIL_TRANSPORT=oauth` explicitly and provide an existing `GMAIL_CLIENT_ID`, `GMAIL_CLIENT_SECRET`, and `GMAIL_REFRESH_TOKEN` through the private configuration channel.

Review the mailbox and grant independently: the account must be exclusively personal, not a mixed inbox, and both the account and exact OAuth grant must be approved. Configure the exact Google profile address as `TRIAGE_PERSONAL_ACCOUNT`. From trusted tooling, compute the lowercase SHA-256 digest of the UTF-8 client ID, a single NUL byte, and the UTF-8 refresh token; supply only the digest as `TRIAGE_PERSONAL_CONNECTION_SHA256`. Treat the digest as private configuration as well. The worker checks the configured grant before token exchange, then verifies the profile address using that grant before listing or fetching any message. Absence or mismatch blocks all mailbox reads and writes. Replacing the grant requires a separate approval and state review; never reset the state to clear a binding mismatch without reconciling prior attempts.

- Set `TRIAGE_MODE=dry-run` or pass `--dry-run` for an approved shadow run. The flag overrides write mode.
- Use `TRIAGE_MODE=evaluation` with separate `TRIAGE_PERSONAL_EVALUATION=yes` approval to measure the guard on the same verified personal scope. It is read-only, uses its own cursor, and does not train or export data.
- After reviewing shadow results, writes require separate operator approval: `TRIAGE_MODE=write` and `TRIAGE_PERSONAL_WRITES=yes`, without `--dry-run`. The job never self-approves or resumes a provider approval prompt. OAuth removes only the `INBOX` label from eligible message IDs; it does not expand threads, delete messages, or change read state.

The guard keeps all protected classes and requires neural-only `archive > 0.90` and `respond < 0.05`. One incomplete, duplicate, invalid, fallback, or degraded score blocks every write in the page. `MAX_PER_RUN` defaults to 40, and both page size and `CAP` are bounded by 50. With `MAX_PER_RUN=0`, the worker still verifies scope but does not list, fetch, reconcile, or modify messages. `CLASSIFIER_URL` must point to the predict endpoint.

## Persistent state and recovery

Mount `TRIAGE_STATE_DIR` (default `/var/lib/triage`) on a private persistent filesystem supporting POSIX advisory file locks and atomic rename. All cooperating invocations must share it and run with the same UID; keep other schedulers paused. The worker requires `/usr/bin/flock`. It never breaks a lock by age: the kernel releases the lock when the worker exits, including after a crash. Do not remove or replace the lock file to force a run.

The private `worker.json` holds the three pagination cursors, dedupe entries, pending writes, and audit history. Each invocation processes at most one page and advances its own cursor; after the final page it returns to the top. The worker durably records intent before a write, reads back the affected messages afterward, and reconciles a pending attempt before processing a new live page. A pending attempt is never reissued automatically. Confirmed outcomes and uncertain IDs remain in the private audit; do not delete or edit the journal to retry an uncertain archive. Review such cases privately with the operator.

Set `TRIAGE_HEALTH_DIR` to publish aggregate health separately from private state. In the cluster use the dedicated `/var/lib/triage-health` volume, which the exporter mounts read-only; never mount the private state volume on the exporter. If `TRIAGE_HEALTH_DIR` is unset or empty, health stays in `TRIAGE_STATE_DIR`.

`health.json` is atomically replaced within its own directory and contains only `{ version: 1, lastAttemptAt, lastSuccessAt, outcome }`, with ISO timestamps and nullable `lastSuccessAt`. Outcomes are `ok`, `auth`, `scope`, `degraded`, or `error`. Auth errors stop provider work without retrying. A busy worker leaves health untouched; a successful evaluation does not advance the ordinary success timestamp. Shared logs and health contain no private message fields, account or connection identifiers, or provider response text. Do not export the private state or audit.

Executor verifies that every returned thread names the approved email. It scores only the latest summary per thread, and only when that message is unread and in INBOX. It never expands a thread or claims to cover older messages within it. It stores per-mode dedupe and an overlapping `before:` checkpoint so a busy first page cannot starve older pages. A fully scored page with a working cursor is healthy even while catch-up continues. Each summary page logs aggregate counts of returned, scored, previously scored, multi-message, and skipped summaries, plus whether backlog remains. A saturated timestamp still reports `degraded` for the rest of that scan. A short page ends the scan and resets its cursor; dedupe survives the reset.

An older message can match `before:` while its multi-message thread's latest summary is newer. The worker can score that summary if eligible and unseen, but only genuinely older results can anchor the next checkpoint. A full page of overlaps has no safe checkpoint: the worker reports `degraded` with backlog remaining and starts the next sweep from the top, retaining dedupe. A single-message summary outside the bound still fails closed.

## Opt-in per-message Executor worker

`GMAIL_TRANSPORT=executor-messages` uses the same verified, exclusively personal Executor OAuth binding but reads individual messages through the raw Gmail API. The default `executor` transport remains read-only. The message worker never expands threads or uses thread summaries as write evidence.

- **Shadow:** set `TRIAGE_MODE=dry-run`, pass `--dry-run`, and leave `TRIAGE_PERSONAL_WRITES` unset. Use `MAX_PER_RUN=16` and `CAP=1` for a canary. Shadow reports what would qualify but never writes.
- **Active:** only after separate operator approval, set `TRIAGE_MODE=write` and `TRIAGE_PERSONAL_WRITES=yes`, and remove `--dry-run`. Use `CAP=1` for the write canary (the message worker's default) and raise it to `50` only after review. Deferred messages stay in INBOX and are reconsidered on a later sweep.
- **Recovery and rollback:** the private `executor-messages.json` journal uses the same lease and volume as `worker.json`, without changing the old document or its cursors. Preserve both files. A return to summary-only Executor shadow is read-only; it does not reconcile message writes or erase their history. To reconcile an interrupted write, an approved message write-mode run only reads back the pending messages and never reissues the mutation. A missing message or unexpected labels are audited privately and fail that run. Do not clear history to retry a message.

The worker follows Gmail page tokens and starts another sweep from the newest mail when a sweep ends. An explicit expired token or a token cycle degrades the run and restarts the next sweep from the top without erasing the journal. Mailbox changes can shift Gmail's pages; a sweep is not a mailbox snapshot. Unchanged holds are not sent back to the classifier; changed metadata or labels are reconsidered. Write mode counts omitted or empty snippets, and snippets containing only Unicode whitespace or default-ignorable characters, as `missingSnippet`. It skips those messages without stopping pagination because the text guard has no usable snippet to inspect. Shadow mode can still score them. Held-message fingerprints and attempted IDs are private. Shared completion logs contain only aggregate counts.

After re-verifying the mailbox and before recording intent, the worker refreshes every candidate's exact labels, including in the one-message canary, and leaves out any changed message. Any due Executor session rotation runs before this final refresh, not between it and the write. Gmail `MessagesBatchModify` has no conditional label precondition: a change after the final check but before the write can still race. Exact readback detects a mismatch after the fact; it does not prevent or undo the mutation.

## Tests

`npm test -w apps/email-triage` runs the recorded guard parity fixtures, synthetic worker and transport tests, and the read-only export CLI tests. Do not run worker tests against real mail.
