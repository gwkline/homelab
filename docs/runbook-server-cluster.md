# Server cluster runbook — first-time hardware, OS, and k3s

From bare machines to Ready k3s nodes, plus the one-time external accounts. One machine runs the k3s **server**; any others join as **agent** nodes. Deploying the cluster itself is [rebuild-runbook.md](rebuild-runbook.md).

| Placeholder     | Meaning                            |
| --------------- | ---------------------------------- |
| `<user>`        | your username on the servers       |
| `<server-ip>`   | LAN IP of the k3s server           |
| `<agent-ip>`    | LAN IP of an agent node (optional) |
| `<github-user>` | GitHub owner of this repo          |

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
3. Reboot, note the IP from the summary screen or your router, and make it a DHCP reservation for this machine. The server's address is in `clusters/home/node/node.yaml`; NetworkPolicies allow the Kubernetes API by it, so update that file if the address differs.

Headless physical hosts also need `nomodeset`, or a reboot without a monitor can hang:

```sh
sudo sed -i 's/^GRUB_CMDLINE_LINUX_DEFAULT=.*/GRUB_CMDLINE_LINUX_DEFAULT="quiet splash nomodeset"/' /etc/default/grub
sudo update-grub
sudo grep -c nomodeset /boot/grub/grub.cfg   # must be >= 1
```

## 3. Bootstrap k3s + Tailscale

`bootstrap/bootstrap.sh` installs pinned, sha256-verified Tailscale (with Tailscale SSH) and k3s. It requires Ubuntu 24.04 on amd64/arm64 and a non-root sudo user.

Shared k3s/kubelet settings live in `bootstrap/k3s-config.yaml` (`/etc/rancher/k3s/config.yaml`) and `bootstrap/kubelet-config.yaml` (`/etc/rancher/k3s/kubelet-config.yaml`), while server-only settings (disabled add-ons, secrets encryption, audit log, controller-manager GC) live in `bootstrap/k3s-server-config.yaml` (`/etc/rancher/k3s/config.yaml.d/05-server.yaml`, installed on servers only because `k3s agent` rejects server-only keys); the script also raises the inotify limits. To change a setting on a running node, edit the file in git and re-run the script with the same role (or reload with `k3s-killall.sh` + `systemctl start` per `docs/node-storage-policy.md`).

Server (first machine only):

```sh
ssh <user>@<server-ip>
sudo apt-get install -y git
git clone https://github.com/<github-user>/homelab.git && cd homelab
./bootstrap/bootstrap.sh server
```

Each agent node (optional), with the token from `ssh <user>@<server-ip> sudo cat /var/lib/rancher/k3s/server/node-token`:

```sh
ssh <user>@<agent-ip>
sudo apt-get install -y git
git clone https://github.com/<github-user>/homelab.git && cd homelab
./bootstrap/bootstrap.sh agent <server-ip>   # prompts for the node token
```

`sudo k3s kubectl get nodes` on the server shows every node Ready within ~60 s.

For tailnet host access, use `ssh <user>@<node-tailnet-name>` and complete the browser authentication prompt if the Tailscale SSH policy is in check mode. Tailscale SSH handles tailnet port 22; LAN port 22 still uses the host's OpenSSH server. The Work Docker VM firewall manages only its own listener and process traffic, not either host SSH path. If LAN SSH times out, check the node's current LAN address and DHCP reservation before changing firewall policy.

## 4. kubectl from the laptop

```sh
brew install kubectl helm                                   # or see kubernetes.io/docs/tasks/tools
ssh <user>@<server-ip> sudo cat /etc/rancher/k3s/k3s.yaml > ~/kubeconfig-homelab
chmod 600 ~/kubeconfig-homelab
sed -i '' "s|127.0.0.1|<server>.<tailnet>.ts.net|" ~/kubeconfig-homelab   # GNU sed: drop the ''
export KUBECONFIG=~/kubeconfig-homelab
kubectl get nodes
```

The API certificate covers the node's tailnet name and IP (bootstrap writes them to `/etc/rancher/k3s/config.yaml.d/10-tailnet.yaml`) and its LAN IP, so TLS verification stays on. Never add `insecure-skip-tls-verify`. If the certificate doesn't match, re-run `bootstrap.sh server`, which restarts k3s.

## 5. One-time external accounts

| What | Do once | Contract |
| --- | --- | --- |
| 1Password | Vault `homelab`; a service account that can read only that vault (its `ops_…` token is shown once) | [secrets-inventory.md](secrets-inventory.md) |
| Tailscale | MagicDNS + HTTPS certs on; `tagOwners` owns `tag:k8s-operator`; OAuth client created **with** that tag (Devices/Core + Auth Keys write, Routes read), stored as item `tailscale-operator-oauth` | [deploy/tailscale/README.md](../deploy/tailscale/README.md) |
| GitHub | Fine-grained PAT → item `github-readonly`. Its scope still includes Contents, Issues and Pull requests write on the factory repos from the removed software factory; the remaining consumers only read | [deploy/github-tokens/README.md](../deploy/github-tokens/README.md) |
| GHCR | After CI's first push, make each `ghcr.io/<github-user>/homelab/*` package public (Packages → Package settings → visibility), or create `ghcr-pull` Secrets | `ImagePullBackOff` means this step was skipped |

Then continue with [rebuild-runbook.md](rebuild-runbook.md) section 3.2; 3.1 is the bootstrap above.

## Upgrading pinned k3s / Tailscale

Deliberate, never automatic. Version and installer sha256 always change together.

1. Hash the installers at the new immutable tags:

   ```sh
   curl -fsSL https://raw.githubusercontent.com/k3s-io/k3s/<new-tag>/install.sh | sha256sum
   curl -fsSL https://raw.githubusercontent.com/tailscale/tailscale/v<new>/scripts/installer.sh | sha256sum
   ```

2. Update `K3S_VERSION` + `K3S_INSTALLER_SHA256` and/or `TAILSCALE_VERSION` + `TAILSCALE_INSTALLER_SHA256` in `tools/host-ops/src/versions.ts` (env overrides allow upgrading a node before the repo change lands).
3. Re-run `./bootstrap/bootstrap.sh server` (upgrade-aware), then each agent; check `k3s --version` and `tailscale version`.
4. Run `node tools/host-ops/src/rebuild-check-main.ts`.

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

## When a node dies

- **Agent node:** reinstall Ubuntu (step 2), then `./bootstrap/bootstrap.sh agent <server-ip>` with the same token.
- **Server:** reinstall, bootstrap as server, then [rebuild-runbook.md](rebuild-runbook.md).

PVC data on the dead node is gone (local-path). Repos re-clone; unpushed agent work is lost.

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
