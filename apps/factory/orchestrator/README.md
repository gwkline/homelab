# Factory orchestrator

`tick.ts` runs one tick: reclaim stranded GitHub issues, pick one queued issue, render and watch its worker Job, then publish a draft PR or report the outcome. GitHub run markers and labels are the ledger; the tick doesn't need to migrate any local state.

Both repository CronJobs inherit the image entrypoint. The Console's general Run Schedule action still excludes Factory CronJobs because their job templates need credentials and a non-default service account. The reclaimer overrides the image entrypoint with `node /orch/reclaimer.mjs`, and the tick still calls `knowledge-context.sh` for fail-open context assembly. Label names come from `apps/factory/lib/labels.json`.

The tick uses the shared Factory marker, check classification, verification text and protected-path helpers. Run `npm test -w apps/factory/orchestrator` for fake-process coverage, worker Job manifest checks, and CLI fixtures that use a local Git origin with shimmed GitHub and Kubernetes.

The knowledge-context launcher delegates to the Effect CLI with `<owner/name> <issue.json> <out.json>` and is also available at `/orch/knowledge-context.sh` in the image. The CLI writes a knowledge record even when retrieval is disabled or unavailable. Run the retrieval fixtures with `npm run test:knowledge-context -w apps/factory/orchestrator`.
