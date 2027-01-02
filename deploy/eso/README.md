# External Secrets Operator

ESO syncs Kubernetes Secrets from the `homelab` 1Password vault via the 1Password SDK provider (no Connect server). `base/eso.yaml` is a vendored `helm template --include-crds` render of chart `external-secrets` 2.15.0, using checked-in `values.yaml` to digest-pin all three controller images and preserve resource bounds and security contexts. The previous bundle was chart 2.14.0, not 2.10.0.

This base holds the operator, plus `base/metrics.yaml`: a Service and NetworkPolicy that let VictoriaMetrics scrape the controller, so Grafana can alert on an ExternalSecret that isn't Ready. The single store, `ClusterSecretStore` `onepassword`, is in `deploy/github-tokens/base/secretstore.yaml` (part of `clusters/home`). Its `spec.conditions` lists the namespaces whose ExternalSecrets may use it; an ExternalSecret anywhere else is refused. The chart's RBAC remains cluster-wide; the store conditions restrict use of this provider, not the controller's Kubernetes permissions.

## Prerequisites

Secret `onepassword-service-account` (key `token`) in namespace `external-secrets`, and nowhere else. Create a 1Password service account restricted to the `homelab` vault, then run `node tools/host-ops/src/onepassword-sa-main.ts` after the operator is installed (token from env, stdin, or a hidden prompt; idempotent; server-side apply, so the token never lands in a `last-applied-configuration` annotation). Do not move this authority into workload namespaces or widen the allowed namespaces as part of an upgrade.

## Apply

ESO is not an automatic deployer target. After review and merge, an operator must apply both the updated ESO base and the store manifest. Server-side is required because two CRDs exceed the client-side annotation limit. Apply before `clusters/home`, after the PriorityClasses its pods use:

```sh
KUBECONFIG=~/kubeconfig-homelab kubectl apply -f deploy/policies/base/priorityclasses.yaml
KUBECONFIG=~/kubeconfig-homelab kubectl apply --server-side -k deploy/eso/base
KUBECONFIG=~/kubeconfig-homelab kubectl wait --for=condition=Established \
  crd/externalsecrets.external-secrets.io crd/clustersecretstores.external-secrets.io
KUBECONFIG=~/kubeconfig-homelab kubectl -n external-secrets rollout status deploy/external-secrets-webhook
KUBECONFIG=~/kubeconfig-homelab kubectl -n external-secrets rollout status deploy/external-secrets-cert-controller
KUBECONFIG=~/kubeconfig-homelab kubectl -n external-secrets rollout status deploy/external-secrets
KUBECONFIG=~/kubeconfig-homelab kubectl apply --server-side -f deploy/github-tokens/base/secretstore.yaml
```

`base/kustomization.yaml` remains authoritative for `homelab-platform` priority on all three deployments and the main controller's effective memory request/limit of `128Mi`/`768Mi`. The chart render retains its `64Mi`/`256Mi` memory values before those patches; do not drop the patches when regenerating the bundle.

## Verify

The reconciler, webhook, and cert controller each run two replicas with soft hostname spread; the chart's `leaderElect` value enables election for both reconcilers (the webhook serves from both replicas).

```sh
KUBECONFIG=~/kubeconfig-homelab kubectl get clustersecretstore onepassword
KUBECONFIG=~/kubeconfig-homelab kubectl get externalsecret -A
```

Check store readiness, each ExternalSecret's conditions and refresh time, and consumer health; a running pod or an existing target Secret alone does not prove current synchronization. This source update has no live-cluster verification or apply receipt.

## 1Password caching and quota recovery

The shared store explicitly opts into `onepasswordSDK.cache` with `ttl: "15m"` (duration string) and `maxSize: 128` (integer). Omitting the block disables successful-read caching; an empty block uses upstream defaults. This cache covers `GetSecret`/`GetSecretMap` reads, evicts least-recently-used entries when full, and invalidates relevant entries for writes/deletes. Cached values can be stale until their TTL expires; this does not refresh credentials already loaded into a process environment.

The shared provider-client caching fix [#5894](https://github.com/external-secrets/external-secrets/pull/5894) shipped in [ESO v2.1.0](https://github.com/external-secrets/external-secrets/releases/tag/v2.1.0), so it was already present in both 2.10.0 and the previous 2.14.0 bundle. Upgrading to 2.15.0 is not a new fix for that bug and does not replenish an exhausted 1Password quota.

For healthy migrated objects, `24h` schedules refreshes 24× less often than `1h`; that is not a traffic reduction guarantee, especially during provider errors. The 15-minute successful-read cache can reduce duplicate reads in a reconciliation burst, but it cannot reuse values across daily refreshes, and failures (including 429, missing items and ambiguous fields) are not cached. See the [secrets inventory](../../docs/secrets-inventory.md#contract) for on-demand reconciliation after rotation. Do not infer an hourly/daily quota or reset time from ESO's error wording, and do not claim an upgrade alone cures 429s.

To measure the retry stream, run these instant queries in VictoriaMetrics over the preceding hour:

```promql
sum by (status) (increase(externalsecret_provider_api_calls_count[1h]))
topk(10, increase(externalsecret_sync_calls_error[1h]))
```

The first query counts ESO provider SDK operations by status, not billable 1Password account requests. The second ranks failing ExternalSecret syncs; use the returned labels to identify the objects, not to infer account-level quota use.

If retries keep consuming quota while waiting for recovery, the authorized operator can pause only the ESO controller. Scaling it to zero stops its retry stream once the controller pods stop. Already-materialized target Secrets persist and consumers keep using them, but they will not refresh while paused. Leave `external-secrets-webhook` and `external-secrets-cert-controller` running. Note the controller's replica count before pausing, because resuming restores it:

```sh
KUBECONFIG=~/kubeconfig-homelab kubectl -n external-secrets get deploy/external-secrets -o jsonpath='{.spec.replicas}{"\n"}'
KUBECONFIG=~/kubeconfig-homelab kubectl -n external-secrets scale deploy/external-secrets --replicas=0
```

After authoritative provider recovery, resume at the noted count in the approved operator window. The two replicas this repo declares are safe only on a controller running with `--enable-leader-election=true`; without that argument every replica reconciles every object, which doubles the provider calls.

```sh
KUBECONFIG=~/kubeconfig-homelab kubectl -n external-secrets scale deploy/external-secrets --replicas=<noted count>
```

For recovery, the authorized operator must:

1. Inspect the existing service account's authoritative 1Password usage/quota and reset information in the account's administrative interface or obtain it from 1Password support. Capture the actual limit, window and reset time privately; repeated CLI probes also consume requests and are not a quota/reset authority.
2. Reconcile the inventory's intended item/field references with the existing vault authority. Resolve no-item matches by completing the intended real item or correcting an incorrect reference after review; resolve ambiguous field labels to the intended unique field. Console-minted credentials and changes to access authority require their owner. Keep the `work` boundary and token location unchanged.
3. Wait for the provider's authoritative reset, then verify the store and each failed ExternalSecret sync successfully and consumers use the intended values. Until synchronization succeeds, preserve existing ESO-owned target Secrets and running consumers.

Do not rotate a valid service-account token to evade quota, create placeholder or bridge Secrets, or restart consumers with missing authority data. An authentication error needs a separate owner-led authority repair; a 429 is not proof that the token is revoked or that its access is correct.

## #1074 credential-only rollout

This is a handoff for a separately approved operator window from the merged revision, not permission to write to the cluster. The deployer selects neither ExternalSecrets nor stores. Do not apply whole bases or `clusters/home`, enable CronJobs (the NAS base alone rendered 19 enabled schedules absent from live), change backup seed or policy, activate the desktop trial, or alter the Hermes gateway. Do not prune or force-sync the fleet.

The [exact source/object allowlist](../../scripts/ci/eso-rollout.ts) covers only the following existing objects. Existence and drift must be verified for each; skip objects not deployed and do not create them. The Git definitions and [inventory](../../docs/secrets-inventory.md#1074-live-coverage) record target names and keys. Preserve the effective output including templated keys, not just `spec.data` aliases.

| Scope | Allowlisted objects |
| --- | --- |
| Cluster | `ClusterSecretStore/onepassword` |
| agents | `claude-oauth`, `console-auth`, `console-tool-auth`, `executor-backup-b2`, `executor-backup-restic`, `executor-oauth`, `executor-pat`, `github-token`, `hermes-openrouter`, `knowledge-api-token`, `knowledge-search-token`, `loki-backup-b2`, `loki-backup-restic`, `panel-auth`, `pvc-backup-b2`, `pvc-backup-restic`, `t3code-desktop-opencode`, `victoriametrics-backup-b2`, `victoriametrics-backup-restic`, `write-like-gavin-token` |
| backup | `nas-backup-b2`, `nas-backup-restic` |
| database | `pg-backup-b2`, `pg-offsite-b2`, `pg-offsite-restic`, `pg-primary-knowledge-owner` |
| sandbox | `github-token` |
| tailscale | `operator-oauth` |
| work | `work-backup-b2`, `work-backup-restic`, `work-claude-oauth`, `work-depot-token`, `work-github-token` |

1. **Recover provider access first.** The read-only audit saw sync errors on all 29 live objects. Separate 429s from missing or ambiguous fields and permission errors; use the recovery procedure above. Require the store to be Ready and provider recovery to be independently established before touching any object. A different store, vault, target, template or output key is a stop, not an adoption. In particular, leave `agents/knowledge-db` deferred and leave the nine [live exceptions](../../docs/secrets-inventory.md#1074-live-coverage) untouched.
2. **Stage one canary.** For example, use `agents/hermes-openrouter` only with its owner and a known healthy consumer. Record the existing refresh timestamp, latest readiness condition and presence of the expected materialized key without reading it into logs. Save the live ExternalSecret in a private directory as the rollback reference. The guard selects the exact Git object and emits only a resource-version-tested JSON patch for `1h` → `24h`, reviewed pointer renames, or the shared cache. Any other spec drift blocks; `[]` means no change. Review the patch and server dry-run before seeking approval to submit it in the operator window. Never bypass resource-version conflicts or substitute a full-object apply.

   ```sh
   KUBECONFIG=~/kubeconfig-homelab kubectl -n agents get externalsecret hermes-openrouter -o json > "$rollout_dir/canary.before.json"
   node scripts/ci/eso-rollout.ts agents/hermes-openrouter "$rollout_dir/canary.before.json" > "$rollout_dir/canary.patch.json"
   KUBECONFIG=~/kubeconfig-homelab kubectl -n agents patch externalsecret hermes-openrouter --type=json --dry-run=server --patch-file "$rollout_dir/canary.patch.json" -o name
   ```

3. **Require a fresh canary success.** Record the patch time and require `Ready=True` plus an advanced `status.refreshTime` after the change within the agreed window; a stale Ready condition or running pod does not count. Confirm `hermes-openrouter` still holds the nonempty `OPENROUTER_API_KEY` key and the consumer remains healthy without disclosing values. Do not force-sync unrelated objects. If the canary or a later object fails, stop before moving on.
4. **Roll out the remaining reviewed objects individually.** For the store, snapshot with `KUBECONFIG=~/kubeconfig-homelab kubectl get clustersecretstore onepassword -o json` and use ID `ClusterSecretStore/onepassword` with the same helper. Require store Ready before continuing. For each ExternalSecret repeat the snapshot, guard and dry-run, and check fresh sync and key contract before proceeding. If the old pointer cannot resolve or the owner cannot establish the expected target contract, stop rather than converting all matching definitions into a live apply list.
5. **Rollback by field.** For a failed change, stop the rollout and re-read the exact live object. Compare with the saved pre-change spec and the applied patch; if any unrelated drift appeared, stop for the owner. With separate approval, dry-run and submit a resource-version-tested inverse patch to restore only the previous refresh interval, reviewed pointer or cache (remove the cache only if it was previously absent). If an old reference no longer resolves, stop for the owner rather than restoring a known-bad pointer. Recheck store readiness, sync age, key presence and consumer health. Do not delete or restore target Secret data, force-sync the fleet, rotate credentials, or restart consumers as part of this rollout.

## Reproducible upgrade

Download an exact upstream chart archive and verify its provenance/hash separately. For the current version, from the repository root:

```sh
helm repo add external-secrets https://charts.external-secrets.io
helm pull external-secrets/external-secrets --version 2.15.0 --destination "$TMPDIR"
helm template external-secrets "$TMPDIR/external-secrets-2.15.0.tgz" \
  --namespace external-secrets --kube-version 1.34.0 --include-crds \
  --values deploy/eso/values.yaml > deploy/eso/base/eso.yaml
npx oxfmt --write deploy/eso/base/eso.yaml deploy/eso/values.yaml
ESO_CHART_ARCHIVE="$TMPDIR/external-secrets-2.15.0.tgz" \
  node --test deploy/eso/tests/render.test.ts
```

The explicit Kubernetes version makes Helm capability-sensitive rendering independent of the local Helm default; rendering and `kubectl kustomize` do not contact the cluster. For a future version, update all three image tags/digests in `values.yaml` and the documented archive version together. Compare structured old/new resource inventories, all controller pod/container security contexts, effective resources/priority classes, controller arguments and RBAC rules/bindings, not only image strings. Preserve disabled optional subcharts/features, and validate the store cache against the new CRD schema before the manual apply.
