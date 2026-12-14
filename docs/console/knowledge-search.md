# Console Knowledge search

The Console's Knowledge page sends an explicit search request through its authenticated server RPC. It uses only `POST /v1/search`; it does not ingest documents or generate answers. Search text stays in memory for the active page and is not put in the route, browser storage, telemetry, or logs. Result content is rendered as text, and links are emitted only for validated GitHub citations.

The feature remains unconfigured until the Console server is wired with all three settings:

- `CONSOLE_KNOWLEDGE_API_BASE`: trusted retrieval API origin, configured by an operator and restricted to an HTTP(S) origin with no path or credentials.
- `CONSOLE_KNOWLEDGE_NAMESPACE`: one fixed namespace for this Console instance; the browser cannot choose a namespace.
- `CONSOLE_KNOWLEDGE_API_TOKEN`: a server-side search-only token mounted by the deployment operator.

No deployment, Secret mount, network policy, or access policy is included here. Before rollout, an operator must arrange those settings through the existing deployment process and verify that the token can call only the intended search route and that the fixed namespace is appropriate. Until then the page reports that search is not configured. The server bounds concurrency, request timeout, response bytes, projected hit count, citation lengths, and excerpt lengths; the retrieved excerpts may still contain sensitive indexed text, so access to the Console and retrieval token must remain restricted.
