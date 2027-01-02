# Personal ingestion v2: operator checklist

This contract is repo-only and synthetic. It is not a specification or verification of the private legacy client or gateway. It leaves the paused job, account configuration and existing data untouched. No post-merge apply, migration, secret change or scheduler action is needed.

## Responsibility map

| Legacy responsibility | Fixture transport contract | Blocker before any use beyond fixtures |
| --- | --- | --- |
| Select an account and source | Supply an independently approved binding to `openSyntheticIngestion` before a client, store or log is touched. Only exact `dedicated_personal` provenance with owner, source and approval IDs is accepted. | **Blocker:** The operator must identify the actual source and verify the account and feed are dedicated, and ownership is unambiguous before reads. Never fetch a mixed feed to filter it later or use an existing mixed index. |
| Establish and use a gateway session | `POST /v2/session` sends scope and credentials and expects a v2 session ID, token, expiry (epoch milliseconds) and fixed history head. An init retry repeats its idempotency key. `POST /v2/results` uses the returned session and the same scope. | **Blocker:** Actual endpoint, authentication, scope enforcement, expiry, and init idempotency are unknown. Fixture credentials, routes, headers and fields are not statements about the private protocol. |
| Enumerate, retry and checkpoint | Strict v2 pages carry owner/source on the page and records, `items`, `nextCursor`, `hasMore`, `truncated` and a count-only log envelope. Cursors are contiguous sequence numbers; the last page must reach the session head. Timeouts, failures, throttling and truncation are not empty results. Bounded retries reuse the same page request and honor `Retry-After` or fail without retrying early. | **Blocker:** Actual pagination, completeness guarantees, ordering, retry limits, history retention, and replay semantics are unknown. Verify them rather than inferring completeness from a terminal or empty page. |
| Store or index records and collect evidence | A separate in-memory store is created for each admitted transport instance. Pages are staged and committed with the cursor only after the complete history slice is verified; replay starts at the last committed cursor. Logs and traces carry only fixed operation metadata, counts or tagged error reasons. | **Blocker:** Existing store lineage, durable checkpointing, and any legacy deletion or replay behavior are unknown. The transport neither reads the existing stores nor writes to the #989 manual index. |
| Schedule or resume ingestion | No runner, runtime wiring, persisted checkpoint, or automatic activation. Discarding the fixture instance removes its in-memory data and checkpoint. | **Blocker:** Any future deployment, durability plan, rollback and scheduler change requires a separate operator-reviewed change. |

## Future trusted-operator gates

1. Privately review the legacy client and verify actual gateway behavior and source provenance. Record only a sanitized outcome; keep private details, credentials, and data out of the repo and logs.
2. Separately approve the exact dedicated account/owner/source binding before constructing a client, initializing a session, listing, reading, indexing, or logging. An endpoint or a successful handshake is not proof of source eligibility.
3. Prove a fully synthetic end-to-end path against the reviewed contract, including zero calls on rejected sources, isolation, no sensitive telemetry, and recovery from failure without advancing the committed cursor. Coordinate the boundary and review with #989, #993 and #1007; model evaluation (#948) is out of scope.
4. Obtain separate authorization for any data movement, migration or scheduled activation. This contract grants none of those actions, nor any backfill, account connection, external model call, or subscription.

The tests exercise only synthetic unit inputs and a fake gateway on `127.0.0.1`. Neither production accounts nor the private client were inspected or exercised.
