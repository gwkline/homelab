# Review the retired Grafana, Headlamp and CloudBeaver routes

[#886](https://github.com/gwkline/homelab/pull/886) removed the UI bases. A Kustomize apply does not prune removed objects. [#1088](https://github.com/gwkline/homelab/issues/1088) records three Tailscale Ingresses whose default backends did not match a Service. That is evidence of stale references, not of a running proxy or internet exposure. Do not use old instructions to apply the removed bases.

This change removes only the standalone `NetworkPolicy agents/headlamp-kube-api` from desired state. The audit is read-only and does not authorize a live change. Gavin or Homelabby must review and approve any live retirement separately.

## Before proposing a change

1. Start from reviewed, green `main`. Use the explicit kubeconfig, verified LAN endpoint and bounded request timeout in the [cluster runbook](runbook-server-cluster.md). Before touching a tailnet route, prove that an approved operator can authenticate to the LAN Kubernetes API and reach Console via an existing authorized path that does not depend on any retired UI. Record the current status of the core routes below.
2. Run the cluster-phase [rebuild check](rebuild-runbook.md#38-verify) against that cluster. Read the exact namespace/name of each Ingress backend, both `defaultBackend` and any rule paths. A different headless Service does not satisfy a backend reference, nor does a same-named Service in another namespace. The audit checks Ingress references, Service-selected pods, EndpointSlices and StatefulSet governing Services; it cannot prove the absence of DNS clients, external callers, or references in app config or third-party resources.
3. Record each proposed object's namespace, name, UID, owners, labels, selector or backend, and any deletion timestamp/finalizers. Confirm its provenance against the removed manifest, current render and the owner's records. Privately capture the minimum non-secret metadata needed for diagnosis; never export Kubernetes Secrets or copy credentials into the review. Search other routes, workload templates, app configs, DNS callers and shared integrations before deciding a name has no consumers.
4. For each Ingress, record its hostname and the operator proxy ownership under the exact parent namespace/name/type labels, including the UID where recorded. A differently named headless proxy Service is not the application Service. Inspect the owner chain and operator state rather than assuming that any object with a `ts-*` name belongs to the route.

Example **read-only** inventory for the operator (Bash or Zsh):

```sh
export KUBECONFIG="$HOME/kubeconfig-homelab"
homelab_get() {
  kubectl --request-timeout=10s get "$@"
}
for name in grafana headlamp cloudbeaver; do
  homelab_get ingress -n agents "$name" --ignore-not-found -o yaml
  homelab_get service -n agents "$name" --ignore-not-found -o yaml
  homelab_get statefulset,service -n tailscale \
    -l "tailscale.com/parent-resource=$name,tailscale.com/parent-resource-ns=agents,tailscale.com/parent-resource-type=ingress"
done
homelab_get service -n agents cloudbeaver-headless --ignore-not-found -o yaml
```

## Proposed per-object scope

All objects in this table are in `agents`. If an object is already absent, record that and make no change. If present, list its exact UID in the separately approved proposal; recheck that UID just before action. A retired identity is not proof of ownership.

| Objects | Ownership and consumer checks | Maximum scope for a future manual step |
| --- | --- | --- |
| Ingress `grafana`; Service `grafana` | Confirm the retired backend, proxy parent, Service selector and EndpointSlices; check dashboards, alerts, notification senders and other route/DNS callers. Verify Console can query VictoriaMetrics and Loki without Grafana. | Review the stale Ingress first; review the exact Service separately only if it is confirmed unused. |
| Policies `allow-tailscale-to-grafana`, `grafana-egress` | Inspect each selected pod and peer. Verify Console's VictoriaMetrics and Loki policies and the surviving notification destination independently. An old policy name such as `allow-grafana-to-victoriametrics` does not establish ownership of a shared metrics rule. | Only the two dedicated policies, after confirming neither selects nor protects an active workload. |
| Ingress `headlamp`; Service `headlamp` | Verify exact backend and proxy ownership and that there is no live UI or shared API client. Confirm the approved LAN kubeconfig works independently of Headlamp. | Review the stale Ingress first, then the exact unused Service. Do not change API access identities or RBAC. |
| Policies `allow-tailscale-to-headlamp`, `headlamp-egress`, `headlamp-kube-api` | Confirm each live policy selects only the retired Headlamp workload. Confirm active API policies cover the live API addresses and their consumers are healthy. | Only the dedicated policies. The repo drops `headlamp-kube-api`; removing a live copy, if justified, is still manual. |
| Ingress `cloudbeaver`; Services `cloudbeaver`, `cloudbeaver-headless` | Confirm exact route and proxy owner; check the regular Service's targets and all callers. Separately check the headless Service against live and desired StatefulSets' `serviceName`, EndpointSlices and DNS clients. Verify Postgres independently through the approved SQL client with a read-only query. | Review the stale Ingress first. Treat each Service as a separate decision; leave a governing or otherwise consumed Service in place. |
| Policies `allow-tailscale-to-cloudbeaver`, `cloudbeaver-egress-db-only` | Check both directions and selected workloads. Preserve Postgres policies and verify Knowledge ingestion and retrieval still have database access. | Only the dedicated UI policies once ownership and non-use are established. |

Protect VictoriaMetrics and its data, Loki and Alloy, the notification destination (including ntfy), Postgres data and roles, and credentials, identities, SecretStores and External Secrets Operator resources. Preserve shared policies, including `agents/agents-egress-default` and `database/allow-sql-clients` for `pg-primary`. Those policies still contain legacy selectors; any proposal to remove just those selectors needs its own consumer and isolation review. In particular, dropping a `NotIn` exclusion can broaden egress for a workload that still exists.

## Stop, verify and recover

- Treat `missing_backend` as a mismatch to investigate, not a deletion instruction. Stop on `pending_deletion`, `still_live_dependency`, `reused_identity`, `unknown`, incomplete inventory, a UID or selector change, any unclear owner, or any mismatch in the protected routes. Resolve active-route findings separately; they are not retirement noise.
- If later approved, handle one Ingress at a time and let the Tailscale operator complete withdrawal. Check its exact owned proxy objects and recorded tailnet device; cached DNS or a stale Console row alone is not withdrawal evidence. Stop if a finalizer or proxy stalls. Do not strip finalizers, prune broadly, delete owned proxy credentials/identities manually, or touch PVCs, volumes, database data, Secret/ExternalSecret objects or shared policies. No retired workload or UI is restored by this plan.
- After each step, rerun the audit and check Console → **Network** from an authorized tailnet client: only the expected retired rows should disappear, and unrelated warnings should still be visible. Verify the Console's authenticated live data, Executor health, personal and work T3 (`/.well-known/t3/environment` returns the expected JSON rather than fallback HTML), and Knowledge health and retrieval. Also verify metrics/log queries, alert delivery health and Postgres readiness against the baseline.
- If any protected check regresses, stop the batch and have the owner use the verified independent LAN path to identify the affected current resource. Recover only that active route or policy from reviewed current manifests (a scoped corrective PR if desired state is wrong), recheck the baseline, and resume only after a fresh review. If a supposedly retired identity is actually in active use, hand it to that owner for recovery; do not reapply the retired base, old credentials or an old whole-cluster root.
