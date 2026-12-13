# Panel retirement

The repository source change removes Panel and registers Console for the existing signed-image deployer. Merging does not delete resources removed from Kustomize: server-side apply leaves resources that are no longer rendered in place. Review and perform the live cutover manually after the new Console image is published and CI is green.

## Before the live cutover

1. Confirm the Console auth ExternalSecret is Ready and its `users` key is populated, without printing Secret data. Confirm the signed Console image for the merge commit is available and admitted by image policy.
2. Apply the reviewed home manifests and check the `console` Deployment, Service, Tailscale Ingress, readiness, authentication, and read-only access. Confirm anonymous WebSocket access is denied. Apply the updated Console RBAC separately with `KUBECONFIG=~/kubeconfig-homelab kubectl apply -f deploy/console/base/rbac.yaml`, then verify Console can list/watch its declared read sources.
3. Verify Console remains healthy through a pod restart and reconnect. Use the Console Kind smoke and browser checks in CI as pre-cutover evidence.
4. Check for users of Panel's Factory API and decide separately whether any external caller still needs it. This change removes the optional Factory OpenAPI integration and weekly stats rollup; it does not replace them.

## Manual retirement

After those checks, manually remove the old Panel Deployment, Service, Ingress, ServiceAccount/RBAC and obsolete NetworkPolicies, plus the `factory-stats-snapshot` CronJob. Keep the existing `panel-auth` ExternalSecret and generated Secret: its owner policy can delete the Secret if the ExternalSecret is removed. They remain declared at `deploy/retained-secrets/base/` until operators confirm no external caller still needs those credentials. The deployer does not prune objects omitted from its targets. The `panel-stats` PVC remains declared at `deploy/panel-storage/base/stats-pvc.yaml`; do not delete the claim or its backing PV. The retained snapshot files are not migrated or consumed by Console.

Do not remove unrelated Factory resources, credentials, policies, or stored data as part of this cutover.

## Console read access

`deploy/console/base/rbac.yaml` binds `console-reader` only to the `agents/console` ServiceAccount. Current shared feeds read core Nodes, Pods and Services plus networking.k8s.io Ingresses. Additional cluster-wide list/watch is granted for core Namespaces and Events and apps Deployments/ReplicaSets for the active Namespaces, Workloads and troubleshooting page work; those four inventory watches are not yet consumed by the Console server. Events use the core `/api/v1/events` endpoint. Storage reads VictoriaMetrics, not the Kubernetes API. No `get`, mutation, subresource, Secret, ConfigMap or RBAC-object access is granted. The server projects watched objects into typed page contracts rather than returning Kubernetes objects.

The deployer image target does not apply RBAC. A cluster operator must apply the RBAC file after reviewing it; a rollout alone does not activate these grants. The disposable Console Kind smoke checks the effective positive and negative permissions before browser checks.

## Rollback

Restore the prior source revision and its Panel manifests, then manually reapply the Panel resources and restore its signed image. Keep `panel-stats` and its PV throughout rollback. No teardown or storage deletion is part of either direction.
