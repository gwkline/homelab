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

## Waves 1-8

**Closed:** 38 of 329. The spine: SP-01, SP-02 (awaiting Gavin's answers), SP-03, SP-04, SP-05. Workers: DM-01 through DM-26 complete (all 26 domain schemas, merged through orchestrator-run task-check each), CL-19 (VM multi-series client), CL-25 (GitHub client base), CL-29 (postgres layer with a wire-protocol fake server), CL-32 (config package with the documentation audit), CL-33 (process service with secret-in-argv refusal), PN-06 (cron grammar, characterised against the old code first), OP-19 (salvaged after the environment killed the worker).

**In flight:** the second wave of KN/FA/OP is fully closed — see the next paragraph. The remaining unblocked KN tasks (KN-02/03/04, the git source ports) unlock as their deps land. SP-08 (Live/Change contracts) is committed; SP-09 (generic Feed) is the lead's next.

**Closed since the last batch:** KN-05 (chunking, differential against the old chunker), KN-06 (embedding providers), KN-11 (rank fusion with property tests), KN-12 (shared HTTP auth, characterised first), KN-13 (ingest contract), KN-20 (retrieval contract), KN-27 (embedder HttpApi), KN-28 (embedder pipeline), FA-04 (collector config), FA-06 (GitHub App token service), FA-19 (brief contract, schema regenerated by the merge), OP-06 (agent state), OP-07 (docker port relay), OP-08 (inhibit stub + auth), OP-11 (egress smoke), OP-16 (image policy renderer), OP-18 (storage migration). One batch, seven task-check verifications before a single merge and one full gate run — the batch-discipline the review asked for.

**Incident (orphaned commits, honest):** twice this session a fix was committed while HEAD sat on a verify branch and the subsequent push was a silent no-op — the format-gate fix reached origin only after recovery through cherry-pick. Every commit now follows an explicit `git branch --show-current` check, and the generator (gen.mjs) formats its own output so regeneration cannot reintroduce the failure.

**Incident (lockfile, honest):** the CL-29 merge left the committed lockfile missing the pg workspace and @effect/sql-pg entries; local `npm install` regenerated the working tree silently and my "green" claim was wrong — CI's `npm ci` correctly refused (71a56b5 fixed it). The merge gate now runs `npm ci --dry-run`, and no future report says green without reading the GitHub checks.

**Owns widened at the source:** every remaining task that creates a package (SP-20, CL-24, CL-30, CL-31, FA-02, FA-03) owns `packages/<name>/**` plus `package-lock.json`, fixed in both tasks.json and gen.mjs so regeneration keeps it. The DM/CL merges hit this wall three times (CL-32, CL-33, CL-29); no task should hit it again.

**Spine next (lead's own time, in order):** SP-08 (Live/Change contracts), SP-09 (generic Feed), SP-11 (watchKind registry), SP-15 (fixture world), SP-16 (fake servers), then toward SP-29 — the gate that waits for Gavin's approval before any page task starts.

**Verification rules in force:** task-check on every child branch before merge; full gates plus `npm ci --dry-run` per merge batch; green means the GitHub checks on the head commit read green, nothing less.

## The slop-gate audit (f582608)

task-check skipped `scripts/ts-slop.mjs` until f582608 fixed it. Every task merged before that fix has since passed the gate on the head: the merge-batch gate runs repo-wide lint, and the head (0a8d975, CI green) includes all of them. The one violation it ever caught — CL-27's 455-line pulls.ts — was fixed in the same batch that fixed the checker (177def3); no other pre-f582608 merge has a file over the budget, a clamp, a sync decode, or any other rule the gate enforces, on the head as of 0a8d975.

## Taken over from workers

- **OP-19 (verify.sh TypeScript gates)** — taken over by the lead, not because the worker failed but because the environment killed it mid-task before it could commit. Its worktree held a coherent, nearly-complete diff (the anti-slop gate beside the boundary gate, with an availability guard for CI's validate job, which runs before `npm ci`); the orchestrator recovered it, ran task-check (after fixing the checker's oxfmt step to ignore files oxfmt does not format), and merged it with verify.sh green.

## Salvage record

No other child committed anything: all 36 worker branches are empty pointers, and the only worktree with an uncommitted diff was OP-19's.
