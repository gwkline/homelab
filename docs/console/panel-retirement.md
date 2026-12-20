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

The `agents/console` service account uses `console-reader` for cluster-wide list and watch access to nodes, namespaces, pods, services, events, deployments, replica sets, jobs, scheduled jobs and ingresses. Separate [log permissions](../console-pod-logs.md) allow reading container logs only in `agents` and `sandbox`. Storage reads VictoriaMetrics. Console has no mutation, Secret, ConfigMap or RBAC-object grants.

The deployer image target does not apply RBAC. A cluster operator must apply the RBAC file after reviewing it; a rollout alone does not activate these grants. The disposable Console Kind smoke checks the effective positive and negative permissions before browser checks.

## Rollback

Restore the prior source revision and its Panel manifests, then manually reapply the Panel resources and restore its signed image. Keep `panel-stats` and its PV throughout rollback. No teardown or storage deletion is part of either direction.
