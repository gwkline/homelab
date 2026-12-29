# Personal tasks

Offline, manual-first task records and step execution for #988. The [Console personal API](../../docs/personal-console.md#server-apis) exposes manual task records, leases, verification and recovery; it does not invoke the executor. This package does not start anything on import or connect to a scheduler, source, account, model, or live service.

Run the synthetic recovery demo from the repository root with Node 24:

```sh
node packages/personal-tasks/examples/run-recovery-demo.ts
```

For an explicitly approved local trial, invoke the Effect service from a manual script and use a dedicated snapshot in an owner-private directory. The caller must pass the authenticated owner's identity from its access boundary, not an owner supplied by an untrusted requester. Only manual provenance is allowed by default. Future source callers must check `assertPersonalScope` against independently configured owner/source approvals **before** listing or fetching anything. Do not connect mixed feeds, legacy stores, or accounts.

The file store serializes readers and mutations within **one writer process**, including multiple store handles. Do not run separate writer processes against one file; after stopping the old process, reopen the same file and explicitly recover that owner's expired claims. Steps must use a stable idempotency key and only opt into retries when they are safe to repeat. Uncertain work blocks for owner review. Deadlines are recorded for the owner; they do not trigger work. Evidence is a reference supplied by the caller; verification neither fetches the referenced material nor confirms commitments on the owner's behalf.

The model budget defaults to zero with no adapters allowed. The optional gate requires per-use owner consent, an allowlisted adapter, and a known maximum cost before the handler runs. The same snapshot records reservations against the task and the owner's current UTC calendar month. Requests charge the month in which they start; unmeasured attempts retain their reservations. Actual costs above the quoted bound or missing readings block for review. The caller must ensure an approved adapter cannot exceed its reserved amount. No adapter or external calls are provided here.

To roll back, stop invoking the script; nothing runs in the background. Retain the private snapshot for review or resumption. Do not log its contents, put it in git, or store secrets in task fields or evidence references. No migration, accounts, sending, purchases, cleanup or deployment is part of this slice.
