# Hermes desktop migration and cutover

Gavin approves one coordinated maintenance window; Homelabby operates the hosts and cluster. Merging the staged trial does not activate it. Follow the [SSD runbook](runbook-hermes-desktop-ssd.md) to verify the desktop SSD and trial and the [credentials checklist](hermes-desktop-secrets.md) to resolve approved 1Password items without displaying values. Do not blanket-apply the trial. Use no Console UI, no public route, and no iMessage/BlueBubbles bridge.

**Before the window:** The [Console actions egress policy](../deploy/console/base/actions.yaml) permits TCP `8642` to `app: hermes-desktop` pods in namespace `hermes-desktop` and retains the route to `app: hermes` pods in `agents` for rollback. Gavin must approve the separate Console egress-policy PR, and Homelabby must apply and verify the policy before repointing `console-actions`. Until the new rule is live, do not repoint Console or proceed with the gateway handoff.

Do not apply `deploy/console/base/actions.yaml` directly: its kube-API egress CIDRs `127.0.0.2/32`–`127.0.0.5/32` are placeholders replaced by the [home API egress component](../clusters/home/node/api-egress/kustomization.yaml). From the approved merged revision, run `kubectl kustomize clusters/home` and extract only the rendered `NetworkPolicy` named `console-actions` in namespace `agents`. Using the approved home kubeconfig, diff that single object against the live policy and stop if the kube-API egress changes or the diff contains anything other than the new Hermes peer. Apply only that rendered object, then read it back and verify that kube-API access and the legacy Hermes route still work before proceeding.

## 1. Freeze and copy both profiles

Before stopping the laptop, verify its actual Photon receiving profile, loopback listener, allowed users and home destination with Gavin. Expect `default` and no `homelab:photon`. Record the original profile, routing and launch settings privately for rollback. Stop if anything differs from the reviewed plan; do not assume that a different receiving profile preserves routing.

1. On the laptop, find the actual root Hermes home for default and confirm the homelab profile location. Inventory both profiles' sessions, memory, skills, scripts, cron IDs and schedules, model/adapter settings, and additional SQLite databases. Also inventory the **running** `agents/hermes-0` gateway (StatefulSet `agents/hermes`): which adapters and jobs it owns, clients using the private Console API (`hermes-api.agents.svc.cluster.local:8642`), skills-sync status and ownership, and the bound retained 20 Gi PVC `data-hermes-0`. Record current replica, routing and launch settings and assign one owner per adapter and job. Reconcile any cluster-only state needed on the desktop separately; do not assume it is in the laptop copy or import it over the laptop state.
2. In the approved window, record each job's prior enabled state and last/next execution. Pause migrated jobs and their host schedules on both legacy gateways, stop ingress to them and drain active chats, jobs and writes. Stop the laptop gateway and disable its auto-start temporarily. Stop the staged desktop gateway before touching its claim and confirm no remaining writer and no trial backup Jobs. Homelabby and the deployer operator hold and stop cluster Hermes:

   - Record the suspension settings of `agents/deployer` and `agents/deployer-rollback`, suspend both, and wait for active Jobs to finish. If updating the workers, use the [manual deployer update](../deploy/deployer/README.md#applied-by-hand): stage and apply both CronJobs with `spec.suspend: true` explicit in both manifests, not the raw base. Keep both suspended during the cutover steps below. Before resuming either worker, verify both live CronJobs have `spec.suspend: true`, point to the verified signed ops digest with hold support, and run their expected deploy and rollback commands. Resolve any pending legacy Hermes rollback request before continuing. Check that `data-hermes-0` is bound and the StatefulSet retains claims when scaled.
   - Set the hold and read back the exact value before scaling. Use the approved cutover ID in place of `hermes-desktop-cutover`.

     ```sh
     KUBECONFIG=~/kubeconfig-homelab kubectl -n agents annotate statefulset/hermes \
       'deployer.homelab/hermes-legacy-hold={"id":"hermes-desktop-cutover","reason":"Hermes desktop cutover"}' --overwrite
     KUBECONFIG=~/kubeconfig-homelab kubectl -n agents get statefulset/hermes \
       -o 'jsonpath={.metadata.annotations.deployer\.homelab/hermes-legacy-hold}'
     ```

     Once the readback matches, scale to zero:

     ```sh
     KUBECONFIG=~/kubeconfig-homelab kubectl -n agents scale statefulset/hermes --replicas=0
     ```

   - Wait for `hermes-0` to terminate, verify `data-hermes-0` is still bound, and restore the CronJobs' prior suspension settings. Observe a successful full deployer pass with `holding agents/statefulset/hermes` in its log and `legacyHermes: "held"` in the pass record. If no full pass is due, request one using the [deployer runbook](../deploy/deployer/README.md#each-pass). Recheck that `hermes-0` is absent and `spec.replicas` is still `0`:

     ```sh
     KUBECONFIG=~/kubeconfig-homelab kubectl -n agents get statefulset/hermes -o 'jsonpath={.spec.replicas}'
     ```

   - Abort before starting the desktop gateway if any check fails. Leave the hold annotation on the StatefulSet while the desktop gateway owns the workload; do not delete or replace the StatefulSet or delete or repurpose `data-hermes-0`. Deleting or recreating the rollback ConfigMap cannot release the hold, but `spec.replicas: 0` without the StatefulSet annotation does not hold anything. The hold gates only the two deployer CronJobs. While it is active, **do not run** `kubectl apply -k clusters/home`, `kubectl apply -k deploy/hermes/base`, `apps-iac` with deployer targets included, or any other direct or indirect apply that includes `agents/StatefulSet/hermes`. The rendered StatefulSet still declares `replicas: 1`.

3. Before copying, run the check below against the root home and all additional discovered SQLite files. Perform the same check on the incoming copy and the final SSD after the copy, before starting either gateway. Use a SQLite client that supports the installed DB version; a missing file, busy database or any result other than `ok` is a stop condition.

```sh
(
  set -eu
  printf 'Root Hermes home to verify: '
  IFS= read -r home_to_check
  while IFS=' ' read -r rel; do
    db="$home_to_check/$rel"
    test -f "$db"
    test "$(sqlite3 -readonly -batch -bail "$db" 'PRAGMA integrity_check;')" = ok
  done <<'EOF'
state.db
profiles/homelab/state.db
EOF
)
```

From the laptop, rsync the roughly 2 GB payload to an empty operator-only incoming directory on the desktop over approved SSH. Use the observed root Hermes home and the operator's reviewed SSH destination (example: `desktop-operator:/private/hermes-incoming/`). Preview with `--dry-run`, review paths and capacity, then repeat without it. Do not use `--delete`. Keep SQLite database files and any WAL/rollback journals together in this quiet copy; the shared-memory file is regenerable.

```sh
(
  set -eu
  printf 'Laptop root Hermes home: '
  IFS= read -r laptop_home
  printf 'Reviewed SSH destination for the private incoming directory: '
  IFS= read -r incoming
  test -f "$laptop_home/state.db"
  test -n "$incoming"
  rsync -a --dry-run --safe-links --chmod=go-rwx \
    --exclude='.env*' --exclude='auth.json*' --exclude='home/' --exclude='mcp-tokens' \
    --exclude='photon/' --exclude='.DS_Store' --exclude='*-shm' \
    --exclude='.venv/' --exclude='runtime/' --exclude='node_modules/' \
    --exclude='cache/' --exclude='caches/' --exclude='snapshots/' --exclude='logs/' \
    "$laptop_home/" "$incoming"
)
```

Review custom configs, jobs, skill files and scripts before transfer; remove embedded values or laptop-only references using the approved operator process. Do not copy the Keychain, CLI auth stores or OAuth refresh stores. The unanchored `mcp-tokens` exclusion skips files, directories and symlinks with that name at any depth, including the root and all profiles. Verify the incoming tree contains no such entry; if one is present, block cutover until the copy is corrected. Materialize any required skill symlinks as reviewed regular files so they are included in backups. On the desktop, verify the SSD UUID and marker, and save the fresh Phase 2 configs privately. With the candidate stopped, copy from the checked incoming directory into `/mnt/hermes-state/state/` using `sudo rsync -a --chown=10000:10000 --safe-links --exclude='mcp-tokens'`, without deleting destination paths. Exclude the two profile `config.yaml` paths from this second transfer; merge their reviewed settings into the Phase 2 configs explicitly, preserving the Webapp listener and private HTTPS origin. Verify every copied cron job explicitly has `enabled: false` before starting the gateway. Never overwrite an already-imported volume without reconciling its newer state.

## 2. Verify the desktop and repoint clients

Before applying the candidate Deployment, run `python3 deploy/hermes/trial/desktop/check-rehearsal.py /mnt/hermes-state/state` with read access to both profiles. The init container repeats this check before starting the gateway. Use a valid, freshly provisioned subscription grant in `default` and leave the `homelab` auth file absent or with only the reviewed OpenCode Go environment entry for the supported Codex OAuth grant fallback, or provision a distinct grant there. Never copy the auth store. Leave all imported jobs paused. A clean SQLite integrity check or schema version 35 alone does not prove compatibility. If a database with a `sessions` table lacks `turn_started_at`, stop and verify the pinned runtime's upgrade on a scratch copy before proceeding; do not amend the source or live claim by hand.

Keep `openai-codex` as the model provider. Both profiles require `hermes-opencode-go/OPENCODE_GO_API_KEY` at startup. The only additional credential pool allowed is `opencode-go` sourced from `env:OPENCODE_GO_API_KEY` at `https://opencode.ai/zen/go/v1`, without inline keys or tokens. Do not provision the optional OpenRouter, Anthropic or OpenAI key references in the activated overlay: their presence, even empty, stops bootstrap.

**Photon and Discord start gate:** Both overlays require all four `hermes-photon` keys on `default` and separate Discord credentials for each profile. Verify the approved allowlists, default home channels and distinct bot identities privately via the [credential checklist](hermes-desktop-secrets.md). Stop the old Photon adapter, sidecar and both old Discord consumers and prevent automatic restarts before starting the desktop gateway. While any old consumer is active, rehearse offline only. Stop if exclusive ownership or routing is uncertain.

Start the candidate by the [staged activation procedure](runbook-hermes-desktop-ssd.md#4-admit-then-activate-only-the-reviewed-subset), excluding Ingress until checks pass. Leave integrations requiring an `mcp-tokens` store off during rehearsal; the base remains fail-closed on every restart. After rehearsal, section 3 covers the separate `deploy/hermes/trial/desktop-activated` overlay for reviewed cron and MCP state. Require fresh OAuth consent or approved, protected provisioning per profile; never seed tokens from a migration copy or backup. Reissue any other required headless OAuth grants through approved operator flows. Confirm one gateway serves both profiles, then check both:

```sh
KUBECONFIG=~/kubeconfig-homelab kubectl -n hermes-desktop rollout status deployment/hermes-desktop --timeout=240s
KUBECONFIG=~/kubeconfig-homelab kubectl -n hermes-desktop exec deployment/hermes-desktop -- hermes --profile default doctor
KUBECONFIG=~/kubeconfig-homelab kubectl -n hermes-desktop exec deployment/hermes-desktop -- hermes --profile homelab doctor
```

- In both profiles, reopen a known migrated session, recover a known memory, find the reviewed skills and run a harmless fixture skill. Check that the jobs are visible but paused. Resolve discrepancies before exposing the service.
- Follow the [opt-in protected API selection and probes](hermes-desktop-secrets.md#opt-in-protected-console-api) before repointing Console Actions. After confirming the new Console egress rule is live, update the existing `console-actions` consumer's `CONSOLE_HERMES_URL` and protected bearer reference together through its approved deployment process. Verify an authorized operator can list sessions and start a harmless run through the private `hermes-desktop-api.hermes-desktop.svc.cluster.local:8642` endpoint; do not assume the old Service follows the new gateway. Verify any required skills-sync replacement and its owner. If either dependency cannot be restored on the desktop and no outage is approved, roll back; do not restart `hermes-0` alongside it.
- Enable Webapp session-token auth using `hermes-webapp/HERMES_DASHBOARD_SESSION_TOKEN` via ESO. Set `webapp.public_url` to the approved private `https://<hermes-tailnet-hostname>` origin. Confirm signed-out clients cannot read sessions, then publish the reviewed Tailscale Ingress and point Hermes Desktop in **remote backend** mode at that origin. Verify auth and session resume from the intended clients. If interactive browser sign-in is required, keep exposure closed until an approved compatible provider is tested.
- Verify **Photon** on the [approved receiving profile](hermes-desktop-plan.md#webapp-sign-in-and-phone-path). Confirm the pinned image runs its sidecar on pod loopback only (normally port `8789`), without a Service, Ingress or NetworkPolicy opening that port. In the approved window, send one disposable inbound message from an allowed sender, confirm it lands exactly once on that profile, and confirm the reply arrives at the intended destination. Verify the allowlist and home-channel routing against the private preflight record. Record only pass/fail, not message contents, users or channel IDs. Keep the laptop available for rollback until the round trip succeeds; if any check fails, roll back.
- Verify the native Discord adapters separately: `hermes-discord-default` for `default` and `hermes-discord-homelab` for `homelab`. In an approved channel for each bot, confirm one disposable inbound message and reply on the intended profile, with no duplicate delivery.

## 3. Adopt crons without duplicate runs

Use the staged `hermes-desktop-cron-policy` ConfigMap as an operator checklist; it is not a runtime policy engine. Keep jobs paused until the activation review. Compare each imported job's ID, owner, timezone, next due time, delivery target and last successful slot with the laptop inventory. Reuse the migrated job, not a new copy. Leave anything with missing input, an unknown prior run, or an unproven owner paused.

After rehearsal, verify that the legacy laptop consumers are stopped and drained, cannot auto-restart, and that the cluster `hermes-0` is stopped and held. Only then prepare the reviewed manifest on the verified SSD at `/mnt/hermes-state/.hermes-activation.json`, owned by `root:root` with mode `0444`. Keep the mount root root-owned and not gateway-writable. The file is outside the writable `state` subtree and must contain no credentials. For example:

```json
{
  "version": 1,
  "cutover_id": "reviewed-cutover-reference",
  "legacy_consumers_stopped": true,
  "profiles": {
    "default": { "allow_active_cron_ids": ["reviewed-job-id"] },
    "homelab": { "allow_mcp_tokens": true }
  }
}
```

Omitted profiles and permissions grant nothing. List only reviewed job IDs for their owning profile; do not repeat IDs within a profile or run the same ID on both profiles. Grant MCP access only to the reviewed profile's top-level `mcp-tokens` regular directory, without symlinks. The manifest attests the legacy stop; it does not perform or check it, start jobs, or provision tokens.

Only `desktop-activated` ships the immutable `ConfigMap/hermes-desktop-activation` in namespace `hermes-desktop`. For an ordinary redeploy, verify `activation.yaml` matches the existing ConfigMap and SSD manifest; do not generate another ID. For a new cutover after rollback, review a fresh unique `data.cutover_id` in Git and the matching SSD manifest. Never reapply a revoked ID. Stop if the existing immutable ConfigMap differs; do not overwrite it.

Preflight with `python3 deploy/hermes/trial/desktop/check-rehearsal.py /mnt/hermes-state/state --activation-manifest /mnt/hermes-state/.hermes-activation.json --expected-cutover-id "$cutover_id"`, using the reviewed ID from the rendered ConfigMap. Render `deploy/hermes/trial/desktop-activated` and use only its activation ConfigMap, bootstrap ConfigMap and `Deployment/hermes-desktop` in the approved staged rollout; do not blanket-apply the overlay or replace existing Ingress/NetworkPolicy selections. It updates the same Deployment, with one replica and `Recreate`, not a second gateway. A new pod refuses to start if the ConfigMap key is absent or its ID does not match the SSD manifest. Keep both records in place and verify one ready gateway after the rollout and a controlled restart in the approved window.

- Use `--no-agent` with a reviewed deterministic script for checks that do not need a model. Keep prompts to the task and one short result; omit chat history, broad tools, and extra context. Disable catch-up across the handover (use `--grace-minutes 0` where supported) and re-arm only a future slot; never use `--run-now` to clear a missed slot.
- For cheap model-assisted routines, the staged policy names `http://chat-model.agents.svc.cluster.local:8080/v1` and `qwen3:8b`. In the approved window, review the two narrowly scoped NetworkPolicies in `cron-policy.yaml` and apply only the reviewed policy alongside the checklist. Verify DNS, model ID and the route from the trial before enabling any job. Pin jobs to the local custom endpoint; verify no fallback to a cloud provider by testing an unavailable endpoint. Bound input, output and retries in the job/adapter; use a deterministic wrapper when the native job cannot enforce a required limit.
- Paid spend defaults to **$0/day and $0/month**; no cloud fallback. If Gavin later approves paid work, require an enforceable provider-side quota on a dedicated credential or leave the job paused. A ConfigMap value or prompt is not a billing control. Revalidate after changes to routing, provider or schedule.
- Once the activated Deployment is ready and both legacy gateways remain stopped, resume reviewed server jobs one at a time. Record the ownership switch and verify one expected execution and one delivery at the next due time. Never resume laptop and server copies together.

## 4. Seed both backups and rehearse a restore

If separate NAS storage is not available, keep the dual-destination backup suspended. The separately approved [B2-only trial](runbook-hermes-desktop-backup-b2.md) can run without it while retaining the Mac for rollback.

1. Provision a dedicated NAS-backed filesystem at the sibling mount `/srv/hermes-backup-nas`, outside the archive at `/srv/nas`. The existing weekly NAS job scans the archive as UID 1000 and excludes only `lost+found`; nesting the private restic repository there would cause read errors. Do not bind-mount a subdirectory of the archive, change archive permissions, or repartition a live filesystem. If approved separate NAS capacity is not available, leave the backup suspended and resolve storage with Gavin. Use a root-owned, non-writable bare mountpoint, persist the mount by UUID, and verify its independently recorded UUID with `findmnt --mountpoint /srv/hermes-backup-nas --output TARGET,SOURCE,UUID,FSTYPE` before writing. On the verified filesystem, install a root-owned, mode `0444` `.hermes-backup-nas` containing exactly `hermes-desktop-backup` and a newline. Create only the `repository/` child writable by UID:GID `10000:10000` (mode `0700`). Leave neither child under the bare mountpoint. The retained local PV uses the sibling mount, not a dynamic StorageClass or `DirectoryOrCreate`. Confirm 50 GiB of NAS headroom and space for the 8 GiB snapshot volume plus cache on the node's ephemeral filesystem.
2. After ESO resolves the approved backup references, initialize **separate** restic repositories once: the NAS child above and the dedicated B2 path supplied by `hermes-backup-offsite/repository`. Inject each password and the scoped B2 credentials through the protected operator process, not arguments, logs or Git. Confirm repository identities are different; do not create repositories on a transient backup failure. Review the backup PV, PVC, policy, generated snapshot ConfigMap and suspended CronJob together; server-dry-run the selection before the approved apply. Select by kind and name, not all trial resources.
3. Seed a manual Job from the suspended CronJob. The init container takes read-only online SQLite backups including committed WAL changes, integrity-checks each DB and atomically publishes the staged directory only on success. Restic sends that same staging tree to NAS and offsite independently. SQLite consistency is per database, not a global application transaction across files; take the cutover baseline while quiet if a single point across both profiles is required. Symlinks, transient files and credential files are excluded. If an idle WAL-mode DB cannot be opened read-only without its WAL/SHM files, investigate rather than forcing SQLite's immutable mode against live state.

```sh
KUBECONFIG=~/kubeconfig-homelab kubectl -n hermes-desktop create job hermes-desktop-backup-seed --from=cronjob/hermes-desktop-backup
KUBECONFIG=~/kubeconfig-homelab kubectl -n hermes-desktop wait --for=condition=Complete job/hermes-desktop-backup-seed --timeout=3h
```

4. On an isolated recovery host, select the seed's exact snapshot ID independently in each repository using `restic snapshots --host hermes-desktop --tag hermes-state`. Restore each to a different fresh scratch directory with `restic restore "$snapshot_id" --verify --target "$restore_dir"`. Compare both restored profile trees against the seed's expected data and run the section 1 SQLite checks under the restored `snapshot/state` directory. Open the restored trees using the same digest-pinned image without outbound networking, real credentials, or a gateway: run `hermes --profile default doctor` and `hermes --profile homelab doctor` with `HERMES_HOME` pointing at that scratch state. Check sessions, memory and skills against a known fixture; distinguish expected offline auth/connectivity warnings from database or profile errors. Record recovery time, snapshot IDs and results without contents. Never restore onto the live claim.
5. After both restores pass, review and unsuspend the nightly schedule (02:15 UTC) and watch the first scheduled Job. Once the pod starts and stages a snapshot, a NAS marker or restic error does not suppress the B2 attempt, but either leg failing makes the Job fail. A NAS volume mount error that prevents pod startup still blocks both legs. Monitor both repositories' freshness, not just CronJob creation; a failed transfer should alert. Set approved separate retention and maintenance for both repos (e.g., 14 daily and eight weekly points, with operator-owned check/prune). Suspend and drain backup Jobs before imports or rollback.
6. Extend the [Work SSD headroom pattern](../deploy/work-ssd-headroom/README.md) to `/mnt/hermes-state`. Inventory existing alarms first and adopt the existing Hermes check if present; never duplicate a schedule or reuse the Work job's deduplication state or destination. Check the recorded UUID before measuring free bytes/inodes and report missing/wrong mount as unhealthy. Set warning and critical thresholds from measured growth and staging needs; verify transition/reminder deduplication and recovery with fixture samples. Keep the existing Work workhorse and its scope unchanged.

## 5. Close the window or roll back

Cutover is complete only when both profiles, tailnet auth, Desktop, Photon and Discord round trips, Console API and skills-sync handoff, job ownership, both backups, restore rehearsal, and a reboot test with the correct mount all pass. Recheck `hermes-0` remains stopped and no duplicate gateway, adapter or schedule is active. Preserve the quiesced laptop copy **read-only for two weeks**; keep the old PVC and rollback launch settings intact. To resume later, make a writable copy rather than editing that baseline.

If any gate fails or the owner orders rollback:

1. Stop traffic and revoke the trial route per the SSD runbook. Pause and drain trial crons and backup Jobs, and disconnect trial adapters and the bridge. Prevent reapplication of the activated overlay during rollback. Delete `ConfigMap/hermes-desktop-activation` in namespace `hermes-desktop` and verify its absence; new pods cannot activate even if the SSD manifest remains. Deletion does not stop a running pod: scale `Deployment/hermes-desktop` to zero, wait for all its pods to terminate, and confirm there is no writer. On the verified SSD, remove `/mnt/hermes-state/.hermes-activation.json` and verify its absence. Revert `Deployment/hermes-desktop` to the rendered base `deploy/hermes/trial/desktop` pod template and bootstrap ConfigMap, setting replicas to **zero before applying** the rendered Deployment. Apply only those reviewed objects. Before starting either legacy gateway, verify the desktop remains at zero with no pods and its init container no longer has the activation arguments or environment binding. Preserve a SQLite-consistent final cluster snapshot and note every session and cron slot since cutover. Reconcile required deltas offline into a fresh writable laptop copy; never blindly overwrite the read-only fallback.
2. Restore the recorded ownership and connection settings so the legacy gateways will not compete for any adapter, token or job. After confirming the desktop gateway is stopped, Homelabby and the deployer operator suspend both CronJobs and drain their Jobs again. Check the original `data-hermes-0` is bound and there is no pending legacy Hermes rollback request. Until the hold is removed, the same ban on full-cluster, Hermes base, app stack and other applies that include `agents/StatefulSet/hermes` still applies. Restore the approved legacy connection and launch settings, scale back to `replicas: 1`, then remove the hold:

   ```sh
   KUBECONFIG=~/kubeconfig-homelab kubectl -n agents scale statefulset/hermes --replicas=1 &&
     KUBECONFIG=~/kubeconfig-homelab kubectl -n agents annotate statefulset/hermes deployer.homelab/hermes-legacy-hold-
   ```

   If the ConfigMap is missing, restore it from the approved deployer manifests before resuming the workers. Verify `spec.replicas` is `1` and the hold annotation on the StatefulSet is absent. Before restoring either CronJob's prior suspension setting, verify both are still suspended and have the verified signed ops digest and expected commands, as in section 1. Check the next full deployer pass reconciles Hermes normally and leaves `spec.replicas` at `1`. If no full pass is due, request one using the [deployer runbook](../deploy/deployer/README.md#each-pass). Verify `hermes-0` readiness, skills-sync and the authenticated Console API through the original private Service after restoring the consumer configuration. Do not import desktop changes onto the retained PVC without separate reconciliation.

3. With the desktop adapter and sidecar confirmed stopped, repoint Desktop and Photon to the recorded laptop endpoints. Restore the laptop's original Photon profile, credential references, allowlist and home channel privately; restart its original gateway/adapter supervisor. Keep the desktop at zero while legacy adapters own Photon or Discord; removing required bindings is not a supported rehearsal mode. Run both doctors and verify client and adapter round trips, including an approved Photon inbound and reply on the restored laptop profile with no duplicate consumer. Resume only previously enabled jobs on their recorded owner at future slots. Keep trial crons paused; record ownership and the first execution, and retain the SSD, NAS and offsite recovery points for review.
