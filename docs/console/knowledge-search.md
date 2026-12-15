# Console Knowledge search

The Console's Knowledge page sends an explicit search request through its authenticated server RPC. It uses only `POST /v1/search`; it does not ingest documents or generate answers. Search text stays in memory for the active page and is not put in the route, browser storage, telemetry, or logs. Result content is rendered as text, and links are emitted only for validated GitHub citations.

The home deployment configures all three settings:

- `CONSOLE_KNOWLEDGE_API_BASE`: the cluster-internal retrieval Service on port 3000.
- `CONSOLE_KNOWLEDGE_NAMESPACE`: `personal`, fixed server-side; the browser cannot choose a namespace.
- `CONSOLE_KNOWLEDGE_API_TOKEN`: the `knowledge-search-token` Secret, populated from its matching 1Password item. The Secret is optional so an unprovisioned installation stays available and reports that search is unconfigured.

The retrieval service enforces `personal` for this search-only token, including when a request omits a namespace, and rejects non-search routes. Dedicated NetworkPolicy rules permit the Console to reach only the retrieval pods on TCP 3000. Provision the real token in 1Password and verify the scoped retrieval image is running before making the Secret available; do not substitute the admin token. Verify same-namespace search, other-namespace denial, and non-search denial before considering this enabled.

The server bounds concurrency, request timeout, response bytes, projected hit count, citation lengths, and excerpt lengths; retrieved excerpts may still contain sensitive indexed text, so access to the Console and retrieval token must remain restricted.
