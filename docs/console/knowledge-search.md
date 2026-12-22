# Console Knowledge corpus manager

The Console's Knowledge page shows indexed sources, document and chunk counts, last sync, active jobs, and the latest error. Authorized operators can confirm a GitHub source sync and follow its job status. Non-GitHub sources are imported separately. The Test retrieval section sends an explicit search request; it does not generate answers. Search text stays in memory for the active page and is not put in the route, browser storage, telemetry, or logs. Result content is rendered as text, and links are emitted only for validated GitHub citations.

The home deployment configures all three settings:

- `CONSOLE_KNOWLEDGE_API_BASE`: the cluster-internal retrieval Service on port 3000.
- `CONSOLE_KNOWLEDGE_NAMESPACE`: `personal`, fixed server-side; the browser cannot choose a namespace.
- `CONSOLE_KNOWLEDGE_API_TOKEN`: the `knowledge-search-token` Secret, populated from its matching 1Password item. The Secret is optional so an unprovisioned installation stays available and reports that search is unconfigured.

The existing token can search, list sources, request a GitHub sync, and read a job only within `personal`. It cannot publish versions or submit raw content. Retrieval derives the corpus from its own settings and forwards management to explicitly scoped ingest endpoints; callers cannot override the scope. Dedicated NetworkPolicy rules still allow the Console to reach only the retrieval pods on TCP 3000. Do not substitute the admin token.

Sync also requires the signed-in Console user to be listed in `agents/console-action-actors`, as with [other Console actions](actions.md). Requests and outcomes go to the existing Activity audit. Apply the new `console-knowledge-audit` Role and RoleBinding from `deploy/console/base/action-rbac.yaml` before enabling sync; without them the Console fails closed. Both Knowledge service images must be updated for management to work.

The server bounds concurrency, request timeout, response bytes, projected hit count, citation lengths, and excerpt lengths; retrieved excerpts may still contain sensitive indexed text, so access to the Console and retrieval token must remain restricted.
