# Panel e2e

Two end-to-end surfaces exist during the rebuild. The old panel's smoke script still runs against a real cluster; the new console's parity suite boots the console over the fixture world and re-asserts the claims that survive. The last table names, for every old guarantee, which surface enforces it today.

## The old panel's kind run

`scripts/panel-e2e-smoke.sh` tests the old panel against a real Kubernetes API. The panel runs as a pod under ServiceAccount `panel` in `agents`, bound by the manifests it ships with (`deploy/panel/base/rbac.yaml` and `cluster-reader.yaml`, applied as-is), so in-cluster config, TLS trust, and RBAC are all exercised. CI runs it in the `panel-e2e` job on a kind cluster named `panel-e2e`.

| Check | Expectation |
| --- | --- |
| Identity | `kubectl auth can-i` as `panel`: create/list/delete Jobs and get/list/patch CronJobs in `sandbox`, get Services and the panel Ingress in `agents`, list nodes and pods cluster-wide; Job watch, CronJob create, node get, and secrets denied |
| Listing | `GET /api/state` returns the seeded sandbox Job and CronJob |
| Cluster | `GET /api/cluster` lists the cluster's nodes and pods |
| Auth | a mutation without a bearer token returns 401 and changes nothing |
| Schedules | `PATCH /api/cronjobs/:name` resumes and re-suspends the seeded CronJob |
| Cleanup | `DELETE /api/jobs/:name` removes the seeded Job |
| No launcher | `POST /api/jobs` returns 404 and creates nothing |

RBAC is probed before the panel starts, and non-200 responses print the upstream error with a certificate/forbidden hint. The panel pod gets a one-run bearer token through Secret `panel-e2e-auth`, shaped like `panel-auth`.

### Run

```sh
./scripts/panel-e2e-smoke.sh                     # kind cluster panel-e2e; deleted on exit if this run created it
PANEL_E2E_KEEP=1 ./scripts/panel-e2e-smoke.sh    # keep fixtures and cluster
```

Needs `docker`, `kind`, `kubectl`, `node`, `curl`. The script builds the panel image and a fixture image for the seeded Job and CronJob (`apps/panel/tests/integration/runner.Dockerfile`), creates the kind cluster `panel-e2e` or reuses it, and drives the panel through a port-forward. In a cluster it found running, it deletes only what it created.

kubectl only ever reads a private kubeconfig written by `kind export kubeconfig`, and the script stops unless that context is `kind-panel-e2e`. Your current context and kubeconfig are never used or changed. With `PANEL_E2E_KEEP=1` the script prints that kubeconfig's path. `apps/panel/tests/e2e-context.test.sh` runs the script against stub tools to prove it.

### Knobs

| Variable | Default | Meaning |
| --- | --- | --- |
| `PANEL_E2E_KEEP` | `0` | keep fixtures and cluster |
| `PANEL_E2E_PORT` | `3933` | host port for the port-forward |
| `PANEL_E2E_TIMEOUT` | `600` | driver budget in seconds |
| `PANEL_E2E_PANEL_IMAGE` | `panel-e2e:local` | panel image |
| `PANEL_E2E_RUNNER_IMAGE` | `panel-e2e-runner:local` | fixture image |

### Driver only

The assertions live in `apps/panel/tests/integration/panel-e2e.test.mjs` and use kubectl's current context. They suspend and resume `PANEL_E2E_CRONJOB` and delete `PANEL_E2E_SEED_JOB`, so point them only at disposable fixtures:

```sh
PANEL_E2E_URL=http://127.0.0.1:3933 \
PANEL_E2E_NS=sandbox \
PANEL_E2E_SEED_JOB=<a-disposable-job> \
PANEL_E2E_CRONJOB=<a-disposable-suspended-cronjob> \
PANEL_E2E_TOKEN=<a-token-from-the-panel's-tokens-file> \
  node --test apps/panel/tests/integration/panel-e2e.test.mjs
```

Without `PANEL_E2E_URL` every test skips, so `npm test` stays fast.

## The console parity suite

`apps/console/e2e/parity/panel-e2e.spec.ts` (PN-09) boots the assembled console — the fixture boundaries and the built web app — and drives it in Chromium; it needs no cluster. Its config pins one worker and an ordered walk, because the suite is one story against one fixture world, as the old script drove one panel for its whole run. Run it from `apps/console`:

```sh
npx playwright test --config e2e/parity/playwright.config.ts
```

No CI job invokes it yet, so what it proves is enforced by the suite alone. Its nine tests carry the old script's claims: three assert against the console and six skip with the reason the console deliberately differs.

| Test (quotes the inherited claim) | Result |
| --- | --- |
| the panel became Ready and answered on its port | asserts `/` returns 200 and `/readyz` answers `ok machines=5` |
| GET /api/cluster listed nodes and pods cluster-wide | asserts the Machines table, the `NotReady`/`Cordon` wording, and agent-2's three sandbox pods |
| POST /api/jobs is gone: 404, nothing created | asserts 404 and an unchanged `/readyz` and machine count |
| the panel pod ran as ServiceAccount panel with the mounted cluster CA (in-cluster loadConfig path) | skipped |
| GET /api/state returned the seeded Job and CronJob | skipped |
| RBAC probes matched deploy/panel/base | skipped |
| mutations without a bearer token are refused (401) | skipped |
| PATCH /api/cronjobs/:name toggles suspend on the live CronJob | skipped |
| DELETE /api/jobs/:name removes the live Job | skipped |

The skip reasons, quoted from the spec:

- **ServiceAccount and mounted cluster CA:** "the parity suite boots the fixture boundaries, so there is no API server, ServiceAccount or mounted CA to inspect; deployment identity belongs to the cluster manifests (SP-23) and the panel-e2e kind job, not a browser test"
- **`/api/state`:** "the console has no /api/state route: sandbox Jobs and CronJobs arrive through the Jobs and CronJobs RPC feeds and pages, which are not present on this branch; packages/fixtures/src/kinds/job.ts and cronjob.ts carry the data those pages will serve"
- **RBAC:** "RBAC probes need a live kind cluster and kubectl as the panel ServiceAccount (create/list/delete Jobs, get/list/patch CronJobs, list nodes and pods cluster-wide, and the denials for Job watch, CronJob create, node get and Secrets); this browser suite drives the fixture world instead"
- **No-token 401:** "the console's mutations are RPCs guarded by the caller middleware, and PN-01 already ports the panel's auth decision as unit parity; no mutating RPC exists on this branch for a browser to call without a token"
- **CronJob patch:** "the console deliberately re-expresses cron suspend/resume as an authenticated RPC action on the CronJobs page (PN-05), not this HTTP route; the CronJobs page is not present on this branch"
- **Job delete:** "the console deliberately re-expresses Job delete as an authenticated RPC action on the Jobs page (PN-05), not this HTTP route; the Jobs page is not present on this branch"

## Where each guarantee lives

| Guarantee | Old panel (`panel-e2e` job) | Console parity suite |
| --- | --- | --- |
| In-cluster identity, mounted cluster CA, TLS trust | enforced by `scripts/panel-e2e-smoke.sh` | skipped |
| RBAC matches `deploy/panel/base` | enforced by the script's probes | skipped |
| `/api/state` lists the seeded Job and CronJob | enforced by the driver | skipped |
| `/api/cluster` lists nodes and pods cluster-wide | enforced by the driver | asserted through the Machines UI |
| No bearer token returns 401 and changes nothing | enforced by the driver | skipped |
| `PATCH /api/cronjobs/:name` toggles suspend | enforced by the driver | skipped |
| `DELETE /api/jobs/:name` removes the Job | enforced by the driver | skipped |
| `POST /api/jobs` returns 404 and creates nothing | enforced by the driver | asserted |
| Panel Ready and answering on its port | enforced by the script's pod wait and `/` poll | asserted via `/readyz` |

## Cutover note

Under the cutover plan (DL-01) `apps/panel` and its `panel-e2e` job go away, and the cluster-only guarantees above — identity, TLS trust, RBAC, and the seeded state routes — are intended to move to the console's own kind job, `console-e2e`. Today that job runs the fixture-world scenarios (`packages/fixtures/kind/scenarios.sh`), not this smoke script, so until the cutover those guarantees live only in the old script's kind run. This is the recorded plan, not a promise: the console job that would carry them is not written yet.
