# Overview evidence

Console does not collect backup artifacts, read secrets, or proxy to nodes to populate Overview. Without an evidence publisher it reports unavailable evidence. The existing read-only Console login is sufficient to view the snapshot; it grants no action permissions.

The shared evidence RPC omits the Photos dataset. Publish Photos recovery through its separate owner-only capacity route.

To activate evidence, deploy a separate read-only publisher with access to only the sources it needs. Have it write an aggregate JSON snapshot matching `OverviewEvidence` in [the API contract](../../packages/api/src/overview-evidence.ts). Mount its output directory read-only in the Console server and set `CONSOLE_OVERVIEW_EVIDENCE_PATH` to the snapshot file inside that mount. Publish replacements atomically. The publisher and mount are not installed by this change.

Use the source IDs `connectivity`, `work-t3`, `backups`, and `deploy`. For each source, report its own observation time in ISO 8601 and status. A live observation older than two minutes is shown as stale. Refresh the observation when the source is checked, not merely when the file is written. Backup completion and restore verification timestamps are separate from that observation and can legitimately be much older. Report a failed source as denied or unavailable within the snapshot, so healthy sources remain readable. After a file read failure Console retains the last decoded observations in memory and marks their provenance. Recovery replaces that snapshot.

Publish operator-safe labels and summaries only. Do not publish private addresses, filesystem paths, work identifiers, messages, credentials, or raw errors. Publish actual available bytes for the shared Work T3 filesystem once, not per claim. Keep the configured server and build thresholds, current pod ephemeral usage, and any prior eviction separate. Publish actual completed backups, verified restores, and deployed revisions; a schedule, suspended template, or green commit is not evidence that an operation ran.
