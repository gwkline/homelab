# Effect v4 rebuild — inventory and dispositions

Accounting for every in-scope file before the rebuild (see the draft PR description for the plan). Dispositions: **port** (rewritten in the new workspace, behaviour proven by ported tests first), **leave** (stays as is, with the reason), **replace** (superseded by a new mechanism, named here).

`bootstrap/bootstrap.sh` and the container entrypoints that must run before a JavaScript runtime exists are out of scope by design.

## apps/panel (port — required)

| File | Role | Tests | Disposition |
| --- | --- | --- | --- |
| `server/index.ts` (2004) | Hono app: /api/state, /api/cluster, /api/devtools, /api/knowledge/* proxy, /api/factory/* (runs, run, cancel, retry, review, ready, merge, prs, all-issues, stats, stats/rollup, profiles), cronjob patch, job delete, SPA serving, drain | panel.test.ts (938), factory-mcp.test.ts (780), stats.test.ts (371), auth.test.ts (255), knowledge.test.ts (502), devtools.test.ts (405), resilience.test.ts, dashboard-render, e2e sh/mjs | port (split into services: GitHub client, k8s client, knowledge client, factory service, stats service, server composition) |
| `server/auth.ts` (154) | tailnet-login + bearer-token caller identity, cross-site refusal | auth.test.ts | port (HttpApi middleware; same trust model: Tailscale-User-Login trusted only on the tailnet port) |
| `server/k8s.ts` (223) | minimal k8s REST client, in-cluster SA config | via panel tests | port (KubernetesClient service + Schema decoding at the boundary) |
| `server/jobs.ts` (92) | Job view model | via panel tests | port into domain views |
| `server/cron.ts` (87) | cron schedule validation | via panel tests | port (property tests) |
| `server/devtools.ts` (401) | dev tools catalog + health evaluation | devtools.test.ts | port |
| `server/knowledge.ts` (416) | knowledge API client + normalization | knowledge.test.ts | port (client package; Schema replaces hand-rolled parse) |
| `server/stats.ts` (229) | weekly GitHub stats + snapshot store | stats.test.ts | port |
| `server/upstream.ts` (51) | upstream timeouts/error mapping | via panel tests | port (typed errors per client) |
| `server/log.ts` (11) | JSON lines logger | — | replace (Effect Logger + spans, exported to Loki) |
| `web/src/*` (~2900) | React app: overview, factory dispatch, review queue, jobs table, schedules, knowledge explorer | dashboard-render.test.ts, e2e | port (Effect UI app; React removed) |
| `Dockerfile`, `vite.config.ts` | image + build | CI | port (Node server serves SSR + hydrated client; Vite via HtmlServerVite) |

`deploy/panel/base`: RBAC widened read-only (new `panel-viewer` ClusterRole: get/list/watch for pods, nodes, namespaces, deployments, statefulsets, daemonsets, jobs, cronjobs, services, ingresses, pvc, events; pods/log), applied manually — listed in the PR description.

## apps/knowledge (port — required)

| File | Role | Tests | Disposition |
| --- | --- | --- | --- |
| `src/schema.ts` (555) | numbered migrations, corpus statement builders | schema.test.ts (1060) | port (effect/sql migrations; identical SQL) |
| `src/pg-client.ts`, `src/pg-pool.ts` | pool, withTransaction | pg-client/pg-pool tests | replace with `effect/sql` PgClient (behaviour parity via integration tests) |
| `src/git-source.ts` (1625) | incremental git sync → document versions | git-source.test.ts (1202) | port (git via ChildProcess service) |
| `src/chunk.ts` (458) | deterministic chunking + anchors | chunk.test.ts | port |
| `src/embedder.ts` (504) | providers + batched retrying engine | embed-smoke | port |
| `src/ingest.ts` (458) | processDocumentVersion | ingest.test.ts (1063) | port |
| `src/bm25.ts`, `src/pgvector.ts`, `src/fusion.ts` | channels + RRF | bm25/pgvector/fusion tests | port |
| `src/http.ts`, `src/log.ts`, `src/store-errors.ts` | shared HTTP/auth/log/503 | retrieval tests | replace (HttpApi, Logger, typed store errors) |
| `server/ingest/*` (~2900) | queue, worker, stores, git-sync, contracts | ingest/*.test.ts (13 suites), integration.pg | port |
| `server/retrieval/*` (~1400) | search API, stores, rank, metrics | retrieval/*.test.ts (6 suites) | port (HttpApi) |
| `eval/*` | harness, corpus, thresholds | eval.test.ts, eval-production | port (same floors; CI gates) |
| `Dockerfile` | two bundles, one image | CI | port |

## apps/knowledge-embedder (port — required)

`server.ts`, `src/app.ts` (165), `src/embed.ts` (42), `src/log.ts` — OpenAI-compatible /embeddings sidecar; app.test.ts, embed-smoke.test.ts. Port: HttpApi surface, same transformers.js pipeline, same model pin.

## apps/factory (port — required; behaviour identical, proven by tests)

| File | Role | Tests | Disposition |
| --- | --- | --- | --- |
| `collector/*` (TS, ~700) | issue admission, ETag polling, retry/backoff, token narrowing | collector.test.ts (321), github-client.test.ts (336) | port first (already TS; lowest risk) |
| `github-app/token-service.ts`, `mint.ts` | installation tokens, cache, CLI | token-service.test.ts (376) | port |
| `lib/factory.sh` (110) | gh wrapper, labels, markers, classify_checks, verify_for, protected paths | factory.test.sh | port (shared TS factory library; marker strings byte-identical) |
| `orchestrator/run.sh` (611) | the tick: reclaim, claim, spawn worker Job, watch, publish | tick.test.sh (216), marker.test.sh, worker-job.test.sh, runtime-path.test.sh | port (orchestrator service; git + k8s + gh through services) |
| `orchestrator/marker.sh` | run marker comment body | marker.test.sh | port (exact template) |
| `orchestrator/run-reclaimer.sh` | requeue/park failed issues | reclaimer.test.sh | port |
| `orchestrator/knowledge-context.ts` (shell launcher retained) | brief knowledge context, fail-open | knowledge-context.test.ts | active |
| `orchestrator/worker-job.jq` | RunProfile → Job manifest | worker-job.test.sh | port (Schema → manifest builder) |
| `reviewer/run-reviewer.sh` | verdict comments, auto-merge | review.test.sh (see tests/reviewer) | port |
| `reviewer/sweeper.ts` | stalled-PR sweeper | `reviewer/tests/sweeper.test.ts` | ported; `run-sweeper.sh` remains the CronJob shim |
| `medic/*` | red-PR repair dispatch | medic.test.sh (497) | port |
| `worker/main.ts`, `worker/lifecycle.ts` | worker contract, exit codes | entrypoint.test.ts, brief-validation.test.ts, context-eval.sh | worker runtime ported; prepare retains its independent contract |
| `worker/prepare.ts` | isolated clone and optional skills sync | prepare.test.sh, entrypoint.test.ts | ported; `/usr/local/bin/prepare` invokes the Effect CLI in both worker images |
| `worker/brief.schema.json` | the brief contract | entrypoint tests | port (Schema single source; JSON schema generated) |
| `security/entrypoint.ts` | deterministic scanners | `entrypoint.test.ts` | ported (shell shim retained for the existing shellcheck invocation) |

ADR-001 D5/D6/D7 and ADR-003 are behaviour contracts; the port must keep exit codes (0/65/78/97), marker strings, label names, protected paths and credential boundaries byte-identical.

## apps/shared, apps/t3code, apps/hermes (scope 2 — port where provable)

| File | Role | Disposition |
| --- | --- | --- |
| `shared/skills-lib.sh` | pinned private-skills sync (ADR-007) | thin adapter to `tools/skills`; Git via ChildProcess, token never in argv/env |
| `shared/workspace-lib.sh` | Git auth and repo sync | T3 Code, Hermes and ops use `tools/workspace`; the shell library remains for characterisation tests |
| Work resource guard and shims, `shared/work-resource-guard-profile.sh` | disk backpressure, build serialization | Linux guard and shims in `tools/resource-guard/` and `tools/build-shims/`; keep the sourced profile in shell |
| `shared/install-*.sh` | pinned CLI installers at image build | leave (image build steps, no runtime logic; rennovate pins stay) |
| `tools/t3code/init-workspace-cli.ts`, `agent-state.ts` | pod entrypoint and agent state | Effect v4 handles startup, periodic saves and graceful shutdown |
| `tools/t3code/docker-port-client.ts` | work-only TCP relay | runs in the T3 Code image via a local Node wrapper; the host peer runs `deploy/work-docker-vm/transport.ts` |
| `tools/t3code/inhibit-stub.ts` | container keep-awake helper | Effect v4 |
| `hermes/src/main.ts` | entrypoint + skills warning | ported |

## scripts/ (scope 2 — port where provable)

| File | Role | Disposition |
| --- | --- | --- |
| `verify.sh` (372) | repo static checks (shellcheck, gitleaks, manifest refs) | leave — it checks shell/yaml/docker, languages that remain; add TS gates beside it |
| `scripts/ci/manifest-smoke.ts` | kind-cluster manifest smoke | Effect v4 |
| `panel-e2e-smoke.sh` (314) | kind panel e2e driver | leave (same), but its assertions move to the new e2e suite |
| `install-personal-skills.sh` (568) | ADR-007 generic installer | port (behaviour covered by check-personal-skills.sh fixture test) |
| `tools/egress-smoke` | netpol proof from pods | Effect probe and Job launcher |
| `rebuild-check.sh` (322), `recovery-drill.sh`, `pg-*` | live-cluster ops runbooks | leave (operator-run kubectl flows; porting adds risk, no payoff) |
| `new-job.sh` (129) | one-off Job manifest | port (Schema manifest builder + kubectl) |
| [`tools/ghcr-retention/src/main.ts`](../tools/ghcr-retention/src/main.ts) | GHCR pruning | Effect GitHub API service; after root `npm ci`, run `node tools/ghcr-retention/src/main.ts` from the checkout root (Node 24). Uses `GH_TOKEN`; dry run unless `--delete` is passed. |
| `check-personal-skills.sh`, `create-onepassword-*`, `install-ci-tools.sh` | fixture checks, one-time ops, pinned tool install | leave |

## images/ops, deploy Python (scope 2)

| File | Role | Disposition |
| --- | --- | --- |
| `tools/workspace/src/run-job.ts` | ops Job entrypoint | Effect v4; shares Git auth and repo sync, then runs the job command with inherited stdio |
| `deploy/deployer/src/{deploy,rollback,shared}.ts` | green-commit pinning, admission dry-run, rollout wait and app rollback | Effect entrypoints bundled in the pinned ops image; covered by offline command fixtures |
| `deploy/image-policy/post-renderer.py` (56), `harden.py` (60) | policy webhook exclusion | port (small, pure, tested) |
| `deploy/work-docker-vm/{install,runtime,desktop-storage}.ts` | host admin: QEMU/mTLS/mount gates | Effect v4; standalone Node bundles, offline safety and mTLS fixtures |
| `deploy/work-docker-vm/{docker-desktop-client,work-vm-client}.ts` | isolated work VM clients | Effect v4; standalone Node bundles, including the ConfigMap-mounted SSH client |
| `deploy/work-t3code/src/main.ts` | PVC migration | Effect v4 host CLI |
| `deploy/email-classifier/base/api/main.py` (277) | classifier API | out of the brief's list; leave, noted in PR description |

## Out of scope (unchanged)

Kubernetes manifests, kustomize bases, Helm values (except minimal edits to run new images and the panel RBAC widening); `bootstrap/bootstrap.sh`; third-party images and pins; `.github/` workflows except where the new gates must run.
