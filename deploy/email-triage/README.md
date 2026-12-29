# Email triage rollout

The standalone candidate reuses `agents/email-triage`, hourly at minute 15, with no overlapping scheduled Jobs and no Job retries. It stays suspended with both `TRIAGE_MODE=dry-run` and `--dry-run`. Do not run the base's legacy image; this rollout depends on the companion worker from #1138.

The worker alone writes its private state and audit under `/var/lib/triage`. The dedicated Longhorn class retains two replicas on approved disks and does not opt into the shared backup group. The RWX claim lets the monitor read on a different node without blocking the worker; the monitor mounts it read-only and serves only allowlisted aggregate `health.json` fields. It has no Executor or OAuth configuration, Kubernetes API token, or network egress. Before provisioning, verify two approved disks on distinct nodes, healthy Longhorn CSI and NFS client support, and the monitor's policy exclusion. Do not delete the claim on rollback or put it in a shared backup, log, or metrics pipeline.

## Stage (operator only)

1. Wait for the companion worker to land and for successful main CI to publish it. Record the reviewed release commit and the published `ghcr.io/gwkline/homelab/email-triage@sha256:…` reference. The staging guard requires Cosign and checks the main CI signature for that exact commit and digest; it rejects the known legacy digest, tags, and placeholders.
2. From the repo root, set `TRIAGE_IMAGE` and `TRIAGE_RELEASE_SHA` from that reviewed release. Stage only the triage objects:

   ```sh
   stage_dir=$(mktemp -d)
   node deploy/email-triage/stage.ts "$TRIAGE_IMAGE" "$TRIAGE_RELEASE_SHA" > "$stage_dir/triage.yaml"
   ```

   Stop if staging fails. Before any rollout, review the staged names and diff, and run a scoped server-side dry-run:

   ```sh
   KUBECONFIG=~/kubeconfig-homelab kubectl get --ignore-not-found -o name -f "$stage_dir/triage.yaml"
   KUBECONFIG=~/kubeconfig-homelab kubectl diff --server-side -f "$stage_dir/triage.yaml"
   KUBECONFIG=~/kubeconfig-homelab kubectl apply --server-side --dry-run=server -f "$stage_dir/triage.yaml"
   ```

3. Use the reviewed Git rollout, not a whole-base or home-overlay apply. The deployer does not manage these objects. Stage the shared monitoring changes by object name: NetworkPolicy `agents-egress-default`, ConfigMaps `victoriametrics-scrape` and `backup-alert-rules`, StatefulSet `victoriametrics` (to enable scrape-config reload), and Deployment `backup-alerts`. Confirm the new target appears. If the notifier was already opted in, preserve its opt-in patch and pin the newly published signed `backup-alerts` image that recognizes the triage alerts. Otherwise use blackhole first. Follow the [existing approved route opt-in](../victoriametrics/README.md#stage-and-enable-operator-only) and get explicit approval for email triage notifications on that topic. No new route or credential is needed.

## Verify and roll out

1. **Executor auth:** Verify the approved worker credential authenticates to the intended Executor v2 endpoint and permits the approved calls. Do not print the credential. A successful MCP connection does not prove Gmail authorization.
2. **OAuth and account binding:** Independently verify the Gmail OAuth scopes and positively match the approved account and connection to an exclusively personal mailbox using the worker's binding check. Before **any** search, list, snippet, or other message fetch, both checks must succeed. Do not use the default connection, fall back to another account, or infer scope from a negative filter. Stop on ambiguity.
3. Pause duplicate schedulers and consumers, including the Mac pipeline. Confirm no scheduled or manual triage Job is active; `Forbid` does not prevent a manually created Job from overlapping another Job.
4. Run a **synthetic canary** against an isolated evaluator, synthetic CronJob/aggregate metrics, and an approved sink or canary window. With the fixture active, force a stale or never-run incident and each of `auth`, `scope`, `degraded`, and `error`. Restore fresh `ok` data and confirm alert clearance and device receipt. Repeat with a suspended fixture and confirm silence. Simulate an unavailable monitor separately. Never change a real mailbox or backup to test delivery.
5. After the owner approves a one-off shadow run, render its Job from the staged CronJob template, verify that it retains both dry-run controls, and have the operator run only that Job. Keep the schedule suspended. Inspect only aggregate outcomes and review guard counts with the owner. If approved, enable hourly **shadow** operation through Git and check that the latest attempt and success are fresh. Enabling writes requires separate explicit owner approval and a separately reviewed Git change; no step here enables writes.

The evaluator reads suspension independently from kube-state-metrics, not the worker. After two hours without a first record, an active schedule is never-run; after two hours without a recent attempt or success, it is stale. An unreadable aggregate or unavailable scrape has a separate monitor alert. A clearance means the condition stopped firing, not necessarily that the worker succeeded: check for suspension, sensor loss, or a fresh `ok` result.

## Rollback

Restore `suspend: true` and both dry-run controls through reviewed Git changes. Suspension does not stop existing Jobs; the operator must stop any active write Job and confirm duplicate schedulers remain paused. Keep the PVC and private records, and verify no further attempts occur. To disable delivery, restore the notifier to blackhole using the approved route's rollback procedure (coordinate first if backups use the same route). Rollback prevents future writes; it does not undo mailbox mutations.
