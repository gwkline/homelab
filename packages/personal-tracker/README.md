# Personal tracker

A manual, owner-scoped decision view and store for the personal desk (#992, under #993). The [Console personal API](../../docs/personal-console.md#server-apis) exposes manual tracker operations and reminder proposals. The library does not connect to the task runner or reminder outbox and creates no jobs, scheduled reads, or outgoing actions.

- Enter dates, prices and evidence manually. The view separates renewal notices and dates, watched prices, return cutoffs, outstanding refunds and warranty expiry. A passed refund date is not evidence that a refund arrived; only owner confirmation with evidence verifies it.
- Use `updateDates(scope, itemId, patch)` with the item's kind and the dates to correct. Omitted dates stay unchanged. A correction keeps the same item ID and dedupe key and advances its revision.
- Evaluation takes an explicit instant and IANA time zone. Dates are local calendar days. Snoozing uses an absolute instant, and due/overdue reminders are proposals only. Repeated reads or comparable prices at or below target keep the same opaque event key until a comparable price rises above target. A currency mismatch is shown without a comparison or proposal.
- Each operation requires an exact authenticated owner and unambiguous source before accessing the dedicated tracker store. Manual input is the only default. A dedicated personal source needs its exact ID explicitly approved; that is not permission to fetch a mixed or legacy feed, and this package has no source adapters. Callers must derive the owner and provenance from trusted context, not a submitted payload, and use the guard before any future source retrieval.
- `eventKey` and `opaqueRef` contain no titles, amounts, evidence or raw input IDs. A future transport would need separate approval and review; the proposed reminder is not a delivery receipt or a transport payload.

## Opt in and roll back

Start with synthetic fixtures: `npm test -w @homelab/personal-tracker`. After owner review, a trusted caller may explicitly provide `PersonalTrackerStore.inMemory({ owner })`, or `PersonalTrackerStore.file({ owner }, path)` for a new dedicated owner-only file in a private directory. Keep one service instance writing each file. Writes replace the snapshot atomically; the file is plain JSON with owner-only permissions, not an encrypted vault. Keep it out of logs, repos and shared directories. Do not point the store at legacy data or backfill it. There is no production enablement in this slice.

To disable, remove the caller's layer and stop invoking the store. In-memory state is discarded; for file-backed use, leave the private file untouched until the owner decides how to retain it. There is no migration or automated cleanup.
