# Work SSD headroom alarm

This is an alert, not a quota or a cleanup job. The two work claims share one local filesystem. Use the lower of the two fresh kubelet measurements, never their sum. Missing, stale (older than five minutes), malformed, duplicate, negative, or more than 1 GiB apart means **unknown**. Below 30 GiB is critical; below 45 GiB is warning. From 45 GiB up to but not including 47 GiB, keep the last known level. At 47 GiB or above the alarm clears. The monitor notifies on transitions and hourly for any outstanding alarm, including unknown. HTTP success means broker acceptance, not subscriber delivery. A timeout after acceptance or a failed state write can cause a duplicate alert; no notification is marked sent on failure.

## Respond to an alarm

Protect active work and state. Hold off on new heavy writes and ask an operator to verify physical free bytes on the shared work mount with a read-only filesystem measurement such as `df -B1` on the approved mount. PVC requested size is not free space. Measure node-root ephemeral storage separately; this alarm doesn't see container-layer evictions. The existing 22/25/20 GiB workload guards stay in place. Track structural scratch isolation in [#968](https://github.com/gwkline/homelab/issues/968).

Don't delete by age, schedule pruning, touch active worktrees or session state, or resume or modify the paused legacy Mac monitor. Any future cleanup needs separate review, a narrow list of proven regenerable candidates, lock and process checks protecting active data, and tests that show it stops on errors. Don't include source contents or private identifiers in evidence attached to public issues or PRs.

## Operator adoption (not automatic)

Merging the image pin alone changes nothing live. The deployer applies neither the `work-ssd-headroom` base nor any CronJob, and `clusters/home/base` excludes the SSD CronJob and its egress NetworkPolicy. The standalone base contains a suspended candidate, not an apply target. Adopt only the existing `agents/work-ssd-headroom` CronJob by name and UID; never create a second schedule. The ConfigMap and Secret are operator-owned and are not generated, recreated, or rotated by the base.

Adopt the SSD alarm second, after the [deployer cutover (#1038)](../../docs/runbook-work-t3code-maintenance.md), and only in an approved maintenance window. No cleanup.

### Reconcile the live bridge and released source

Gavin observed read-only that the existing bridge was still running and last measured 41.6 GiB free. He also verified the signed replacement image containing [PR #1033](https://github.com/gwkline/homelab/pull/1033). Re-verify these observations at cutover; they are not current cluster or delivery evidence.

Use an approved kubeconfig and an idle window within the approved maintenance window. Save snapshots in a protected local directory; these can include the emergency implementation and private identifiers. Do not upload them or capture Secret contents. If the live spec has an inline literal credential, stop and handle it through the approved operator channel instead of taking more copies.

```sh
git fetch origin main
git rev-parse origin/main
git diff --exit-code origin/main -- deploy/work-ssd-headroom deploy/victoriametrics
export KUBECONFIG="$HOME/kubeconfig-homelab"
umask 077
backup=$(mktemp -d "$HOME/work-ssd-headroom.XXXXXX")
k() { kubectl -n agents "$@"; }
k get cronjob work-ssd-headroom -o json > "$backup/cron.before.json"
k get configmap work-ssd-headroom-state -o json > "$backup/state.before.json"
k get serviceaccount/work-ssd-headroom role/work-ssd-headroom rolebinding/work-ssd-headroom -o json > "$backup/rbac.before.json"
k get networkpolicy/work-ssd-headroom-egress networkpolicy/allow-console-to-victoriametrics networkpolicy/agents-egress-default -o json > "$backup/network.before.json"
k get jobs -l app=work-ssd-headroom
```

Check the CronJob's UID, owner/name, current suspension and recent scheduled times, its exact image, command, script mounts, ServiceAccount, Secret reference and dependencies. If the source is in an image or mounted ConfigMap, record its exact digest or resource version and inspect it privately. Compare its state keys, last alert/time units, VM selector, thresholds and broker method with the new code. Check the live ConfigMap UID and every selector and port of both policies, including live-only egress and the actual VM ingress rule that admitted the bridge. If any expected object/source is missing, a different policy owns the ingress, an action would interrupt an active Job or change destination authority, or the state cannot be translated unambiguously, stop and reconcile before proceeding.

The standalone candidate pins `ghcr.io/gwkline/homelab/work-ssd-headroom@sha256:9866521ceb274330fd640805172261a8bf0648aa67cdfa2c61e187cb87a2fa8b`, published from [green main at `sha-69dde8d`](https://github.com/gwkline/homelab/actions/runs/52065083565) after #1033. Verify the exact digest in the candidate against the [cluster image policy](../image-policy/) and record the digest and release commit. Do not use `:latest` or an unsigned staging image. Leave the home exclusions in place.

### Dry-run and deploy

To prevent the additive namespace-wide egress rule from granting unrestricted ports to the new Pod, append `{"key":"homelab.gwkline.io/ssd-headroom-managed","operator":"NotIn","values":["true"]}` at `/spec/podSelector/matchExpressions/-` of `agents-egress-default` if not present. Use the same UID/resourceVersion guard and server-side dry run as in step 2. Verify the bridge Pod lacks that label, the specific egress policy is in place, and no other broad egress policy selects the new Pod before switching the CronJob.

1. Use `kubectl kustomize deploy/work-ssd-headroom/base` for the candidate resources. Diff the RBAC against the private snapshot and confirm the same ServiceAccount has exactly `get`/`patch` on the one ConfigMap only. For any necessary RBAC adoption, use `k apply --server-side --dry-run=server --field-manager=work-ssd-headroom -f deploy/work-ssd-headroom/base/rbac.yaml`, then the same command without `--dry-run=server` after reviewing the result. Don't force conflicts. Use `k auth can-i get configmap/work-ssd-headroom-state --as=system:serviceaccount:agents:work-ssd-headroom` and the same command with `patch`; verify `list configmaps`, `get secrets` and `patch configmap/other` are denied.
2. Do **not** apply either complete NetworkPolicy or the home bundle as a cutover. If the monitor selector is already in the working VM ingress rule, leave it there. If it's absent, append only `{"podSelector":{"matchLabels":{"app":"work-ssd-headroom"}}}` to that rule's existing `from` array. Use JSON Patch with `test` on the saved UID and resourceVersion and `add` at `/spec/ingress/<reviewed index>/from/-`. Compare egress with the reviewed DNS, VM, API and HTTPS ports. Retain all live rules, and only add a proven missing scoped peer/rule. Identify the actual API Service and backend CIDRs before using the API allowance: the standalone base's loopback CIDRs are replacement anchors, never live endpoints. For each policy change use `k patch networkpolicy NAME --type=json --patch-file FILE --dry-run=server` before repeating without dry run. Re-read the live policy and verify no existing selector/rule was removed.
3. Retain all existing state data and initialize the additional `alarm-v1.json` key using the current bridge state: `{"status":"warning","lastKnown":"warning","notifiedAt":<epoch milliseconds>}` is the format, not a value to copy. Use the actual last broker-accepted state and timestamp; if it is unknown, retain the actual last known level (or null only if never known). The literal JSON string `null` is for a verified never-notified state only. In a gap between scheduled runs, re-read the ConfigMap. Use `k patch configmap work-ssd-headroom-state --type=merge --patch-file FILE --dry-run=server` with a file shaped as `{"metadata":{"resourceVersion":"CURRENT"},"data":{"alarm-v1.json":"SERIALIZED STATE"}}` and then repeat without dry run. Conflict means re-read and re-translate, not override. If a new bridge Job starts before cutover, wait for it and refresh the migration. Keep the bridge running until ready to switch.
4. Wait for no active bridge Jobs. Build the JSON Patch from the reviewed candidate, using its pinned image and preserving the original scheduling state (including a pre-existing suspension). The existing CronJob UID and resourceVersion are preconditions for both dry run and apply:

   ```sh
   (
     set -e
     k get cronjob work-ssd-headroom -o json > "$backup/cron.current.json"
     jq -e '(.status.active // []) | length == 0' "$backup/cron.current.json"
     jq -e --slurpfile before "$backup/cron.before.json" \
       '.metadata.uid == $before[0].metadata.uid and .spec == $before[0].spec' \
       "$backup/cron.current.json"
     kubectl create --dry-run=client -f deploy/work-ssd-headroom/base/cronjob.yaml -o json > "$backup/cron.candidate.json"
     jq -n --slurpfile current "$backup/cron.current.json" \
       --slurpfile candidate "$backup/cron.candidate.json" '
       $current[0] as $old |
       ($candidate[0].spec | .suspend = ($old.spec.suspend // false)) as $spec |
       [
         {op:"test",path:"/metadata/uid",value:$old.metadata.uid},
         {op:"test",path:"/metadata/resourceVersion",value:$old.metadata.resourceVersion},
         {op:"replace",path:"/spec",value:$spec}
       ]' > "$backup/activate.json"
     k patch cronjob work-ssd-headroom --type=json --patch-file "$backup/activate.json" --dry-run=server -o name
     k patch cronjob work-ssd-headroom --type=json --patch-file "$backup/activate.json" -o name
   )
   ```

   Stop on any failed command. If the CronJob resourceVersion changed, recheck Jobs and state before rebuilding the patch. If originally suspended, don't resume it without a separately approved change.

### Prove source, broker and delivery separately

- From an approved VictoriaMetrics read path, query `/api/v1/query` with `kubelet_volume_stats_available_bytes{job="kubelet",namespace="work",node="agent-1",persistentvolumeclaim=~"data-work-t3code-ssd|t3state-work-t3code-ssd"}[300s]`. Confirm both claim series, raw sample timestamps and physically plausible values. Document only aggregate findings. No full disk stress test.
- Run `k get cronjob work-ssd-headroom -o jsonpath='{.metadata.uid} {.status.lastScheduleTime}{"\n"}'`. After the next ten-minute tick, check the new Job's CronJob owner UID and scheduled timestamp, then `k get pods -l job-name=JOB`, `k wait --for=condition=complete --timeout=120s job/JOB` and `k logs job/JOB`. Verify the pod used the signed image and intended ServiceAccount, and that the log reports the expected classification. A healthy no-notification run is valid schedule/telemetry evidence only.
- With explicit operator approval, use the existing authorized subscriber to read back the broker event for a real alert transition or reminder. The ntfy topic's `/json?poll=1` endpoint can read buffered events from an authorized client; keep the URL and returned contents private. Match the event time to the scheduled Job's broker-accepted log and the state write. Do not fake pressure or rewrite the alarm state to trigger a message. If there is no real notification yet, leave monitor-to-broker readback pending; an authorized synthetic broker canary tests the subscriber path only. Have the intended device owner confirm an actual notification from that destination, not just an entry in broker history. Record device delivery as unverified until confirmed.

### Roll back without adding a schedule

If the new run doesn't start, read VM, update state, or reach the broker, restore the original CronJob's exact `spec` (including its original scheduling state). Re-read the current object, make sure no new Job is active, verify the same UID and that the spec still matches the migrated spec, then build the same UID/resourceVersion-tested JSON patch as in step 4 with `$before[0].spec` as the replacement. Dry-run it server-side before applying it. The bridge's keys were not overwritten; keep the new key as private evidence unless there is a reviewed reason to remove it. Reverse only the exact RBAC/NetworkPolicy changes made in the window after checking current ownership, UID and rule contents; don't reapply stale backups. Confirm the previous schedule or suspension is restored, its next expected Job runs if previously active, and the prior VM/broker path is available.

## Independent deadman (separate work)

A dead single-node cluster cannot send its own alarm. [Track the independent deadman in #1043](https://github.com/gwkline/homelab/issues/1043). An independent host and failure domain should observe successful scheduled runs (not just API reachability) and alarm after a missed-run window greater than two intervals (>20 minutes). Prove that withholding the heartbeat is detected and that restoration clears it. Obtain explicit authorization for that destination and its device subscriptions first; don't reuse or disclose the current topic by default. Nothing in this change configures that heartbeat.
