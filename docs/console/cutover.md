# Cutover plan

Status: **default, awaiting Gavin's written confirmation** (recorded 2026-12-09 per the task list's decision row).

## The plan

- The new console is built as `apps/console` on the Effect v4 stack. It replaces `apps/panel` in the delivery wave (DL-01): the old app, its React and Hono dependencies, and its build go away in one cutover commit at the end of the rebuild, not gradually.
- The deploy name stays `panel`: the image, the Deployment name, the Service, the probes and the tailnet ingress keep pointing at the same objects, so the cluster sees an image tag bump, not a new app. `deploy/panel/base/**` gets the minimal edits (image, env, probes) in SP-23 and every manual apply is listed there.
- The factory's HttpApi/OpenAPI surface that the executor consumes keeps its contract (SV-20, PN-04): parity tests port first, and the cutover does not merge until they pass against the new server.

## What Gavin is being asked to confirm

1. Build as `apps/console`, replace `apps/panel` at delivery — yes/no.
2. Keep the `panel` deploy name rather than introducing `console` — yes/no.
3. The console reads pod logs only in `agents` and `sandbox` (least privilege, SP-23) — yes/no.

Until he answers, everything downstream that depends on this decision (SP-23's manifests, DL-01's removal commit) stays unstarted; the rest of the list does not.
