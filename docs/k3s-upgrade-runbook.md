# k3s upgrade runbook

Which k3s the cluster tracks, when it moves, and how to move it back. First-time setup is [runbook-server-cluster.md](runbook-server-cluster.md).

## Version policy

**Track the latest stable minor; stay one behind only while a regression that affects this cluster is open in the latest one.** "Stable" is the `stable` channel at <https://update.k3s.io/v1-release/channels>.

| Item           | Value          |
| -------------- | -------------- |
| Pinned version | `v1.36.6+k3s1` |
| Tracked minor  | `1.36`         |

`K3S_VERSION` in [versions.ts](../tools/host-ops/src/versions.ts) is what bootstrap installs and what every node should run; a test keeps this table equal to it.

The tracked minor is behind the policy: the stable channel served `v1.37.4+k3s1` on 2026-12-27 and no regression is recorded here to justify holding, so 1.37 is due in the next window. To hold instead, link the open regression in this section.

## Cadence

- **First Saturday of each month:** take the newest patch of the tracked minor, or the next minor when the policy calls for it. Skip the window only if nothing newer exists.
- **Out of band:** a security fix that affects this cluster does not wait.
- **One minor at a time**, per the Kubernetes [version skew policy](https://kubernetes.io/releases/version-skew-policy/).

In every window, first check for drift. It exits non-zero if any node's kubelet is not the pinned version:

```sh
KUBECONFIG=~/kubeconfig-homelab node tools/host-ops/src/rebuild-check-main.ts --phase nodes
```

Renovate opens the PR when a newer release exists; it cannot see what the nodes run, which is what this check is for.

## 1. The upgrade PR

The change goes through the normal gate:

1. Rehearse the new tag ([Rehearsal](#rehearsal)) and add a row to the log.
2. Update `K3S_VERSION` and `K3S_INSTALLER_SHA256` in `tools/host-ops/src/versions.ts`, the table above, and tests that quote the old tag. Get the hash with `curl -fsSL https://raw.githubusercontent.com/k3s-io/k3s/<new-tag>/install.sh | sha256sum`.
3. For a new minor, check that CloudNativePG, Longhorn, policy-controller and the Tailscale operator support it, and move the kind node image and `kubectl` pins in `.github/workflows/e2e.yaml`, `scripts/ci/manifest-smoke.ts`, `tools/apps-iac/src/verify-deployer-pg.ts` and `tools/bootstrap-iac/alchemy.run.ts`.
4. Merge once `ci` is green.

**Manual apply:** the deployer applies workloads, never k3s. After the merge, do steps 2–4 on the nodes. Until then the drift check fails, which is correct.

## 2. Pre-flight

1. `KUBECONFIG=~/kubeconfig-homelab node tools/host-ops/src/rebuild-check-main.ts` passes apart from the expected kubelet drift. Fix anything else first. [#360](https://github.com/gwkline/homelab/issues/360) tracks gaps in what this check proves.
2. Record the old tag (`k3s --version`) and, on **every** node, keep the old binary: `sudo cp /usr/local/bin/k3s /usr/local/bin/k3s.previous`.
3. Find the datastore on each server. `/var/lib/rancher/k3s/server/db/etcd` means embedded etcd; `db/state.db` without it means SQLite. Back it up accordingly, and copy the backup off the host.

   Embedded etcd (on the first server, the one that did not join another):

   ```sh
   sudo k3s etcd-snapshot save --name pre-upgrade
   sudo ls /var/lib/rancher/k3s/server/db/snapshots/
   sudo tar czf ~/k3s-pre-upgrade.tgz /var/lib/rancher/k3s/server/db/snapshots \
     /var/lib/rancher/k3s/server/token /var/lib/rancher/k3s/server/cred /etc/rancher/k3s
   ```

   SQLite (the API is down while k3s is stopped):

   ```sh
   sudo systemctl stop k3s
   sudo rm -rf /var/lib/rancher/k3s/server.pre-upgrade   # or cp nests inside the last one
   sudo cp -a /var/lib/rancher/k3s/server /var/lib/rancher/k3s/server.pre-upgrade
   sudo tar czf ~/k3s-pre-upgrade.tgz /var/lib/rancher/k3s/server.pre-upgrade /etc/rancher/k3s
   sudo systemctl start k3s
   ```

   The archive holds the server token and encryption keys: keep it private. Snapshots and datastore copies do not include local-path or Longhorn volume data; see the [backup inventory](backup-restore-inventory.md).

## 3. Upgrade

Servers first, one at a time, then agents. Replacing the binary keeps the unit, join settings and datastore as they are. Do not use `bootstrap.sh server` to upgrade a SQLite server: it converts the datastore to etcd.

```sh
tag=<new-tag>   # e.g. v1.37.4+k3s1
arch=amd64      # arm64: arch=arm64 and bin=k3s-arm64
bin=k3s
url="https://github.com/k3s-io/k3s/releases/download/$tag"
curl -fsSLO "$url/$bin" && curl -fsSLO "$url/sha256sum-$arch.txt"
grep " $bin\$" "sha256sum-$arch.txt" | sha256sum -c -   # stop unless OK
sudo systemctl stop k3s                                 # agent: k3s-agent
sudo install -m 0755 "$bin" /usr/local/bin/k3s
sudo systemctl start k3s                                # agent: k3s-agent
```

Before the next node, confirm this one is `Ready` on the new version (`KUBECONFIG=~/kubeconfig-homelab kubectl get nodes`) and, with three servers, that all etcd members are healthy ([Verify HA](runbook-server-cluster.md#verify-ha)). If the PR also changed `bootstrap/*.yaml`, install those files before starting k3s.

## 4. Post-flight

1. `KUBECONFIG=~/kubeconfig-homelab node tools/host-ops/src/rebuild-check-main.ts` passes, including the kubelet version of every node.
2. Console smoke: open `https://console.<tailnet>.ts.net`; Machines lists every node as healthy, and the Apps and Automations pages load with current data.

## 5. Rollback

Roll back when a node will not become Ready, or the post-flight fails and cannot be fixed forward within the window. Restoring the datastore **discards every API change since the backup**. Volume contents are not rolled back, and volumes created since the backup are left unreferenced. A new minor cannot be rolled back without the datastore restore.

1. On every node run `sudo /usr/local/bin/k3s-killall.sh`. This stops k3s and all pods.
2. On every node: `sudo install -m 0755 /usr/local/bin/k3s.previous /usr/local/bin/k3s`. Restore `/etc/rancher/k3s` from the archive if the upgrade changed it. Do not start k3s yet.
3. Restore the datastore.

   Embedded etcd, on the first server. Set `snapshot_path` to the full path of the pre-upgrade local snapshot:

   ```sh
   sudo k3s server --cluster-reset --etcd-s3=false --cluster-reset-restore-path="$snapshot_path"
   sudo systemctl start k3s
   ```

   Wait until it is Ready. Then on each other server, one at a time:

   ```sh
   sudo mv /var/lib/rancher/k3s/server/db "/var/lib/rancher/k3s/server/db.failed-upgrade.$(date +%s)"
   sudo systemctl start k3s
   ```

   Node status comes from the restored snapshot and can read `Ready` before a server has rejoined, so confirm etcd health ([Verify HA](runbook-server-cluster.md#verify-ha)) before the next one.

   SQLite:

   ```sh
   sudo mv /var/lib/rancher/k3s/server "/var/lib/rancher/k3s/server.failed-upgrade.$(date +%s)"
   sudo cp -a /var/lib/rancher/k3s/server.pre-upgrade /var/lib/rancher/k3s/server
   sudo systemctl start k3s
   ```

4. Start the agents (`sudo systemctl start k3s-agent`), then run the [post-flight](#4-post-flight). The drift check fails until the pin PR is reverted, so revert it.

Upstream: [Rolling back K3s](https://docs.k3s.io/upgrades/roll-back).

## Rehearsal

[k3s-rollback.sh](../tools/host-ops/rehearsal/k3s-rollback.sh) upgrades and rolls back a disposable k3s cluster in Docker, using this repo's server config and audit policy (etcd snapshots, secrets encryption). It needs Docker with privileged containers.

```sh
./tools/host-ops/rehearsal/k3s-rollback.sh etcd <new-tag>     # three servers
./tools/host-ops/rehearsal/k3s-rollback.sh sqlite <new-tag>   # one server
```

It fails unless every server returns to the old version, an object and a Secret made before the backup are readable, an object made after the upgrade is gone, the API accepts writes, and each rejoined etcd server serves an object written after the restore.

It does not exercise systemd, `k3s-killall.sh`, agents, the kubelet settings, Keepalived, workloads or volume data; swapping the container image stands in for swapping the binary. It is not a test of the live cluster.

### Log

| Date | Mode | Path | What happened |
| --- | --- | --- | --- |
| 2026-12-27 | etcd, three servers | `v1.36.6+k3s1` → `v1.37.4+k3s1` → `v1.36.6+k3s1` | Passed. Rolling upgrade, then cluster-reset from the pre-upgrade snapshot on server 1 and rejoin of servers 2 and 3 with empty datastores. Earlier objects and the encrypted Secret came back; the post-upgrade object did not. |
| 2026-12-27 | SQLite, one server | `v1.36.6+k3s1` → `v1.37.4+k3s1` → `v1.36.6+k3s1` | Passed. Restored the copied `server` directory; same checks. |
