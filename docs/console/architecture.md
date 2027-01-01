# Console architecture

The map of the rebuild: which package owns which kind of code, which way dependencies may point, and where a new thing goes. Every task in `swarm/tasks.json` names its paths from this document. If a task seems to need a path that is not here, stop and tell the lead; do not invent a new location.

## Package list and allowed dependency directions

Arrows read "may import". Anything not listed is forbidden; the `scripts/ci/boundaries.ts` gate (SP-04) enforces this list mechanically.

```
effect                      (imported by everything; nothing imports us from it)
packages/domain        →    effect and Node built-ins
packages/api           →    packages/domain
packages/fixtures      →    packages/domain
packages/design        →    packages/domain, packages/api   (CSS + primitives only)
packages/k8s           →    packages/domain
packages/victoriametrics →  packages/domain
packages/loki          →    packages/domain
packages/github        →    packages/domain
packages/pg            →    effect only
packages/config        →    effect only
packages/process       →    effect only
packages/telemetry     →    effect only
apps/console/web       →    packages/design, packages/api, packages/domain
apps/console/server    →    packages/api, packages/k8s, packages/victoriametrics,
                            packages/loki, packages/github, packages/telemetry
apps/console/e2e       →    nothing (it drives a browser against a URL)
apps/knowledge         →    packages/domain, packages/pg, packages/process
apps/knowledge-embedder →  packages/domain
```

Hard rules the gate also checks:

- `apps/console/web` never imports `apps/console/server` (or any `.server.` path); the two sides meet only in `packages/api`.
- No client package (`k8s`, `victoriametrics`, `loki`, `github`, `pg`) imports another client package. Compositions happen in apps.
- `packages/design` never imports app code. It renders data it is handed; it fetches nothing.
- `packages/domain` may use `effect` and Node built-ins. It may not import other workspaces.

## Where each kind of code lives

### A domain schema — `packages/domain/src/<thing>.ts`

One file per aggregate, named for the thing (`pod.ts`, `job.ts`, `cron.ts`). Every enumerated field is a `Schema.Literals([...])`, never a bare string. The test sits at `packages/domain/tests/<thing>.test.ts` and asserts real API samples decode. Formatting helpers that are pure data-shaping live with their schema; anything rendered lives in design.

### A Kubernetes kind — `packages/k8s/src/kinds/<kind>.ts`

The decoder for one resource kind plus its registration in the `watchKind` registry (`packages/k8s/src/registry.ts`, SP-11). The live watch machinery lives once in `packages/k8s/src/watch-kind.ts`; a kind file never opens a connection itself. Tests at `packages/k8s/tests/<kind>.test.ts`, fixture objects at `packages/fixtures/src/kinds/<kind>.ts`.

### A boundary client — `packages/<client>/src/`

`<client>.ts` defines the service tag and its member signatures; `live.ts` the HTTP layer, decoded with `Schema` at the edge and typed errors in `errors.ts`; `fake.ts` an in-memory layer answering the same shapes for tests and dev. Query catalogues (SP-25, SP-26) live under `src/queries/` with one file per page's questions.

### An RPC contract — `packages/api/src/<thing>.ts`

One `RpcGroup` per resource family, shared by server and web. Small collections use the `Live<A>` envelope (status, lastUpdatedAt, since); large ones use `Change<A>` deltas (SP-08). Payload and success schemas come from `packages/domain`; the api package defines no business logic. Typed errors are declared here and catalogued in `packages/api/src/errors/` (SP-28).

### A server feed — `apps/console/server/src/feeds/<thing>/`

The generic `feed` module (SP-09) does watch → fold → broadcast; one feed composes it: which watch, which fold, which envelope. A feed never talks HTTP itself and never formats for the UI. A mutating RPC declares the caller middleware (SP-21) — the check fails otherwise.

### A design primitive — `packages/design/src/<name>/`

One folder per primitive: the builder functions in `index.ts` (or `core.ts` for DataTable's sub-modules), CSS beside the tokens, states (loading, empty, error, stale) rendered by the primitive itself. Every state a primitive can be in appears in the gallery (`apps/console/web/src/gallery/<name>.ts`). Raw sizes and colours in code are forbidden — everything through `tokens.css` (checked by the anti-slop gate).

### A page — `apps/console/web/src/pages/<area>/<name>/`

Pages are built only from design primitives and the data conventions (SP-10); they never touch a client service directly. Each page module exports its route, nav entry and page component; the registry index (SP-12) composes them, and no page task edits `app.ts`. E2E specs at `apps/console/e2e/<area>-<name>.spec.ts`.

### A port from the old stack — keep the old tests

Ports live where the new code lives (`apps/knowledge`, `packages/*`). Shared domain behavior is tested at its owning package boundary. Retired Panel behavior does not constrain Console features.

## File naming

- Modules are lowercase, hyphenated: `pod-logs.ts`, not `podLogs.ts`.
- One export per file where feasible; a barrel index only where a package's surface is genuinely wide.
- Tests mirror the source path: `src/foo.ts` ↔ `tests/foo.test.ts`.
- Fakes and fixtures live with their package, never in an app.
- Entry points are `main.ts` (production), `dev.ts` (fixture mode); shared assembly in `server.ts` beside them.
- Fixture mode serves an in-memory Immich library on `/photos`. Like the live route it answers only the Photos owner: set `CONSOLE_PHOTOS_OWNER=fixture`.

## Photos owner setup

The public Console deployment does not opt in to the Photos owner or Immich connection. After the [Photos pilot](../../deploy/photos/README.md) has been separately approved and provisioned, configure the `agents/console` Deployment through a private operator-managed overlay:

- Set `CONSOLE_PHOTOS_OWNER` to the **Console account name** (the left side of `name=tailnet-login` in the `users` file), not the tailnet login or Immich username. The existing `console-auth/users` 1Password field supplies that file via the `console-auth` ExternalSecret and the read-only `CONSOLE_AUTH_DIR` mount. Keep both the name binding and login private; use a Secret reference rather than a literal in the public Deployment or a ConfigMap.
- Set `CONSOLE_IMMICH_URL` to the Immich base URL, without `/api` (the server adds it). For an in-cluster connection, use the private Service at `http://immich-server.photos.svc.cluster.local:2283`. Supply `CONSOLE_IMMICH_API_KEY` via `secretKeyRef` from a 1Password-backed ExternalSecret in `agents`, following the [secrets inventory](../secrets-inventory.md). Use a dedicated key for the intended Immich user's library, scoped to the album, asset, and user operations the Console needs; do not use an admin-wide key. Leave the Photos-only secret store restricted to `photos`. The proxy sends the key server-side only.
- Keep the Photos `default-deny` policy. Add a Console egress grant selecting `app: console` in `agents` and allowing TCP 2283 to `app: immich-server` in `photos`, and the matching Immich ingress grant selecting only those Console pods as its source. Use namespace and pod selectors together on each peer. Preserve Console's TCP and UDP 53 access to CoreDNS in [`console-kube-api`](../../deploy/console/base/networkpolicy.yaml) so it can resolve the service. Neither Photos grant allows access to database or cache pods. The [public Photos base](../../deploy/photos/base/networkpolicy.yaml) does not grant inbound access to Immich. Keep family access through Immich, not through Console.

### Private preflight

1. Before opting in, review the rendered private Deployment and NetworkPolicies locally. Confirm the secret references resolve to the intended entries and, in the private credential manager, check that the configured owner name appears exactly once in the `users` file and binds to the intended login. Check that the login does not map to another Console account. Do not print Secret data, the users file, or browser identity headers in a shared log. Environment changes require a reviewed Console rollout before the new values take effect.
2. After an approved rollout, open Console through its trusted Tailscale ingress in the intended owner's browser session. Use the browser's Network panel to inspect the same-origin `/api/photos/capacity` request from Overview. A `403` with `{"state":"denied"}` is deliberately identical for missing owner configuration and unauthorized sessions. If the private binding checks out, verify the active Tailscale account, the ingress's identity forwarding and the same-origin request; do not spoof headers, use a bearer token, or weaken the gate. A `200` with `state: "unknown"` means the owner check passed but no valid disk reading is available. A stale reading is reported separately.
3. Once capacity returns `200`, use the same browser session on `/photos` to inspect `/api/photos/immich/status`. `ready` confirms the proxy can reach Immich and read albums; `unconfigured` points to the URL/key wiring, `rejected` to key validity or permissions, and `unreachable` to the backend, DNS, network path or an invalid backend response. Check the Immich workload and the two network grants privately. Capacity reads local evidence, so a valid capacity response is not proof Immich is up.

## Personal reminder inbox

The Reminder inbox panel on `/personal` shows opaque references and delivery state. Refreshing lists fallback items; receipt and read are explicit separate actions. A provider's acceptance is not proof that a reminder was received.

The inbox API is disabled by default. For an approved local rehearsal, set `CONSOLE_PERSONAL_OWNER` to the unique named Console user and `CONSOLE_PERSONAL_REMINDERS_ENABLED=true` in a trusted, same-origin Console setup. Unset the enable flag (or set it to `false`) to disable inbox reads and acknowledgments again. The assembled Console has an empty in-memory inbox and no event source, primary provider, or dispatcher; the delivery and restart rehearsals use synthetic events and an explicitly reloaded outbox snapshot in tests, not durable production records.

## Personal knowledge preview

The Personal knowledge panel on `/personal` uses owner-only, non-cacheable `GET /api/personal/knowledge/status` and `POST /api/personal/knowledge/search`. While open, it rechecks index freshness every 30 seconds without rerunning the search. It shows freshness, verification time and lag separately from search results, with citations to the source, record, version, revision and line range. Queries are in the POST body, not the URL or diagnostics.

The preview is disabled by default. In an approved local rehearsal, set `CONSOLE_PERSONAL_KNOWLEDGE_ENABLED=true` with the same trusted, same-origin owner configuration as the inbox; unset the flag to turn it off. The assembled Console starts with no verified snapshot. Only tests seed and sync the isolated synthetic index. The preview cannot read the shared Knowledge index or trigger sync, import or migration. No deployed settings are changed.

## Manual travel page

`/personal-travel.html` is off unless `CONSOLE_PERSONAL_OWNER` names one Console user; unset it to turn the page off again. The server only answers the access check. Trips, references and commitments live in the open tab and are lost on reload or close, so there is nothing to migrate or delete. The variable is not set in deployed values.

## Conventions the gates check

- Decode with `Schema` at every boundary; `JSON.parse` and `decodeUnknownSync` only inside `decode.ts` boundary helpers.
- No invented numbers: a missing reading is absent (`undefined` in a decoded struct), an impossible one is an issue, never a clamp.
- No `any`, no type assertions, no lint suppressions without a `// slop:` marker and a written reason.
- No raw pixel or colour values outside `tokens.css` and `fonts.css`.
- Errors are tagged and catalogued; no raw message reaches the UI.
