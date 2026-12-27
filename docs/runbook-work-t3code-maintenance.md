# Work T3 rollout maintenance

Work T3 is a single-replica StatefulSet. A pod-template change can replace the serving pod, including a change only to the pinned image digest. This gate covers the deployer and Console-queued rollback worker, not direct applies, manual restarts, node failures, or eviction. Kubernetes Ready is not evidence that users are idle.

## Activate the gate after merge

Wait for green CI and E2E on main and for publication of the signed ops image containing the gate. Pin that immutable digest in **both** deployer CronJob manifests through Git. A cluster admin must then suspend both schedules, let already-running Jobs finish, and apply the updated pins with `kubectl apply -k deploy/deployer/base`. Verify both schedules reference the new digest before restoring their prior suspension settings. Do not open a window while either worker still runs the old binary.

## Schedule a rollout

1. Confirm the interruption is acceptable with the people using Work T3. Check which commit is eligible for deployment and which signed, pinned image it will use. The next pass picks the latest eligible manifests and images at the time it runs, not a release queued when the window was opened.
2. With the intended homelab kubeconfig, annotate the rollback queue using a new approval ID and planned UTC timestamps (these example values are placeholders). Use a start-inclusive, end-exclusive interval of at most four hours. Choose enough time for boot, validation and a separate rollback approval if needed.

   ```sh
   kubectl -n agents annotate configmap deployer-rollback --overwrite \
     'deployer.homelab/work-t3code-maintenance-window={"id":"replace-with-a-new-unique-id","startsAt":"2030-01-15T09:00:00Z","expiresAt":"2030-01-15T09:30:00Z"}'
   ```

3. The pass rechecks when the annotation changes or the window opens. An unchanged template does not consume approval. A changed or unreadable live template needs an open window and a successful server dry run. The deployer records the ID in `deployer.homelab/work-t3code-maintenance-consumed` **before** attempting the apply; a failure still spends it. Do not edit this ledger or reuse a prior ID. A pass marked `deferred` has not applied the Work change; `reconciled` is not proof of readiness; `healthy` means the Kubernetes rollout was confirmed.
4. Revoke any unused approval at the end of the planned work. Revocation does not cancel a rollout whose apply already started.

   ```sh
   kubectl -n agents annotate configmap deployer-rollback deployer.homelab/work-t3code-maintenance-window-
   ```

## Explicit break-glass

For an urgent outage, an authorized operator can use the same annotation with a new ID, `"breakGlass":true`, a brief non-sensitive `"reason"`, and a UTC interval no longer than one hour. It still requires an explicit open window and spends the ID once. It does not bypass dry-run admission or record an unready rollout as healthy.

```sh
kubectl -n agents annotate configmap deployer-rollback --overwrite \
  'deployer.homelab/work-t3code-maintenance-window={"id":"replace-with-a-new-unique-id","startsAt":"2030-01-15T09:00:00Z","expiresAt":"2030-01-15T09:30:00Z","breakGlass":true,"reason":"Urgent service recovery"}'
```

## Validate and recover

Allow roughly one minute for a cold image pull, then time for startup probe retries. The deployer waits up to 150 seconds for rollout status. Where supported, use the node's usual runtime tooling to pre-pull the exact signed digest without changing the running pod, after verifying node disk headroom. Do not loosen probes, hardening, or storage guards to shorten a window.

In a future approved validation window, confirm all of the following:

- `kubectl -n work rollout status statefulset/work-t3code --timeout=150s` succeeds and the replacement pod reports Kubernetes Ready.
- From an authorized tailnet client, HTTPS `/` and `/.well-known/t3/environment` on the Work T3 endpoint each return HTTP 200.
- An existing paired client reconnects without re-pairing. Keep endpoint names and any evidence with private data out of public artifacts.

If the check fails, do not mark the rollout as restored. For a Console rollback, pause the regular deployer and wait for it to become idle as described in [the deployer rollback procedure](../deploy/deployer/README.md#rollback). Open a **new** approved window or break-glass approval before requesting rollback to the previous recorded healthy template. An unapproved request fails without applying the rollback. If a resumed rollback needs to delete an old unready pod, open a new approval for that mutation as well. Re-run the validation checklist against the restored version. A Git revert also needs approval to change the template; plan separately for what the deployer will converge to before resuming its schedule.
