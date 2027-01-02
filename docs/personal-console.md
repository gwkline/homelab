# Personal Console

The Personal desk at `/personal` is an owner-only place to record and review decisions, commitments, deadlines, and delegated items. Records are entered manually. The desk has no external integrations: it does not read or backfill existing Console feeds or stores, connect accounts, or dispatch work. It is disabled by default and is not enabled anywhere in `deploy/`.

## Enable, disable, and roll back

Enable only after owner approval. Set these variables in the Console server's environment, then restart the server. Start with synthetic records in memory mode to verify owner access and confirm another allowlisted user is denied.

| Setting | Default | Purpose |
| --- | --- | --- |
| `CONSOLE_PERSONAL_ENABLED` | `false` | Set to `true` to enable the desk. |
| `CONSOLE_PERSONAL_OWNER` | Unset | Required. Use the exact, case-sensitive user **name** from a single entry in `CONSOLE_AUTH_DIR/users`, not the tailnet login address. A missing, empty, or non-unique owner fails closed. |
| `CONSOLE_PERSONAL_STORAGE_MODE` | `memory` | Use `memory` for a nonpersistent preview or `file` for isolated local persistence. |
| `CONSOLE_PERSONAL_STORE_PATH` | Unset | Required in `file` mode. Use a dedicated JSON file in a private directory writable by the Console process. Do not share the file across processes or replicas. |
| `CONSOLE_PERSONAL_TASKS_STORE_PATH` | `<CONSOLE_PERSONAL_STORE_PATH>.tasks.json` | Optional dedicated task snapshot override in `file` mode. |
| `CONSOLE_PERSONAL_TRACKER_STORE_PATH` | `<CONSOLE_PERSONAL_STORE_PATH>.tracker.json` | Optional dedicated tracker snapshot override in `file` mode. |
| `CONSOLE_PERSONAL_STALE_HOURS` | `168` | Number of hours since the last item update before the desk is marked stale. Stale items can still be reviewed or updated. |

Access requires a same-origin browser request and a tailnet login from the Console's trusted ingress. Do not enable trusted tailnet headers on an untrusted ingress.

To disable or roll back, immediately unset `CONSOLE_PERSONAL_ENABLED` or set it to `false` and restart the Console server. The running process does not reload environment variables. Once restarted, the API refuses reads and writes without opening the store; verify that a fresh load of `/personal` shows the disabled notice. Disabling the desk does not delete an existing file store.

## Data lifetime

- `ephemeral-memory`: a nonpersistent preview. Records are kept in server memory only and cleared on every restart. The UI explicitly shows that lifetime.
- `isolated-file`: records persist only at the configured JSON file path. Writes are atomic and serialized within one server process; this is a single-writer store, not shared storage. It never mixes records with existing Console feeds or stores. The UI identifies the isolated-file lifetime.

Invalid stored data is reported as invalid, and an inaccessible store is reported as unavailable. Neither is presented as an empty desk.

## Source boundary

Admission denies by default: only the exact scope `manual` is accepted. Missing, unknown, mixed, and legacy scopes are rejected before any adapter, index, fetch, log, or store call. Updates cannot change the source scope or claim a client identity. Rejections return fixed, redacted errors rather than echoing input or private records. The Personal API sends `Cache-Control: no-store, private` on both successful and failed responses.

## Server APIs

- `GET /api/personal/tasks` lists task records; `GET /api/personal/tasks/:id` reads one. `POST /api/personal/tasks` records a manual task with a title, an idempotency key, and `sourceProvenance: { "kind": "manual", "sourceId": "console" }`. Per-task POST actions are `claim`, `confirm-commitment`, `block`, and `verify`. Claims have a lease; verification requires its token, a current revision, evidence, and confirmation of proposed commitments. After a restart, `POST /api/personal/tasks/recover` explicitly recovers expired claims. Nothing runs or recovers on a schedule.
- `GET /api/personal/tracker` lists tracker records. `GET /api/personal/tracker/decisions` returns decision cards and reminder proposals only; optional `asOf` (ISO instant) and `timeZone` (IANA name) default to the current time and UTC. `POST /api/personal/tracker/items` adds a manual record. Under `/api/personal/tracker/items/:id`, use PATCH `dates` to correct dates and POST `observations`, `snooze`, `confirm-refund`, or `close` for manual updates. A proposed reminder never triggers delivery.

All routes use the same owner gate. They do not accept a submitted owner or use external data sources. Keep the three file stores separate and use one Console process per snapshot. In Console, **Personal → Tasks** lists tasks and their evidence, claims, and commitments, and offers manual lifecycle controls. **Personal → Tracker** shows decision categories and lets the owner add and maintain items manually. Its reminder proposals are for review only; the Tracker screen does not send them externally.
