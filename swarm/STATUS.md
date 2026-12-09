# Swarm status

Updated at each merge batch. "Taken over" lists tasks that came back to the lead tier, with why.

## Wave 0 — strict accounting against the branch (b57f47f + 952bc25)

Nothing from the two reviews was dropped; the work already pushed counts where its `done` condition is actually met. "Mostly done" is not done.

| ID | State | Evidence |
| --- | --- | --- |
| SP-01 | **open** | `docs/console/architecture.md` does not exist |
| SP-02 | **open** | `docs/console/cutover.md` does not exist; the apps/console default is recorded in the task list, not the doc Gavin can overrule |
| SP-03 | **partial** | ts-slop already bans `JSON.parse` outside boundary files and `Date.now`/`Date.parse`; missing: `decodeUnknownSync` ban, complexity count in generator bodies, raw-value check in CSS, numeric-clamp ban, and the failing/passing fixture set |
| SP-04 | **open** | no `scripts/boundaries.mjs` |
| SP-05 | **open** | no `scripts/task-check.mjs` |
| SP-06 | **partial (b57f47f)** | Inter + JetBrains Mono self-hosted as woff2 in `packages/design/src/fonts/`, loaded by the app, verified in the headless browser (both faces render, data cells mono); missing: a preload link, and macOS verification, which this host cannot do — needs Gavin's browser or a macOS runner |
| SP-07 | **open** | tokens v1 only; no contrast test |
| SP-08 | **partial (e063916 area)** | `MachinesWatch`/`PodsWatch` carry status/lastUpdatedAt/since for machines and pods, but the generic `Live<A>`/`Change<A>` contracts and the client fold helper do not exist |
| SP-09 | **partial** | the machines fold does watch→fold→broadcast with status and dropping PubSubs, but it is machines-specific; the generic `feed/**` module does not exist |
| SP-10 | **open** | query services exist per page; no `web/src/data/**` conventions module |
| SP-11 | **open** | `watchNodes`/`watchPods` are hand-written; no `watchKind` registry |
| SP-12 | **open** | routes and shell are hand-wired in `app.ts` |
| SP-13 | **open** | no icon set |
| SP-14 | **open** | current shell is the exemplar sidebar; no top bar, no 1920 layout |
| SP-15 | **partial (e063916)** | a believable seeded fixture exists (5 machines, work-hours rhythm, no-PVC node, filling disk) but lives inside `packages/k8s/fake.ts` and `packages/victoriametrics/fake.ts`, not `packages/fixtures/src/**`, and the named scenarios (node-down, disk-full, metrics-outage, api-denied as selectable states) do not exist |
| SP-16 | **open** | in-memory fakes only; no fake HTTP servers for k8s/VM/Loki/GitHub serving one fixture world |
| SP-17 | **open** | no kind manifests, no CI job (playwright pinned in package.json only) |
| SP-18 | **open** | playwright + axe pinned but no harness, no `npm run shots` |
| SP-19 | **open** | no page-test harness |
| SP-20 | **open** | `@effect/opentelemetry@4.2.1` pinned but unused |
| SP-21 | **partial (b280600)** | caller middleware ported and tested (bearer re-read per call, explicit tailnet trust, cross-site refusal, typed Unauthorized); missing: the `auth/**` path this task owns, and the test that fails when a mutating RPC is declared without the middleware (no mutating RPC exists yet) |
| SP-22 | **partial (b280600)** | `server.ts` assembly with CONSOLE_PORT, readyz that fails when the fold is not live, SIGTERM graceful drain verified; missing: static serving of the built web app |
| SP-23 | **open** | no Dockerfile, no manifests |
| SP-24 | **open** | no budget tooling |
| SP-25 | **blocked (evidence recorded)** | live verification refused: the API Service `10.43.0.1:443` and VictoriaMetrics `10.43.73.168:8428` both refuse connections from this pod (DNS resolves, the data plane refuses — NetworkPolicy). The catalogue `docs/console/metrics.md` still has to be written with the refusal and the three queries for Gavin to run in Grafana |
| SP-26 | **open** | same expected block as SP-25; not yet tried against Loki `10.43.x:3100` |
| SP-27 | **open** | formatting lives ad hoc in pages; no `format/**` module |
| SP-28 | **open** | no error catalogue |
| SP-29 | **open** | the Machines pages predate the redesign direction (summary strip, meters with sparklines, multi-column facts, side-by-side charts, conditions); this is the gate task and is not started |
| SP-30 | **open** | no worker guide |

Wave accounting: 0 of 30 spine tasks closed; 8 partial with named gaps; SP-25 blocked with the exact refusal recorded.

## Waves 1-8

Not started: every wave waits on the spine or on SP-29 approval. Dispatch begins when SP-01, SP-03, SP-04 and SP-05 land.

## Taken over from workers

None yet.
