# Server cluster runbook — first-time hardware, OS, and k3s

From bare machines to Ready k3s nodes, plus the one-time external accounts. The HA target is three k3s **servers** with embedded etcd, a floating LAN API address, and one **agent**. One server can run by itself before peers join. Once three etcd members are configured, two must be online to make progress: one surviving server alone does not provide a functioning API. Deploying the cluster itself is [rebuild-runbook.md](rebuild-runbook.md).

| Placeholder     | Meaning                              |
| --------------- | ------------------------------------ |
| `<user>`        | your username on the servers         |
| `<server-ip>`   | Reserved LAN IP of the first server  |
| `<api-vip>`     | Unused, reserved floating LAN API IP |
| `<agent-ip>`    | LAN IP of an agent node (optional)   |
| `<github-user>` | GitHub owner of this repo            |

## 0. Prerequisites

- 1+ x86_64 (or arm64) machines; Ethernet preferred. For sizing: the current server has 32 CPUs, 64 GB of RAM and a root filesystem of about 60 GB, and its pods request about 5 CPUs, 10 GiB of memory and 19 GiB of ephemeral storage (`kubectl describe node`). PVCs share that filesystem ([ADR-005 D3](adr/adr-005-metrics-logging-stack.md#d3-retention-and-disk-budget)).
- A 4 GB+ USB stick, and a laptop to drive everything from

## 1. BIOS (per machine, monitor attached)

- **Restore on AC Power Loss → Power On**, so machines return after an outage
- **Boot mode → UEFI** (CSM/Legacy off)
- **Secure Boot off** (avoids driver/MOK friction)

## 2. Ubuntu Server 24.04 LTS (per machine)

1. Flash `ubuntu-24.04.x-live-server-amd64.iso` with [balenaEtcher](https://etcher.balena.io/) or `dd`.
2. Installer: Ubuntu Server (no extras), DHCP, **use entire disk** with the default LVM layout (bootstrap grows the root volume to fill it), user `<user>`, hostname `agent-1`, `agent-2`, …, **[x] Install OpenSSH server**, no snaps.
3. Reboot and reserve each host's LAN IP in DHCP. Set `ip` (server 1), `server-2`, `server-3`, and `api-vip` in `clusters/home/node/node.yaml` before applying the core set. For a standalone server without HA addresses, repeat its reserved LAN IP in the remaining fields; do not pick unused-looking addresses on a live LAN.

Headless physical hosts also need `nomodeset`, or a reboot without a monitor can hang:

```sh
sudo sed -i 's/^GRUB_CMDLINE_LINUX_DEFAULT=.*/GRUB_CMDLINE_LINUX_DEFAULT="quiet splash nomodeset"/' /etc/default/grub
sudo update-grub
sudo grep -c nomodeset /boot/grub/grub.cfg   # must be >= 1
```

## 3. Bootstrap k3s + Tailscale

`bootstrap/bootstrap.sh` installs pinned, sha256-verified Tailscale (with Tailscale SSH) and k3s, plus `open-iscsi` (with `iscsid` enabled) and `nfs-common` for Longhorn replicated storage. It requires Ubuntu 24.04 on amd64/arm64 and a non-root sudo user.

Shared k3s/kubelet settings live in `bootstrap/k3s-config.yaml` (`/etc/rancher/k3s/config.yaml`) and `bootstrap/kubelet-config.yaml` (`/etc/rancher/k3s/kubelet-config.yaml`), while server-only settings (disabled add-ons, secrets encryption, audit log, controller-manager GC) live in `bootstrap/k3s-server-config.yaml` (`/etc/rancher/k3s/config.yaml.d/05-server.yaml`, installed on servers only because `k3s agent` rejects server-only keys); the script also raises the inotify limits. To change a setting on a running node, edit the file in git and re-run the script with the same role (or reload with `k3s-killall.sh` + `systemctl start` per `docs/node-storage-policy.md`).

Initialize the first server (omit `K3S_API_VIP` only for a standalone cluster without a floating address):

```sh
ssh <user>@<server-ip>
sudo apt-get install -y git
git clone https://github.com/<github-user>/homelab.git && cd homelab
K3S_API_VIP=<api-vip> ./bootstrap/bootstrap.sh server
```

On each new server, clone the same revision and run the following **one at a time**. Get the join token from `/var/lib/rancher/k3s/server/node-token` on the first server via a trusted session and paste it only into the hidden prompt. All servers must use the same critical k3s settings. Allow TCP 2379–2380 between the servers (not from agents or the internet), TCP 6443 from trusted nodes/admin clients, and the required [k3s node traffic](https://docs.k3s.io/installation/requirements#networking).

```sh
K3S_API_VIP=<api-vip> ./bootstrap/bootstrap.sh server <server-ip>
```

Check each join before starting the next. A two-member etcd cluster needs both members; do not pause in that state. Bring up the [floating API address](#floating-api-address), then bootstrap the fourth machine:

```sh
ssh <user>@<agent-ip>
sudo apt-get install -y git
git clone https://github.com/<github-user>/homelab.git && cd homelab
./bootstrap/bootstrap.sh agent <api-vip>   # prompts for the node token
```

`sudo k3s kubectl get nodes` should show three Ready nodes with the `control-plane,etcd` roles and one Ready agent. Run the [HA verification](#verify-ha) before switching clients over.

### Floating API address

Place all three servers on the same Ethernet LAN. Exclude the VIP from the DHCP pool and do not assign it as a secondary address manually. Install `keepalived` on each server (`sudo apt-get install -y keepalived`) and put the following in `/etc/keepalived/keepalived.conf`. Replace `LAN_INTERFACE`, `API_VIP`, and `LAN_PREFIX` (for example, `24`) on each host. Choose a VRID unused on that LAN; allow VRRP (IP protocol 112) on the server LAN interfaces. Keep the config root-owned and do not start Keepalived before the substitutions.

```text
global_defs {
    enable_script_security
    script_user root
}

vrrp_script k3s_ready {
    script "/usr/local/bin/k3s kubectl --kubeconfig=/etc/rancher/k3s/k3s.yaml --server=https://127.0.0.1:6443 --request-timeout=2s get --raw=/readyz"
    interval 3
    timeout 3
    fall 2
    rise 2
    init_fail
}

vrrp_instance K3S_API {
    state BACKUP
    interface LAN_INTERFACE
    virtual_router_id 51
    priority 100
    advert_int 1
    virtual_ipaddress {
        API_VIP/LAN_PREFIX dev LAN_INTERFACE
    }
    track_script {
        k3s_ready
    }
}
```

Start it with `sudo systemctl enable --now keepalived`. Keepalived advertises the address only on a server with a ready local API, without relying on a Kubernetes Lease. Verify only one server owns the VIP (`ip -4 addr show` on each). If VRRP is blocked, fix the LAN before relying on the VIP; never make all three advertise it independently. This is a LAN endpoint: a remote client needs a trusted route to that LAN or a separate tailnet endpoint. Never forward port 6443 from the internet.

For tailnet host access, use `ssh <user>@<node-tailnet-name>` and complete the browser authentication prompt if the Tailscale SSH policy is in check mode. Tailscale SSH handles tailnet port 22; LAN port 22 still uses the host's OpenSSH server. The Work Docker VM firewall manages only its own listener and process traffic, not either host SSH path. If LAN SSH times out, check the node's current LAN address and DHCP reservation before changing firewall policy.

## 4. kubectl from the laptop

```sh
brew install kubectl helm                                   # or see kubernetes.io/docs/tasks/tools
ssh <user>@<server-ip> sudo cat /etc/rancher/k3s/k3s.yaml > ~/kubeconfig-homelab
chmod 600 ~/kubeconfig-homelab
sed -i '' "s|127.0.0.1|<api-vip>|" ~/kubeconfig-homelab   # GNU sed: drop the ''
export KUBECONFIG=~/kubeconfig-homelab
kubectl get nodes
```

Use `<server>.<tailnet>.ts.net` instead of the VIP only when there's no route to the LAN; that name targets one server, not the HA address. Bootstrap writes the tailnet DNS and IP SANs and optional LAN VIP to `/etc/rancher/k3s/config.yaml.d/10-tailnet.yaml` on each server. If the tailnet IP is missing from the serving certificate, check the host's drop-in and have the operator add the missing `tls-san` entry and verify the renewed certificate during an approved k3s maintenance window. Keep the cluster CA in the kubeconfig, remove any `insecure-skip-tls-verify` setting, and verify through the intended endpoint with `kubectl --kubeconfig ~/kubeconfig-homelab get --raw=/readyz`.

Keep kubectl on the same major version and within one minor of the server. If kubectl is too old, run `brew upgrade kubernetes-cli` or install a matching release from [dl.k8s.io](https://dl.k8s.io/). If it is too new, install a matching release instead of upgrading. This local check looks for a configured CA and checks client skew against the [repo's k3s pin](../tools/host-ops/src/versions.ts). Use `--server-version` if the deployed version differs. It does not connect to the API or verify the certificate.

```sh
node tools/host-ops/src/admin-hygiene-main.ts --kubeconfig ~/kubeconfig-homelab
```

For an opt-in, read-only check of verified API access off LAN, see [Remote API access](remote-api-access.md). LAN VIP verification alone does not prove off-LAN access survives a server failure.

## Gate the one-to-three transition

`quorum-gate` reads files you supply and `clusters/home/node/node.yaml`, and prints the phase, reasons, next human step, forbidden actions, read-only checks and rollback. It never contacts a host or runs bootstrap, so its verdict is only as good as the evidence. Run `preflight` before every step that changes a server, and `postflight` after the second join. After that join, `preflight` only warns about the VIP, failover and DNS results, because Keepalived, CoreDNS HA and the failover drill produce them; `postflight` requires all three. Do not start the drill while `VIP_NOT_SERVING` is shown. Exit 0 passes, 3 blocks, 1 means unreadable input and 2 wrong usage.

```sh
node tools/host-ops/src/quorum-gate-main.ts preflight --fixture tools/host-ops/fixtures/quorum-gate/standalone-baseline.json --now 2026-07-01T13:00:00Z
node tools/host-ops/src/quorum-gate-main.ts postflight --fixture tools/host-ops/fixtures/quorum-gate/healthy-three.json --node-config tools/host-ops/fixtures/quorum-gate/node-ha.yaml --now 2026-07-01T13:00:00Z
```

For real hardware, keep `--inventory`, `--observed` and `--evidence` JSON files outside Git. The first two use the fleet inventory field names (logical IDs; extra fields are ignored). Copy the shape of the `evidence` section in [healthy-three.json](../tools/host-ops/fixtures/quorum-gate/healthy-three.json); unknown fields there are rejected. Record `"unknown"` or `"untested"` for anything not checked. Never put a token or key in a file, and do not read key files to fill one in. The report shows logical IDs only, no addresses or identities.

| Evidence | Collect read-only, on an approved session |
| --- | --- |
| Datastore | `sudo test -f /var/lib/rancher/k3s/server/db/state.db`, `sudo test -d /var/lib/rancher/k3s/server/db/etcd/member`, and whether `datastore-endpoint` is configured. Node count and roles prove nothing. |
| Server | `k3s --version`, `sudo k3s secrets-encrypt status`, critical flags (including the Helm and cloud controller switches, egress selector mode and embedded registry) from `/etc/rancher/k3s/` and the unit, certificate SANs. `identityRef` and `clusterCaRef` are private aliases you assign after comparing host and public CA identity. |
| Hardware | Always-on approval, wired NIC and reservation, independent boot, SSD suitability and measured etcd WAL fsync p99 (10 ms or less, the [etcd guidance](https://etcd.io/docs/v3.5/faq/#what-does-the-etcd-warning-apply-entries-took-too-long-mean)) under representative load. |
| Membership | `etcdctl member list` and `endpoint health --cluster` with `--command-timeout=5s` ([Verify HA](#verify-ha)), including learners. |
| Network | Reserved addresses, VIP excluded from DHCP and unused, same segment with VRRP allowed, `kubernetes` EndpointSlice addresses, the applied CIDRs of every `homelab.gwkline.io/kube-api-egress=true` policy (one list per policy), VIP holder and `/readyz`. |
| DNS | Ready CoreDNS replicas and the number of hosts they run on. |
| Recovery | Verified, protected off-host backup of datastore, server token, encryption config, k3s config and unit; a passed restore rehearsal; separate workload volume protection. |
| Remote fallback | A passed off-LAN API test ([#975](https://github.com/gwkline/homelab/issues/975)). A working LAN VIP is not this test, and a VIP that answers for one server is not HA. |

There are two valid paths. If either new host is not ready, **retain one server** and add approved hosts as workers only; it stays a single point of failure, and repeated addresses in `node.yaml` are fine. Otherwise **prepare both new servers before touching the first**: recovery evidence, conversion if the datastore is SQLite, verification of the first member, then the two joins one at a time in one attended window, then `postflight`. An intermittent desktop stays a worker. Never settle on two voters or add a fourth.

| Stage | Rollback or recovery |
| --- | --- |
| SQLite, before conversion | Make no change. |
| Converted, no join yet | Stop k3s and restore the complete pre-migration data, configuration and unit; later writes are lost. |
| One member after a failed join | Keep the first server serving, start no other join, fix the candidate. |
| Two members | Both are needed for quorum. Keep both online and finish the third join; escalate if it cannot be fixed, without removing a member. |
| Three members, one down | Restore it before any other disruption. |
| Quorum lost | Bring stopped members back; only if they cannot return, follow [Recover lost quorum](#recover-lost-quorum). |

After any join, never restore the old SQLite copy, replay `--cluster-init`, or remove members or reset automatically.

## Migrate an existing SQLite server

1. Reserve distinct addresses for the three servers and VIP. Commit and apply the updated API policies with `KUBECONFIG=~/kubeconfig-homelab kubectl apply -k clusters/home` before additional servers become API endpoints. Do not change the first server's identity, k3s version, or data directory during the conversion. Check the secrets-encryption prerequisites below first.
2. Schedule downtime. Stop `k3s`; take a consistent, protected off-host copy of `/var/lib/rancher/k3s/server` (including SQLite, the token and encryption state), `/etc/rancher/k3s`, and the k3s systemd unit and environment. Back up workload volumes separately. Verify the copy before restarting. If conversion fails before any servers join, stop k3s and restore the complete pre-migration data and configuration, including the old unit without `--cluster-init`. Restoring it later would discard post-backup changes.
3. On the existing server run `K3S_API_VIP=<api-vip> ./bootstrap/bootstrap.sh server`. The installer's `--cluster-init` restarts k3s and converts existing SQLite data to embedded etcd in place. Verify the API and existing objects before proceeding, and create an on-demand snapshot with `sudo k3s etcd-snapshot save --name pre-ha-join`.
4. Run the [preflight](#gate-the-one-to-three-transition), then join servers 2 and 3 one at a time in the same attended window using the first server's LAN IP, set up Keepalived on all three, then join the worker through the VIP. If the worker is already enrolled, re-run its bootstrap against the VIP without deleting its node or data. Test failover before switching operator kubeconfigs.
5. Apply [CoreDNS HA](#apply-coredns-ha) and run [HA verification](#verify-ha). Enable [off-site etcd snapshots](#off-site-etcd-snapshots) separately; snapshots do not protect local PVC data.

### Apply CoreDNS HA

The core set includes `deploy/coredns/base`; the deployer does not apply these objects. Apply this base manually if not applying the root. The built-in admission policy (Kubernetes 1.36+) changes only the packaged CoreDNS Deployment on create/update. An existing Deployment needs a restart after the binding is active:

```sh
KUBECONFIG=~/kubeconfig-homelab kubectl apply -k deploy/coredns/base
KUBECONFIG=~/kubeconfig-homelab kubectl -n kube-system rollout restart deploy/coredns
KUBECONFIG=~/kubeconfig-homelab kubectl -n kube-system rollout status deploy/coredns --timeout=120s
KUBECONFIG=~/kubeconfig-homelab kubectl -n kube-system get pods -l k8s-app=kube-dns -o wide
KUBECONFIG=~/kubeconfig-homelab kubectl -n kube-system get pdb coredns
```

Expect two Ready replicas, preferably on distinct hosts, and a PDB with minimum availability one. If the first rollout still has one replica, wait for the binding to be observed and repeat the rollout restart. Soft spread permits both replicas to land on one eligible host; it does not restore etcd quorum.

### Verify HA

1. With a matching `etcdctl` client on a server, verify three started members and all endpoints healthy. Use the k3s local etcd client certificates (do not copy private keys to a laptop):

   ```sh
   sudo etcdctl --endpoints=https://127.0.0.1:2379 \
     --cacert=/var/lib/rancher/k3s/server/tls/etcd/server-ca.crt \
     --cert=/var/lib/rancher/k3s/server/tls/etcd/client.crt \
     --key=/var/lib/rancher/k3s/server/tls/etcd/client.key member list -w table
   sudo etcdctl --endpoints=https://127.0.0.1:2379 \
     --cacert=/var/lib/rancher/k3s/server/tls/etcd/server-ca.crt \
     --cert=/var/lib/rancher/k3s/server/tls/etcd/client.crt \
     --key=/var/lib/rancher/k3s/server/tls/etcd/client.key endpoint health --cluster
   ```

2. From an external LAN client, poll `kubectl --kubeconfig ~/kubeconfig-homelab --server=https://<api-vip>:6443 --request-timeout=5s get --raw=/readyz`. During an approved window stop k3s on the VIP holder, leaving the other two servers up. Confirm the VIP moves, the same TLS-verified request succeeds again, and a write against the surviving quorum succeeds (for example, create and delete a disposable ConfigMap in a test namespace). Record the outage duration.
3. Restart the stopped server and wait for all three endpoints to be healthy before another disruption. Check cluster DNS from a running pod and verify that every live API EndpointSlice address is covered with `node tools/host-ops/src/rebuild-check-main.ts --phase cluster`.

## 5. One-time external accounts

| What | Do once | Contract |
| --- | --- | --- |
| 1Password | Vault `homelab`; a service account that can read only that vault (its `ops_…` token is shown once) | [secrets-inventory.md](secrets-inventory.md) |
| Tailscale | MagicDNS + HTTPS certs on; `tagOwners` owns `tag:k8s-operator`; OAuth client created **with** that tag (Devices/Core + Auth Keys write, Routes read), stored as item `tailscale-operator-oauth` | [deploy/tailscale/README.md](../deploy/tailscale/README.md) |
| GitHub | Fine-grained PAT → item `github-readonly`. Its scope still includes Contents, Issues and Pull requests write on the factory repos from the removed software factory; the remaining consumers only read | [deploy/github-tokens/README.md](../deploy/github-tokens/README.md) |
| GHCR | After CI's first push, make each `ghcr.io/<github-user>/homelab/*` package public (Packages → Package settings → visibility), or create `ghcr-pull` Secrets | `ImagePullBackOff` means this step was skipped |

Then continue with [rebuild-runbook.md](rebuild-runbook.md) section 3.2; 3.1 is the bootstrap above.

## Upgrading pinned Tailscale

k3s upgrades and rollback are in [k3s-upgrade-runbook.md](k3s-upgrade-runbook.md).

Deliberate, never automatic. Version and installer sha256 always change together.

1. Hash the installer at the new immutable tag:

   ```sh
   curl -fsSL https://raw.githubusercontent.com/tailscale/tailscale/v<new>/scripts/installer.sh | sha256sum
   ```

2. Update `TAILSCALE_VERSION` + `TAILSCALE_INSTALLER_SHA256` in `tools/host-ops/src/versions.ts` (env overrides allow upgrading a node before the repo change lands).
3. Bootstrap also installs the pinned k3s, so clear any [k3s drift](k3s-upgrade-runbook.md#cadence) first, and take and copy an etcd snapshot.
4. Re-run `bootstrap/bootstrap.sh` on each node, one at a time, with its original role and `K3S_API_VIP`; ensure two peers stay online and check node readiness and etcd health before each next server. Then check `tailscale version`. A server without `--cluster-init` history (SQLite) is converted to embedded etcd by this, so read [the migration steps](#migrate-an-existing-sqlite-server) first.

## Secrets encryption and the audit log

A server bootstrapped from this repo encrypts Secrets in the datastore from its first start. A server that ran without encryption needs a migration, and `bootstrap.sh server` refuses to restart it until step 2 is done ([k3s docs](https://docs.k3s.io/cli/secrets-encrypt#enable-secrets-encryption-on-an-existing-cluster)):

```sh
sudo k3s secrets-encrypt status        # Disabled, no configuration file found
sudo k3s secrets-encrypt enable
./bootstrap/bootstrap.sh server        # restarts k3s with secrets-encryption: true
sudo k3s secrets-encrypt status        # Disabled, stage start, all hashes match
sudo k3s secrets-encrypt rotate-keys   # re-encrypts every Secret
sudo systemctl restart k3s
sudo k3s secrets-encrypt status        # Enabled, stage reencrypt_finished
```

Rotate the key later with the last three commands. The key is in `/var/lib/rancher/k3s/server/cred/encryption-config.json`, so a datastore backup without that file can't be decrypted.

API audit events go to `/var/lib/rancher/k3s/server/logs/audit.log`, rotated at 100 MB, keeping 10 files or 30 days. `bootstrap/audit-policy.yaml` logs metadata for every request and full bodies for RBAC writes. It never logs Secret or ConfigMap bodies.

## Off-site etcd snapshots

k3s writes compressed snapshots every six hours and keeps eight scheduled snapshots per server locally. B2 upload is opt-in. It shares the [private PostgreSQL PITR bucket](runbook-postgres-pitr.md#before-enabling) under the `etcd-snapshots/` prefix, with retention of 28 scheduled snapshots across the cluster, not per server. Keep a protected off-host copy of the corresponding k3s server token; a snapshot alone cannot restore onto a new host.

1. Confirm embedded etcd and secrets encryption are enabled. Provision the bucket-scoped `pg-backup-b2` key in 1Password if not already present; it needs to list, read, write and delete objects.
2. On each control-plane node, one at a time, install the updated non-secret drop-in from the repository root:

   ```sh
   sudo install -o root -g root -m 0600 bootstrap/k3s-server-config.yaml /etc/rancher/k3s/config.yaml.d/05-server.yaml
   ```

   Create `/etc/rancher/k3s/config.yaml.d/20-etcd-s3.yaml` as root-owned and run `sudo chmod 0600 /etc/rancher/k3s/config.yaml.d/20-etcd-s3.yaml` before entering values in a protected editor. Set `etcd-s3: true`, `etcd-s3-access-key` to `keyID`, and `etcd-s3-secret-key` to `appKey`. Keep the file off agents and out of Git, and do not put keys in shell commands.

3. Run `sudo systemctl restart k3s` and wait for the node to be Ready and [etcd healthy](#verify-ha) before moving to the next server. On each server, verify a manual upload:

   ```sh
   sudo k3s etcd-snapshot save --name manual-b2-check
   sudo k3s etcd-snapshot ls
   ```

   Look for the `s3://` entry for the manual snapshot, not just the local entry. After the next six-hour schedule, verify a scheduled snapshot from each server appears in the same prefix.

### Rehearse a B2 restore in a VM

Use a disposable VM isolated from the live cluster and production services, allowing B2 access for the download. With k3s stopped, use the same k3s version, copy the `etcd-s3-*` settings and `secrets-encryption: true` from `05-server.yaml` into the VM's k3s config, and provision the same root-only `20-etcd-s3.yaml` drop-in. Do not carry over live join or network settings.

Place the original k3s server token at `/var/lib/rancher/k3s/server/token` (root-owned, mode `0600`), or set `token` in a root-only `0600` k3s config drop-in. Set `snapshot_name` to the exact B2 filename from the snapshot list (not the `s3://` URL or prefix):

```sh
snapshot_name='replace-with-the-B2-snapshot-filename'
sudo k3s server --cluster-reset --etcd-s3 --cluster-reset-restore-path="$snapshot_name"
```

Wait for the reset to succeed. Remove the VM's credential drop-in before starting k3s normally without reset flags, so the drill cannot upload to or prune the production prefix. Verify API readiness and representative restored objects without exposing Secret values. Record the snapshot time, elapsed time and result in the [drill log](rebuild-runbook.md#5-drill-log), then destroy the VM.

## When a node dies

- **Agent node:** reinstall Ubuntu (step 2), then `./bootstrap/bootstrap.sh agent <api-vip>` with the same token.
- **One server in a healthy 3-server cluster:** keep quorum online, fence the failed host, and replace it using the server join invocation, never `--cluster-init` or `--cluster-reset`. For a permanently lost host, delete its Kubernetes Node from the surviving API and verify the old etcd member is removed before enrolling the replacement. If membership does not reconcile, stop and resolve it before disrupting another server.

PVC data on the dead node is gone (local-path). Repos re-clone; unpushed agent work is lost.

### Recover lost quorum

If two peers are only temporarily offline, bring one back and let etcd recover normally. Do **not** reset for a temporary outage. When quorum cannot be recovered, fence both old peers and stop their k3s services first so they cannot return with stale databases. Stop k3s on the chosen survivor and preserve its current data directory before resetting:

```sh
sudo systemctl stop k3s
sudo k3s server --cluster-reset
sudo systemctl start k3s
```

This reconstitutes membership around the surviving datastore. If that data is unusable, use `sudo k3s server --cluster-reset --etcd-s3=false --cluster-reset-restore-path="$snapshot_path"` instead, setting `snapshot_path` to the absolute path of the local snapshot and providing the matching server token in k3s configuration (or via a protected token file) before invoking restore. Recovery loses writes after the snapshot. Wait for the reset command to exit successfully before starting the unit normally, without reset flags. Confirm readiness and one healthy etcd member, then move aside the stale `/var/lib/rancher/k3s/server/db` on each fenced peer while stopped and join them one at a time. See the [k3s snapshot restore procedure](https://docs.k3s.io/cli/etcd-snapshot#restoring-snapshots) before making changes.

### Measure failover on an existing cluster

Use the failover drill with `kubectl` and Node.js 24 from a machine **outside** the failure domain. Run `bun install --frozen-lockfile` from the repository root first. This is not `tools/host-ops/src/recovery-drill-main.ts`, which times a rebuild on a new cluster.

```sh
CANARY_URL=https://canary.example/health  # replace with the approved canary URL
WORKER=agent-1                            # replace with the approved worker name
KUBECONFIG=~/kubeconfig-homelab node tools/failover-drill/src/main.ts census > census.json
KUBECONFIG=~/kubeconfig-homelab node tools/failover-drill/src/main.ts \
  pod sandbox app=failover-canary "$CANARY_URL" --confirm-delete > pod.jsonl
KUBECONFIG=~/kubeconfig-homelab node tools/failover-drill/src/main.ts \
  node "$WORKER" sandbox app=failover-canary "$CANARY_URL" > node.jsonl
```

- **Census** is read-only: live node leases and taints, workload replica counts, pods sorted by node with live image pull policies and admitted node-failure tolerations, PDBs, StorageClasses and PVC/PV bindings and affinity. An applicable toleration without `tolerationSeconds` has no time limit.
- **Pod** deletes exactly one Ready, controller-owned pod by UID, with its normal grace period. Direct deletion does not honor PDBs; use only an approved disposable canary with no persistent state. In both drill modes, use a selector matching only the canary Pod and a dedicated Service with that pod as its sole backend. Use a URL that exercises that Service, returns uncached 2xx only when it is working, and carries no credentials.
- **Node** is read-only. After approval, and only after the driver prints `Armed`, stop or isolate the selected **worker** out of band and record that time separately. Leave the control plane and probe client running; ensure an eligible surviving node can host the canary. Do not drain for this test: a drain does not measure heartbeat detection or taint-based eviction.

If RBAC forbids EndpointSlice reads, the drill emits a `skipped` event for `endpoint_ready` and uses replacement Pod Ready plus sustained HTTP success instead. If census cannot list Leases or StorageClasses, its `skipped` entries identify which data is unavailable.

The drill emits JSON Lines. Compare `observedAt` and monotonic `elapsedSeconds` across the delete request (or node detection/NoExecute taints), old pod deletion, replacement scheduling, container start, Pod Ready, and EndpointSlice readiness. API reads are sampled, not an audit log; `sourceAt` is the Kubernetes timestamp where available. The old pod may remain Terminating on a disconnected worker; `complete.oldPodGone` distinguishes that from final disappearance. URL samples run once per second; `http_sustained_success` reports the first of three consecutive 2xx responses after the replacement is seen Ready in the EndpointSlices. The default 600-second timeout is adjustable with `--timeout SECONDS`. Compare the same canary and probe location over several runs; note cold/warm image cache and whether the ingress proxy was affected.

## Troubleshooting

| Symptom | Fix |
| --- | --- |
| `ImagePullBackOff` on homelab images | GHCR visibility (step 5) |
| Node NotReady after reboot | `sudo systemctl status k3s` (server) / `k3s-agent` (agent) on that node |
| Headless reboot hangs | `nomodeset` (step 2) |
| Job logs gone after TTL | query Loki: `{job_name="<job>"}` ([deploy/loki/README.md](../deploy/loki/README.md)) |
| Private repo clone fails | 1Password `github-readonly` expired or missing repo access |
