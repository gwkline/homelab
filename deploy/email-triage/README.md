# Email triage rollout

The standalone candidate reuses `agents/email-triage`, hourly at minute 15, with no overlapping scheduled Jobs and no Job retries. It stays suspended with both `TRIAGE_MODE=dry-run` and `--dry-run`. Do not run the base's legacy image; this rollout depends on the companion worker from #1138.

The worker alone mounts its private state and audit at `/var/lib/triage`. The companion worker must honor `TRIAGE_HEALTH_DIR=/var/lib/triage-health`: publish only the allowlisted aggregate `health.json` there, replacing it atomically on the same filesystem. The monitor mounts only that dedicated claim, read-only at `/aggregate`, so it sees replacements without a restart and cannot access worker records. It has no Secret, Executor or OAuth configuration, Kubernetes API token, or network egress. The Longhorn class retains two replicas on approved disks and does not opt into the shared backup group. Before provisioning, verify two approved disks on distinct nodes, healthy Longhorn CSI and NFS client support, and the monitor's policy exclusion. Keep both claims on rollback; never put private state in a shared backup, log, or metrics pipeline.

## Stage (operator only)

1. Wait for the companion worker to land, verify that it supports both the account binding and the dedicated health directory, and identify the full reviewed main commit that actually ran a successful `publish email-triage` step. A deployment-only commit may not build the worker image. API/build success alone is not an image release. Set `TRIAGE_RELEASE_SHA` to that full commit, discover the digest from its commit-specific tag (not `:latest`), and stop if either command fails:

   ```sh
   repo=ghcr.io/gwkline/homelab/email-triage
   tag="sha-$(printf '%.7s' "$TRIAGE_RELEASE_SHA")"
   manifest=$(docker buildx imagetools inspect "$repo:$tag" --format '{{json .Manifest}}')
   digest=$(printf '%s\n' "$manifest" | jq -er '.digest | select(test("^sha256:[a-f0-9]{64}$"))')
   TRIAGE_IMAGE="$repo@$digest"
   ```

   The staging guard uses Cosign to verify that exact digest against the main `release.yaml` or pre-cutover `ci.yaml` signer, with no configured end to dual trust. It checks the signed image's OCI revision label with Docker Buildx against the approved full commit, not the signing workflow's commit, which can differ on queued releases. An older signed digest with the same revision label also passes. The guard rejects the known legacy digest, tags, and placeholders.

2. From the repo root, set `TRIAGE_IMAGE` and `TRIAGE_RELEASE_SHA` from that reviewed release. Stage only the triage objects:

   ```sh
   stage_dir=$(mktemp -d)
   node deploy/email-triage/stage.ts "$TRIAGE_IMAGE" "$TRIAGE_RELEASE_SHA" > "$stage_dir/triage.yaml"
   ```

   On the single-node target with local-path only and no Longhorn CSI, explicitly choose this command **instead**:

   ```sh
   node deploy/email-triage/stage.ts "$TRIAGE_IMAGE" "$TRIAGE_RELEASE_SHA" --local-path --node "$TRIAGE_NODE" > "$stage_dir/triage.yaml"
   ```

   Set `TRIAGE_NODE` privately to the exact `kubernetes.io/hostname` label value of the operator-approved node. Confirm the value identifies exactly one eligible node and keep it out of the repository and shared logs. Both the worker and exporter are pinned to that node. The local variant uses two private RWO claims backed by the dedicated `email-triage-local` Retain/WaitForFirstConsumer class; confirm the provisioner handles that class. Local storage does not survive loss of that node or disk; it adds no CSI driver or backup. Choose storage before provisioning. Never try to switch bound claims by reapplying the other variant or deleting a claim.

   Use the local-path variant only with fresh volumes. The state PVC still mounts at `/var/lib/triage`, but the worker uses `TRIAGE_STATE_DIR=/var/lib/triage/private` and `RUNS_DIR=/var/lib/triage/private/runs`. Do not restage an existing installation with these paths and silently abandon a checkpoint under `/var/lib/triage`; stop and arrange a separate reviewed migration that preserves the checkpoint.

   A new local-path volume root may be world-writable. Before the first worker run, ensure private records are written only under the worker-owned private directory with mode `0700` and state files with mode `0600`. Verify ownership and modes without printing state; do not activate a worker release that writes private records directly at the volume root or cannot preserve these modes.

   Stop if staging fails. Before any rollout, review the staged names and diff, and run a scoped server-side dry-run:

   ```sh
   KUBECONFIG=~/kubeconfig-homelab kubectl get --ignore-not-found -o name -f "$stage_dir/triage.yaml"
   KUBECONFIG=~/kubeconfig-homelab kubectl diff --server-side -f "$stage_dir/triage.yaml"
   KUBECONFIG=~/kubeconfig-homelab kubectl apply --server-side --dry-run=server -f "$stage_dir/triage.yaml"
   ```

3. Use the reviewed Git rollout, not a whole-base or home-overlay apply. The deployer does not manage these objects. Stage the shared monitoring changes by object name: NetworkPolicy `agents-egress-default`, ConfigMaps `victoriametrics-scrape` and `backup-alert-rules`, StatefulSet `victoriametrics` (to enable scrape-config reload), and Deployment `backup-alerts`. The shared evaluator loads the triage group only from the optional `agents/email-triage-alert-rules` ConfigMap emitted by staging, not from the default home configuration. Install it with the CronJob and exporter, not before them. Confirm the new target and rule group appear after the mounted config refresh and evaluator reload. If the notifier was already opted in, preserve its opt-in patch and pin the newly published signed `backup-alerts` image that recognizes the triage alerts. Otherwise use blackhole first. Follow the [existing approved route opt-in](../victoriametrics/README.md#stage-and-enable-operator-only) and get explicit approval for email triage notifications on that topic. No new route or credential is needed.

## Verify and roll out

1. **Executor auth:** Verify the approved worker credential authenticates to the intended Executor v2 origin and permits the approved calls. Do not print the credential. A successful MCP connection does not prove Gmail authorization.
2. **OAuth and account binding:** The operator provisions `agents/email-triage-scope` through the approved private Secret path. Its required `email` and `account-id` keys identify the approved personal mailbox and Executor account; set `personal-only` to `true` only after confirming the mailbox is exclusively personal. Independently verify the Gmail OAuth authorization and require the worker's authenticated Executor preflight to prove that exact binding before **any** fetch. Stop on ambiguity or failed verification; there is no default account or fallback. Do not copy OAuth credentials into this Secret or switch to direct OAuth to bypass the separate direct-OAuth gates.
3. Pause duplicate schedulers and consumers, including the Mac pipeline. Confirm no scheduled or manual triage Job is active; `Forbid` does not prevent a manually created Job from overlapping another Job.
4. Run a **synthetic canary** against an isolated evaluator, synthetic CronJob/aggregate metrics, and an approved sink or canary window. With the fixture active, force a stale or never-run incident and each of `auth`, `scope`, `degraded`, and `error`. Restore fresh `ok` data and confirm alert clearance and device receipt. Repeat with a suspended fixture and confirm silence. Simulate an unavailable monitor separately. Never change a real mailbox or backup to test delivery.
5. For the CPU fallback, use `MAX_PER_RUN=16` with one classifier worker so a page fits inside the unchanged 90-second scoring budget. With owner approval, render a one-off Job from the staged CronJob with both dry-run controls and keep the schedule suspended. Run one manual page at a time. Before moving to the next page, require a completed page with zero skips and zero mailbox mutations. Inspect only aggregate outcomes and review guard counts with the owner. A completed page is not full inbox coverage: continue until a terminal page confirms there is no next page, then require a duplicate-only replay with zero skips and zero mutations. Smaller pages reduce scoring time per Job but increase the number of Jobs and total time to cover the inbox. If a page fails these checks, stop and investigate; do not enable automatic retries or a second scheduler.
6. After explicit operator approval for hourly **shadow** operation, render the activation patch below. It applies only to the existing `agents/email-triage` CronJob, and refuses to unsuspend unless it is suspended and the signed image, both dry-run controls, and `MAX_PER_RUN=16` still match. Review the patch and its server-side dry-run, then record the reviewed activation through Git. Never include this patch in a fresh install. Check that the latest attempt and success are fresh. Enabling writes requires separate owner approval and a separate reviewed Git change; no step here enables writes.

   ```sh
   node deploy/email-triage/stage.ts "$TRIAGE_IMAGE" "$TRIAGE_RELEASE_SHA" --shadow > "$stage_dir/shadow.json"
   KUBECONFIG=~/kubeconfig-homelab kubectl --namespace agents patch cronjob email-triage --type=json \
     --patch-file "$stage_dir/shadow.json" --dry-run=server -o name
   ```

The evaluator reads suspension independently from kube-state-metrics, not the worker. After two hours without a first record, an active schedule is never-run; after two hours without a recent attempt or success, it is stale. A missing schedule sample raises the monitor alert even if the aggregate scrape is also down; this is unknown schedule status, not intentional suspension. An active schedule with an unreadable aggregate or unavailable scrape also raises the monitor alert. A clearance means the condition stopped firing, not necessarily that the worker succeeded: check for suspension, sensor loss, or a fresh `ok` result.

An `error` outcome must persist for 15 minutes before it alerts, so a provisional error during scoring does not page. Auth, scope, and degraded outcomes do not have this delay.

## Operator-only transition to message writes

The checked-in base and ordinary staging are suspended, read-only, and unchanged. This separate procedure transitions only the existing `agents/email-triage` CronJob. **Do not start until the companion worker PR is on main and its signed image implements `executor-messages`, the personal-only guard, and message-level writes.** A main signature by itself does not establish those capabilities: review the release commit against the worker change. Do not use the legacy digest, tags, or a different transport. No step approves thread mutations.

Use an exclusive operator window: pause all other schedulers and launchers, and keep other operators from creating Jobs or changing the CronJob during the procedure. The tool checks snapshots; a CronJob resource version does not lock the namespace's Job collection. Recheck immediately before each action and wait for Jobs to be terminal, including pending Jobs. Never launch this procedure concurrently or bypass it with an ordinary apply.

Keep snapshots and rendered files private (use a private working directory and `umask 077`). Put only the reviewed release references, existing storage selection, and review confirmations in a private input file, using the following shape. Leave `node` out for Longhorn; for local-path supply the same approved hostname as the current selector, privately. Set confirmations to true only after the corresponding review.

```json
{
  "storage": "longhorn",
  "current": {
    "image": "<current signed digest reference>",
    "revision": "<current main release SHA>"
  },
  "next": {
    "image": "<companion signed digest reference>",
    "revision": "<new main release SHA>"
  },
  "shadowReviewed": false,
  "ownerConsented": false,
  "canaryReviewed": false
}
```

For each phase, obtain a fresh CronJob snapshot (no mail or Secret reads), review its identity and spec, and copy the expected UID and resource version to the private input. Except for emergency `fast-stop`, supply a complete namespace Job list. The other phases check the known staged spec, including image, modes, environment, schedule, deadlines, mounts, and storage paths, and verify applicable main CI signatures against the supplied release SHAs. If the live spec has drifted, stop and investigate before changing configuration; do not edit the snapshot to make it pass. For `fast-stop`, only the CronJob snapshot and matching UID and resource version are needed.

```sh
KUBECONFIG=~/kubeconfig-homelab kubectl -n agents get cronjob email-triage -o json > "$stage_dir/live-cronjob.json"
KUBECONFIG=~/kubeconfig-homelab kubectl get --raw /apis/batch/v1/namespaces/agents/jobs > "$stage_dir/live-jobs.json"
jq --arg uid "$EXPECTED_UID" --arg rv "$EXPECTED_RESOURCE_VERSION" \
  --slurpfile cron "$stage_dir/live-cronjob.json" --slurpfile jobs "$stage_dir/live-jobs.json" \
  '. + {uid: $uid, resourceVersion: $rv, cronJob: $cron[0], jobs: $jobs[0]}' \
  "$stage_dir/transition-input.json" > "$stage_dir/transition-snapshot.json"
node deploy/email-triage/write-transition.ts "$TRIAGE_PHASE" \
  < "$stage_dir/transition-snapshot.json" > "$stage_dir/transition-output.json"
```

For patch phases use the unchanged JSON Patch in the reviewed rollout. Do a scoped server-side dry-run first. Do not strip tests or translate this into a whole-object apply. If the resource version changes, discard the patch and start again with newly reviewed snapshots.

```sh
KUBECONFIG=~/kubeconfig-homelab kubectl -n agents patch cronjob email-triage --type=json \
  --patch-file "$stage_dir/transition-output.json" --dry-run=server -o name
```

1. **`suspend`** first: the existing signed executor shadow must be live and unsuspended. After applying only the guarded suspend change, read back suspension and verify that no Job is active.
2. **`stage-shadow`**: install the new signed digest on the same suspended CronJob with `executor-messages`, both dry-run controls, batch 16, and cap 50. Do not enable personal writes.
3. **`manual-shadow`**: review and create only the independent Job while the CronJob remains suspended. For either manual phase use the server-side create dry-run below. Both phases use one fixed Job name; create, never apply or update, and do not use a different name to bypass an existing Job. Preserve private evidence from the finished shadow Job before separately approving retirement of that terminal Job for the canary. Neither Job has a CronJob owner reference; the health mount at `/var/lib/triage-health` is an ephemeral `emptyDir`, so it cannot overwrite scheduled health. Both retain the same persistent worker state. Review shadow health from the one-off Job's outcome and private audit, not the scheduled exporter.
4. **`canary`**: only after a reviewed healthy shadow and explicit owner consent, create the one-shot Job with `CAP=1`, `MAX_PER_RUN=16`, `TRIAGE_MODE=write`, and `TRIAGE_PERSONAL_WRITES=yes`. It omits `--dry-run`; the image has `ENTRYPOINT ["/app/email-triage"]` and no `CMD`, so the same executable runs with the explicitly selected `executor-messages` transport. Do not retry or widen scope after a failed or ambiguous write. Privately reconcile per-message readback and audit, including attempted or pending writes, before confirming the canary review. Never include identifiers in shared output.
5. **`activate`**: after that audit and explicit owner approval for scheduled writes, recheck no active Jobs and review the narrow patch. It unsuspends the same schedule in message write mode with cap 50 and batch 16, retaining deadlines, overlap protection, and both PVCs. Account for controller catch-up: resuming inside the existing 900-second starting deadline can start a missed run immediately. If that is not approved, keep the CronJob suspended until outside that window. Verify the first actual CronJob-owned Job completed, check fresh scheduled aggregate health, and privately reconcile its write audit and per-message readback. A successful manual Job is not scheduled-result evidence.

Before confirming `canaryReviewed`, require the canary's own successful worker outcome and `triage_message_completion` event with `archived: 1` and `pending: 0`, corroborated by a private exact-message audit entry for an intent created by that canary. A successful Job with no completion event (for example, a busy lease), zero verified archives, or only reconciliation of a prior intent does not exercise the write path. Keep the CronJob suspended and return to the operator for review rather than rerunning or widening the canary automatically.

```sh
KUBECONFIG=~/kubeconfig-homelab kubectl -n agents create \
  -f "$stage_dir/transition-output.json" --dry-run=server -o name
```

**`fast-stop`** is the only phase allowed with a Job in flight. Use a fresh CronJob snapshot and its exact UID and resource version. The patch only sets `spec.suspend: true`; unrelated spec drift does not block emergency suspension. It leaves the write configuration in place and does not cancel or alter a running Job. Confirm suspension, wait for any in-flight Job to finish, and reconcile attempted or pending writes privately. Do not unsuspend a stopped writer or clear checkpoints, delete claims, or replay writes.

Use **`rollback`** only after suspension and once all Jobs are terminal. With a fresh snapshot, the normal signed-release and full-spec checks apply again, and any drift must be reviewed before changing configuration. The patch restores both dry-run controls and removes personal write approval without switching transports, changing mounts or state, or unsuspending the schedule.

## Rollback

Restore `suspend: true` and both dry-run controls through reviewed Git changes. Suspension does not stop existing Jobs; the operator must stop any active write Job and confirm duplicate schedulers remain paused. Keep the PVCs and private records, and verify no further attempts occur. To opt out of triage alerting, remove only `agents/email-triage-alert-rules` through the scoped Git rollout and verify the group disappears after the mounted config refresh and evaluator reload. Leave the shared evaluator, backup rules, and approved backup notifier unchanged. Rollback prevents future writes; it does not undo mailbox mutations.
