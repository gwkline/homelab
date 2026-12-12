# Console architecture

The map of the rebuild: which package owns which kind of code, which way dependencies may point, and where a new thing goes. Every task in `swarm/tasks.json` names its paths from this document. If a task seems to need a path that is not here, stop and tell the lead; do not invent a new location.

## Package list and allowed dependency directions

Arrows read "may import". Anything not listed is forbidden; the `scripts/boundaries.mjs` gate (SP-04) enforces this list mechanically.

```
effect                      (imported by everything; nothing imports us from it)
packages/domain        →    effect only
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
packages/factory-core  →    packages/domain, packages/github
packages/telemetry     →    effect only
apps/console/web       →    packages/design, packages/api, packages/domain
apps/console/server    →    packages/api, packages/k8s, packages/victoriametrics,
                            packages/loki, packages/github, packages/telemetry
apps/console/e2e       →    nothing (it drives a browser against a URL)
apps/knowledge         →    packages/domain, packages/pg, packages/process
apps/knowledge-embedder →  packages/domain
apps/factory            →  packages/factory-core, packages/domain, packages/process
```

Hard rules the gate also checks:

- `apps/console/web` never imports `apps/console/server` (or any `.server.` path); the two sides meet only in `packages/api`.
- No client package (`k8s`, `victoriametrics`, `loki`, `github`, `pg`) imports another client package. Compositions happen in apps.
- `packages/design` never imports app code. It renders data it is handed; it fetches nothing.
- `packages/domain` imports `effect` only. No schemas in any other package may be imported by it.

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

Ports live where the new code lives (`apps/knowledge`, `apps/factory`, `packages/*`). The old test file is ported FIRST and must pass against the new code before behaviour moves (see the dispatch rules). Ported shell tools keep their exit codes; where behaviour cannot be proven identical, the task says so and the old tool stays.

## File naming

- Modules are lowercase, hyphenated: `pod-logs.ts`, not `podLogs.ts`.
- One export per file where feasible; a barrel index only where a package's surface is genuinely wide.
- Tests mirror the source path: `src/foo.ts` ↔ `tests/foo.test.ts`.
- Fakes and fixtures live with their package, never in an app.
- Entry points are `main.ts` (production), `dev.ts` (fixture mode); shared assembly in `server.ts` beside them.

## Conventions the gates check

- Decode with `Schema` at every boundary; `JSON.parse` and `decodeUnknownSync` only inside `decode.ts` boundary helpers.
- No invented numbers: a missing reading is absent (`undefined` in a decoded struct), an impossible one is an issue, never a clamp.
- No `any`, no type assertions, no lint suppressions without a `// slop:` marker and a written reason.
- No raw pixel or colour values outside `tokens.css` and `fonts.css`.
- Errors are tagged and catalogued; no raw message reaches the UI.
