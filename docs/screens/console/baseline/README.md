# Console visual baseline

[Baseline issue #608](https://github.com/gwkline/homelab/issues/608) covers all 18 entries in the [route registry](../../../../apps/console/web/src/registry/routes.ts). The 29 views include four workload detail shapes, both batch controllers and states reached through interaction. Each row links to full-page PNGs at two viewport widths, in both themes.

## What stands out

- **A failure can look healthy.** Compare [Apps](dark-390-apps.png) with [the failing group](dark-390-failing.png). The first says CrashLoopBackOff. The second leads with a controller caveat and says 2/2 running, although only one of three containers is ready.
- **Freshness has two meanings.** In [Issues during reconnection](dark-390-disconnected.png) the top bar still reports the machine feed as live while the pod list shows old observations. The count calls them current.
- **Desktop space goes unused.** The [deployment](light-1280-deployment.png) stacks short values down the left edge, while [Machines](light-1280-machine.png) uses the same width for aligned facts and charts. In [Jobs](light-1280-jobs.png) the outcome sits at the far right of a wide card, away from its schedule.
- **Phone space goes to metadata.** Apps breaks “Namespace” inside the word. [Namespaces](light-390-namespaces.png) clips long policy labels, and the [gallery](light-390-gallery.png) expands beyond the 390px viewport. Long lists also push useful detail well below the first screen.

## Capture index

The notes flag scanning, fit and language problems visible in these fixtures. A wrap is distinct from clipped content. Full-page captures expand the main scroll container and cannot establish that every nested control is reachable.

| View and route | Phone 390 | Desktop 1280 | Review notes |
| --- | --- | --- | --- |
| **Overview** <br> `/` | [light](light-390-overview.png) · [dark](dark-390-overview.png) | [light](light-1280-overview.png) · [dark](dark-1280-overview.png) | Machine status dominates the first phone screen. App and automation failures follow capacity. “Ready=Unknown” needs interpretation. |
| **Apps** <br> `/workloads` | [light](light-390-apps.png) · [dark](dark-390-apps.png) | [light](light-1280-apps.png) · [dark](dark-1280-apps.png) | 38 groups turn into a very long stack on phones. “Namespace” splits mid-word and the waiting reason is a raw code. |
| **Deployment** <br> `/workloads/agents/Deployment/knowledge-embedder` | [light](light-390-deployment.png) · [dark](dark-390-deployment.png) | [light](light-1280-deployment.png) · [dark](dark-1280-deployment.png) | Identity and repeated replica counts occupy most of the first screen. “Unavailable” leaves it unclear whether data or the app is missing. |
| **ReplicaSet** <br> `/workloads/agents/ReplicaSet/knowledge-embedder-7c8d9e0f2` | [light](light-390-revision.png) · [dark](dark-390-revision.png) | [light](light-1280-revision.png) · [dark](dark-1280-revision.png) | The revision hash wraps in the title. A controller warning competes with the replica counts and selector. |
| **Failing group** <br> `/workloads/sandbox/Job/crashy` | [light](light-390-failing.png) · [dark](dark-390-failing.png) | [light](light-1280-failing.png) · [dark](dark-1280-failing.png) | The member list says Running despite repeated restarts. The low readiness fraction is embedded in a sentence. |
| **Standalone group** <br> `/workloads/sandbox/Standalone/builder-7` | [light](light-390-standalone.png) · [dark](dark-390-standalone.png) | [light](light-1280-standalone.png) · [dark](dark-1280-standalone.png) | A single pod gets a group UID, a controller warning and two separate member counts before its link. |
| **Network** <br> `/services` | [light](light-390-network.png) · [dark](dark-390-network.png) | [light](light-1280-network.png) · [dark](dark-1280-network.png) | Host and path repeat across routes. “Prefix”, “Exact” and mixed port names and numbers compete with the destination. |
| **Service** <br> `/services/agents/panel` | [light](light-390-service.png) · [dark](dark-390-service.png) | [light](light-1280-service.png) · [dark](dark-1280-service.png) | Infrastructure and Services breadcrumbs differ from Network navigation. The selector caveat appears before the inbound paths. |
| **Jobs** <br> `/jobs` | [light](light-390-jobs.png) · [dark](dark-390-jobs.png) | [light](light-1280-jobs.png) · [dark](dark-1280-jobs.png) | The first schedule mixes a cron expression, three timestamps and a result. The failed standalone run is farther down. |
| **Schedule** <br> `/jobs/sandbox/CronJob/nightly-run?uid=fixture-cron-nightly` | [light](light-390-schedule.png) · [dark](dark-390-schedule.png) | [light](light-1280-schedule.png) · [dark](dark-1280-schedule.png) | An unlabeled cron expression needs decoding. Active Job references and history repeat the same run. A possible deletion warning follows populated history. |
| **Failed job** <br> `/jobs/sandbox/Job/reindex-failed?uid=fixture-job-failed` | [light](light-390-job.png) · [dark](dark-390-job.png) | [light](light-1280-job.png) · [dark](dark-1280-job.png) | The owner UID explanation precedes the outcome. “BackoffLimitExceeded” is below several counters and timestamps. A missing inventory warning follows populated controller fields. |
| **Issues** <br> `/issues` | [light](light-390-issues.png) · [dark](dark-390-issues.png) | [light](light-1280-issues.png) · [dark](dark-1280-issues.png) | Many similar rows repeat namespace, node and actions. The reason is more useful than the pod suffix. |
| **Events** <br> `/events` | [light](light-390-events.png) · [dark](dark-390-events.png) | [light](light-1280-events.png) · [dark](dark-1280-events.png) | Feed retention text pushes events down. Codes such as “NodeNotReady” and counts like ×3 need context. |
| **Machines** <br> `/machines` | [light](light-390-machines.png) · [dark](dark-390-machines.png) | [light](light-1280-machines.png) · [dark](dark-1280-machines.png) | Summary tiles and a bank of sort controls precede the first phone result. “PVC” is unexplained. |
| **Machine** <br> `/machines/server` | [light](light-390-machine.png) · [dark](dark-390-machine.png) | [light](light-1280-machine.png) · [dark](dark-1280-machine.png) | Kernel, Kubelet and OS facts come before conditions and charts. The compact grid fits the fixture name. |
| **Storage** <br> `/storage` | [light](light-390-storage.png) · [dark](dark-390-storage.png) | [light](light-1280-storage.png) · [dark](dark-1280-storage.png) | Scope and period controls push capacity down. “Fullest volume by machine” can be mistaken for physical disk usage. |
| **Volume** <br> `/storage?namespace=database&claim=pg-primary&range=6h` | [light](light-390-volume.png) · [dark](dark-390-volume.png) | [light](light-1280-volume.png) · [dark](dark-1280-volume.png) | The selection narrows the list, but its history follows the collection. “Kubelet-reported” describes the source before the quantity. |
| **Host storage** <br> `/storage?range=7d` | [light](light-390-host.png) · [dark](dark-390-host.png) | [light](light-1280-host.png) · [dark](dark-1280-host.png) | Open the incomplete readings disclosure. The filesystem chart and directory table share a long page with the volume list. |
| **Directory** <br> `/storage?disk=fixture-worktree&range=7d` | [light](light-390-directory.png) · [dark](dark-390-directory.png) | [light](light-1280-directory.png) · [dark](dark-1280-directory.png) | Open the same disclosure with the worktree selected. The selected history sits below the filesystem and directory inventory. |
| **Pods** <br> `/pods` | [light](light-390-pods.png) · [dark](dark-390-pods.png) | [light](light-1280-pods.png) · [dark](dark-1280-pods.png) | Repeated scope, phase and node fields fill the phone cards. Running and CrashLoopBackOff appear together. |
| **Pod** <br> `/pods/sandbox/mixed-ready` | [light](light-390-pod.png) · [dark](dark-390-pod.png) | [light](light-1280-pod.png) · [dark](dark-1280-pod.png) | “No data” appears above populated diagnostics. Container state is repeated in the detailed inventory. |
| **Logs** <br> `/pods/sandbox/mixed-ready` | [light](light-390-logs.png) · [dark](dark-390-logs.png) | [light](light-1280-logs.png) · [dark](dark-1280-logs.png) | Open logs for the main container. Native-looking controls, a tail limit and follow status take space above the log text. |
| **Namespaces** <br> `/namespaces` | [light](light-390-namespaces.png) · [dark](dark-390-namespaces.png) | [light](light-1280-namespaces.png) · [dark](dark-1280-namespaces.png) | Policy labels extend past the phone card. The long shared prefix obscures the values and pod counts. |
| **Namespace** <br> `/namespaces/sandbox` | [light](light-390-namespace.png) · [dark](dark-390-namespace.png) | [light](light-1280-namespace.png) · [dark](dark-1280-namespace.png) | Policy keys and values dominate a sparse page. Scoped navigation is below the labels. |
| **Knowledge** <br> `/knowledge` | [light](light-390-knowledge.png) · [dark](dark-390-knowledge.png) | [light](light-1280-knowledge.png) · [dark](dark-1280-knowledge.png) | The empty search gives retrieval mode and result count prominent placement. “Hybrid” assumes search expertise. |
| **Knowledge results** <br> `/knowledge` | [light](light-390-results.png) · [dark](dark-390-results.png) | [light](light-1280-results.png) · [dark](dark-1280-results.png) | Submit the synthetic query. Retrieval metadata and a numeric rank compete with the source excerpt. |
| **Design gallery** <br> `/gallery` | [light](light-390-gallery.png) · [dark](dark-390-gallery.png) | [light](light-1280-gallery.png) · [dark](dark-1280-gallery.png) | The phone capture is 397px wide at a 390px viewport. A long sequence of isolated controls is hard to navigate. |
| **Missing route** <br> `/no-such-page` | [light](light-390-missing.png) · [dark](dark-390-missing.png) | [light](light-1280-missing.png) · [dark](dark-1280-missing.png) | The title and Overview link fit easily. There is no indication of which address failed. |
| **Disconnected Issues** <br> `/issues` | [light](light-390-disconnected.png) · [dark](dark-390-disconnected.png) | [light](light-1280-disconnected.png) · [dark](dark-1280-disconnected.png) | A simulated reconnecting pod feed leaves the shell live. The two-line phone message calls the last observed issues current. |

## Reproduce

Run from the repository root with the locked dependencies and Playwright Chromium installed.

```sh
bun install --frozen-lockfile
npx playwright install chromium --only-shell
CONSOLE_SHOTS_BASELINE=true npm --prefix apps/console run shots
```

Set `CONSOLE_SHOTS_DIR` to a temporary directory to compare a redesign without overwriting the reference. Leave `CONSOLE_SHOTS_OVERVIEW_ONLY` unset for the full run. Without the baseline flag the original four-page archive remains the default.

The [scenario list](../../../../apps/console/e2e/harness/baseline.ts) runs against the local dev server with synthetic auth, cluster, metrics, disk, logs and search data. Playwright simulates a disconnected upstream pod watch by marking the fixture RPC snapshot as reconnecting. This exercises the stale presentation without testing transport recovery. The search query is `synthetic query text`.

The harness pins the browser and server clocks, uses en-US and UTC, requests reduced motion, waits for page-specific content and fonts, and runs axe on each view. Individual fixture timestamps are independent. Rendering can vary across operating systems and font installations.
