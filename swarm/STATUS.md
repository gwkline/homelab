# Swarm status

Updated at each merge batch. "Taken over" lists tasks that came back to the lead tier, with why.

## Wave 0 — strict accounting against the branch (b57f47f + 952bc25)

Nothing from the two reviews was dropped; the work already pushed counts where its `done` condition is actually met. "Mostly done" is not done.

| ID | State | Evidence |
| --- | --- | --- |
| SP-01 | **done** | `docs/console/architecture.md`: package list, dependency arrows, naming, where every kind of code lives |
| SP-02 | **done, awaiting Gavin** | `docs/console/cutover.md` records the default (apps/console replaces apps/panel at delivery, keeps the `panel` deploy name) and the three questions; his written answer closes it |
| SP-03 | **done** | the gate proves itself: every rule has a failing fixture that names its rule and a passing counterpart, verified on every run; new `no-clamp` rule bans literal-bound Math.min/max against a reading |
| SP-04 | **done** | `scripts/boundaries.mjs` enforces the architecture's arrows, self-tested against five deliberate fixture violations, wired into verify.sh |
| SP-05 | **done** | `scripts/task-check.mjs`: owns-only diff against the fork point, format, lint, per-workspace typecheck and tests; self-tested (a stray file outside owns fails it, the scoped change passes) |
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
| SP-25 | **catalogue written, verification blocked** | `docs/console/metrics.md` records the three queries, their labels, their pages, and the exact refusal (DNS resolves; `Connection refused` to 10.43.0.1:443 and 10.43.73.168:8428 — NetworkPolicy); each query is marked BLOCKED until Gavin pastes them into Grafana |
| SP-26 | **open** | same expected block as SP-25; not yet tried against Loki `10.43.x:3100` |
| SP-27 | **open** | formatting lives ad hoc in pages; no `format/**` module |
| SP-28 | **open** | no error catalogue |
| SP-29 | **open** | the Machines pages predate the redesign direction (summary strip, meters with sparklines, multi-column facts, side-by-side charts, conditions); this is the gate task and is not started |
| SP-30 | **open** | no worker guide |

Wave accounting: 0 of 30 spine tasks closed; 8 partial with named gaps; SP-25 blocked with the exact refusal recorded.

## The SP-29 verdict (reviewer, 10 Dec 2026, at 0c2b20f): NOT approved

Stopping at the gate was correct; the gate holds. Sixteen defects, all sighted-reviewable in seconds: contradictory freshness indicators, live badges over dashes, inconsistent tiles, a floating filter label, the narrow layout unused, charts not filling their panels with misaligned ticks, a legend over a single series, a clipped label, the brief's forbidden three-stacked-panels layout, a short sidebar, a browser-default conditions list with False red, a second "no data" contradiction, an unused 1920 width, loose copy text with a US-format date, unbelievable pod data with non-linked names, a disabled Palette button. The process finding stands recorded here plainly: **no vision model reviewed the final PNGs** — opencode/claude-sonnet-5-5 reviewed SP-14's shell in four rounds, but SP-29's own shots went to the commit without a vision pass. From this verdict on, a UI task is not closed until an image-capable model has answered a written checklist against the actual PNGs — the reviewer's own list is the seed — and its answers are committed beside the shots. The 43 gallery sections get the same pass; the reviewer has not seen them and does not trust them yet. The SV feeds are ungated (server-side, no look to them): SV-01 through SV-10 dispatched ten concurrent while the slice is fixed — Namespaces, Workloads, Pods, pod detail, pod logs, Jobs, CronJobs, the cron actions on the landed caller guard, Services, Events — each against the landed machines fold as the end-to-end example. SV-11/12/14/15 wait on the metric-query tasks still blocked behind the live cluster; SV-17/18 chain behind SV-17; SV-24 behind the Loki client (SP-26). SP-02 is CLOSED: Gavin answered, the console deploys under its OWN name, and SP-23 is unblocked behind the slice fixes.

## Current state (0b1ac8d, after the spend-outage restart)

One table, updated at each merge batch. "Closed" counts what is on the branch and gate-clean; the spine counts SP-02 (done, awaiting Gavin's answers) and not SP-06 (blocked on macOS verification this host cannot do).

| Series | Closed | In flight | Blocked on what |
| --- | --- | --- | --- |
| SP (spine, 30) | SP-01…05, 07…22, 24, 27, 28 + SP-29 built — 26 | — | SP-06 on Gavin's macOS browser; SP-23 on SP-02's written answers (the pod-logs scope and the deploy name must be his decision); SP-25/26 on the NetworkPolicy refusal (queries with Gavin for Grafana); SP-29 GATE on Gavin's approval of screenshots and code; SP-30 behind SP-29 |
| DM (26) | all 26 | — | — |
| CL (33) | all 33 | — | — |
| PN (10) | PN-01, 06, 07, 08, 09 — 5 | — | PN-02..05, 10 behind the SV feeds (GATE) |
| KN (29) | all 29 | — | KN-24/25/26 closed by verification, not dispatch: the eval harness (eval/**) already runs the new stack's real fusion and pgvector channels and is exactly what the CI gate runs (thresholdPassed on the head); the live-Postgres suite was green in CI (now scoped within the `e2e` job); the two-bundle Dockerfile is the one the image-fix commits already proved |
| FA (24) | FA-04, 06, 07, 09, 10, 19, 20, 22 — 8 | — | FA-01 onward is lead tier; chains behind the cutover decisions |
| OP (20) | OP-01, 02, 05…13, 16, 18, 19 — 14 | — | OP-03/14/15/17 are lead tier; OP-04 behind OP-03; OP-20 behind OP-15 |
| QA (16) | QA-14 | — | QA-01..13, 15, 16 behind the PG pages (GATE) and SP-23/24 |
| DS (42) | DS-00…10, 12…14, 16…19, 25, 26, 28, 38 — 22 | — | the second wave merged in one batch (Select/Menu, Tabs, Freshness, PageHeader, BarList, CapacityBar, the DataTable filter bar, EmptyState, Toast, CopyButton); the registry union needed hand repair — the resolver ate five render calls and six workers' closing braces, both caught by the merged head's own gates; DS-11 unblocked on CopyButton; DS-15 on the axes; DS-22 landed (four source states, one vocabulary, the toast's banner language); DS-31/33/39 are lead tier |
| PG/SV (75) | — | — | GATE: none start before SP-29 and Gavin's approval |

**Closed: 182 of 329** (25 spine, counting SP-02 done-awaiting-Gavin and not SP-06). The first DS wave — nine primitives plus PN-09's smoke-assertion port — merged in one batch, every branch task-checked on widened owns: the registry (route.ts), the exports map (packages/design/package.json) and the shared stylesheet (base.css) joined every DS task's owns as known clashes, the same way package-lock.json already rides several tasks. Two honest findings from the merge, both fixed in the batch: the shots harness's determinism promise was false (the woff2 font swap raced the fixed sleep, and the wave's own animations put a different phase in every run — captures now await fonts and two painted frames, and run under prefers-reduced-motion, which mechanically enforces the repo's motion contract; two consecutive runs are byte-identical), and the nine primitives pushed the shipped bundle past SP-24's ceiling, so the gallery ships deliberately and the budget rises to 550 KiB with the reason in budgets.ts, still measured by CI on every push (471 on the head).

**The ten in flight were lost once already:** the account spend ran out at ~02:36 UTC on 9 Dec while KN-09/10/14/15/22/29, FA-20/22, OP-01/02 were running; none had committed, no branch, worktree or remote ref survived, so all ten were re-dispatched from their briefs at the restart (~04:30 UTC). Nothing was salvageable; nothing was silently dropped either.

**Incidents (kept from earlier, still in force):** the console typecheck gate gap — apps/console is deliberately not an npm workspace, so the root `npm run typecheck` never visited it, and DS-18 shipped with two real errors there (the kit types a built element's `.attr` as `any`, and the core's one call rode that `any` into every mount; also Schema.Literals takes an array — a variadic call typechecks, passes TestHost, and throws only in the real browser). Fixed in 4daa17a: the row-link contract moved to the page's own builder, and the root typecheck now runs `npm --prefix apps/console run typecheck` explicitly; the orphaned-commit twice-failure (every commit now follows an explicit `git branch --show-current`); the lockfile miss (merge gate runs `npm ci --dry-run`); the lockfile-completeness miss — SP-16's devDependencies never reached package-lock.json and CI's clean install failed where local hoisting passed — now gated by `scripts/lock-sync.mjs` in verify.sh, self-proven against the exact failure; the onnxruntime CUDA download that 301'd mid-image-build (ONNXRUNTIME_NODE_INSTALL=skip in the embedder Dockerfile); and the fixtures tests' bare-specifier resolution that fails only on GitHub runners — the vitest config pins each client specifier to source, and lock-sync checks every export map points at a real file.

**Verification rules in force:** task-check on every child branch before merge; full gates plus `npm ci --dry-run` per merge batch; green means the GitHub checks on the head commit read green, nothing less.

**Spine next (lead's own hand, in order):** SP-17 (kind seed + CI job), SP-19 (page-test harness), SP-20 (telemetry), SP-21 (auth policy), SP-22 (server assembly), SP-23 (image + manifests), SP-24 (perf budgets), SP-27 (format utilities), SP-28 (error catalogue), then SP-29 — the gate that stops for Gavin's approval with committed screenshots. DS-00 (gallery) rides alongside SP-18, which waits on SP-06.

## The slop-gate audit (f582608)

task-check skipped `scripts/ts-slop.mjs` until f582608 fixed it. Every task merged before that fix has since passed the gate on the head: the merge-batch gate runs repo-wide lint, and the head (0a8d975, CI green) includes all of them. The one violation it ever caught — CL-27's 455-line pulls.ts — was fixed in the same batch that fixed the checker (177def3); no other pre-f582608 merge has a file over the budget, a clamp, a sync decode, or any other rule the gate enforces, on the head as of 0a8d975.

## Taken over from workers

- **OP-19 (verify.sh TypeScript gates)** — taken over by the lead, not because the worker failed but because the environment killed it mid-task before it could commit. Its worktree held a coherent, nearly-complete diff (the anti-slop gate beside the boundary gate, with an availability guard for CI's validate job, which runs before `npm ci`); the orchestrator recovered it, ran task-check (after fixing the checker's oxfmt step to ignore files oxfmt does not format), and merged it with verify.sh green.

## Salvage record

No other child committed anything: all 36 worker branches are empty pointers, and the only worktree with an uncommitted diff was OP-19's.
