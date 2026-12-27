# Activity event details

Activity uses the Kubernetes reason, first and last observed times, repeat count when reported, and links to affected resources to show what happened and where to look next.

- Scheduling reasons distinguish assignment from a scheduling failure. Timing and repeats show whether the failure persists; the Pod link is the next step. Scheduler messages can include workload and node details.
- Image pull and backoff reasons identify a delayed pull or retry. Pod diagnostics show container state and restart evidence without exposing image references or other details from the Event message. For pod restarts, use the Pod's restart count and termination state; an Event's repeat count is not a restart count.
- Node readiness reasons show the reported transition. The Machine link provides current readiness and conditions.
- Job and CronJob reasons flag reports such as a retry limit or an active run. The Job or CronJob link shows the run outcome or schedule history; an Event report alone does not establish an outcome.

The [`WatchEvents` contract](../../packages/api/src/events.ts) allows only these fields per event: `count`, `firstObservedAt`, `lastObservedAt`, `involvedKind`, `involvedName`, `involvedNamespace`, `involvedUid`, `namespace`, `reason` (capped at 120 characters, not redacted), `type`, and `uid`. Raw Kubernetes `message`, `source` and `reportingComponent`, source URLs, and raw objects stay out of the API. If an investigation needs more context, define a narrow, explicitly allowlisted structured field and add projection tests with sensitive fixture strings before expanding the API. Do not parse or expose raw messages as a fallback.

The Console's [read-only RBAC](../../deploy/console/base/rbac.yaml) grants only `list` and `watch` on Events. The [browser query](../../apps/console/web/src/events/queries.ts) caches only the projected feed in `localStorage` for up to seven days. Raw Event messages do not reach browser storage, Console logs, or telemetry.
