# Work Docker KVM runtime

Docker runs inside a separate guest kernel on the existing node. T3 contains only the pinned Docker client, Compose and Buildx. Work uses a dedicated mTLS authority; personal T3 has no daemon endpoint or certificate mount. The work namespace stays restricted, tokenless, RuntimeDefault seccomp and without any host Docker/containerd socket.

## Boundaries

- QEMU runs as `work-dockervm`, with only its primary group and `kvm`, no login or sudo, no capabilities and NoNewPrivileges. Its AppArmor profile, strict filesystem namespace and closed device policy limit it to KVM, its guest disk/runtime, and explicit **read-only** source exports. No TAP/bridge, PCI passthrough, TCP monitor, VNC, host commands or guest Tailscale identity.
- The guest daemon's client certificate grants **guest root**, not node root. The CA signing key and work client key remain outside the guest. Only the server leaf/key and public CA enter the private NoCloud seed. Generated service credentials are documented in [the inventory](../../docs/secrets-inventory.md), not bridged from unrelated 1Password items.
- SLIRP alone is not an isolation boundary. A dedicated `inet work_docker` nftables table limits API/relay ingress to the **current ready work pod**. A host-only ServiceAccount can only `get` named `work/work-t3code-0` metadata; it cannot list pods, read Secrets or exec. Its source-set refresh is atomic, clears on errors and expires after 15 seconds if the watcher stops.
- VM-UID egress rejects loopback, LAN, tailnet, cluster/service, metadata, special/private ranges and current host addresses. It permits public DNS and HTTP(S). Exceptions are narrowly qualified **reply** flows for the authorized API or marked localhost service relay, not a blanket established-connection escape.
- API port 2376 requires mTLS. Port 2377 is another mTLS endpoint: a two-byte port selector can address only configured guest-service ports. It cannot choose a host or arbitrary host port. Rootless host proxy code forwards only to private QEMU loopback forwards; other host UIDs cannot connect to those forwards. Work's Python client exposes selected ports on **127.0.0.1 only**, so ordinary local database/HTTP clients work. Unlisted ports and UDP are not forwarded.
- Remote bind paths belong to the guest. Exports preserve `/data/repos/<selected-root>` and actual `/home/node/.t3/worktrees/<selected-root>` paths, including `.git` links. Never export `/data`, agent-state, whole `.t3`, userdata, personal roots or authority directories. The installer requires matching host/guest paths and rejects symlinked export ancestry. Guest 9p mounts are `9p2000.L`, `cache=none`, `ro,nodev,nosuid`; host mounts and QEMU's readonly flag also enforce RO. `multidevs=forbid` is not a complete containment boundary; the host UID, filesystem namespace and AppArmor are required. Application dependencies/database writes use guest-local named volumes, never writable work source.

These controls reduce guest-to-host risk; they are not a claim that KVM/QEMU/kernel vulnerabilities cannot escape. Source permissions, symlinks, hardlinks, nested mounts and actual application bind/write requirements need live verification before claiming an application reproduction.

## Desktop-only isolated test VM

The desktop can run a second, independent instance of this host runtime. Its watcher has `get` on **only** `work-t3code-desktop-0`; the guest is reachable from that pod only through the exact host firewall set, mTLS Docker and, optionally, pinned-key SSH. SSH authenticates a dedicated guest user with guest-only sudo; it does not grant access to the node host. The guest still has no host socket or personal data mount. Its temporary source export may be an empty test directory; work source must be transferred deliberately without credentials or live `.env` files. VM contents and original worktrees are independent.

The desktop uses a preallocated, loop-mounted 120 GiB regular-file filesystem, not an existing disk. The disk image inside it is 64 GiB. Because trimming a loop device can release backing extents, the runtime also measures host-root free space and deducts an explicit 35 GiB reserve before applying the normal VM start/stop gates. This is not an independent physical disk or a guarantee that other host workloads cannot consume space. The PVC's paths, current projects and the other work instance remain untouched. Do not install a raw `/dev/kvm` or host Docker socket into the restricted work pod.

Configure the desktop instance with `pod_name=work-t3code-desktop-0`, `ssh_port=2222`, an Ed25519 client public key and dedicated guest SSH host key paths; the desktop-only Role can get that one named Pod and no secrets. `dist/work-vm-client.mjs` authenticates with a persistent work-only key and a pre-pinned host key; `dist/docker-desktop-client.mjs` points Docker at the dedicated mTLS endpoint. Build them with `npm run build -w @homelab/work-docker-vm` and run them with Node 24. A Docker client pointed at this VM controls **guest root**, not node root. The deployed client endpoint change and any source transfer require their own live verification; adding a client or API policy alone is not proof Docker, nested KVM or the employer tests work.

After changing the SSH client, regenerate its deployment artifact with `npm run build:work-vm-configmap -w @homelab/work-docker-vm`. Recreate the work desktop pod after the ConfigMap update reaches the cluster: a `subPath` mount does not refresh in an existing pod.

## Filesystem and resource budget

Use an **existing verified separate filesystem**, not a guessed disk letter and never a root fallback. No formatting, root-LVM expansion, original PVC deletion or source cleanup is part of this component. Work data and state remain on their copy-and-switch local claims; originals/claims remain rollback copies and do not free old-root headroom ([migration](../work-t3code/README.md#storage)).

The initial gate is 60 GiB **on the new filesystem**: the maximum 32 GiB guest disk, work reserve, cloud base/cache and margin. It is not the obsolete old-root provisioning floor. Every start checks the mounted UUID, separate device and enforced read-only exports. Units use RequiresMountsFor and ConditionPathIsMountPoint. All guest disks, downloaded images/package archives, seeds and guest/runtime logs belong on that filesystem. Root package/image installation is separately measured and bounded.

The guest starts with 4 vCPUs/8 GiB; host limits are 10 GiB MemoryMax, zero host swap, CPUQuota 400%, TasksMax 128 and bounded disk I/O. Guest disk capacity is 32 GiB. The pressure timer stops the **whole VM** below 25 GiB or on mount/measurement failure and writes a persistent host inhibition marker. QEMU has no automatic restart. An explicit reset requires the verified real launch budget (35 GiB) again. Work's 22/25/20 GiB guards remain unchanged and measure the actual shared SSD through `/data`; these are cooperative watermarks, not PVC quotas.

## Provision from merged, green source

1. Record original work replicas/deployer suspension, pod/image and all old/new PVC UIDs, source Git/auth/environment/SQLite state. Preserve dirty, untracked, ignored, benchmark and worktree files. Budget trusted distro package installation and new image layers separately; never clean user files to make a gate pass.
2. Install distro-security QEMU 8.2, qemu-utils, cloud-image-utils, AppArmor tools and ubuntu-cloudimage-keyring without a full host upgrade or reboot. Install a trusted Node.js 24 LTS binary at `/usr/bin/node` for the host services. Keep package archives on the verified new mount. Authorized temporary root helpers are maintenance-only and tokenless; include only necessary capabilities, including **FSETID** when preserving setgid metadata. Remove exact helpers and verify absence afterward.
3. Download Noble's cloud image, SHA256SUMS and SHA256SUMS.gpg to `<mount>/image-cache`. Verify the signature using the installed official ubuntu-cloudimage-keyring and full image SHA-256. The installer repeats these checks before making any guest disk. Resolve and pin Docker's official Noble package version/key hash; do not fabricate downloads or metadata.
4. Generate the work-only mTLS CA/server/client through private files (0700 authority directory, private keys 0600), with serverAuth/IP SAN and clientAuth EKUs. Never put keys/tokens into git, PRs, argv, chat or logs. Store the CA signing key separately from VM files; human-managed credentials belong in 1Password, with pointers rather than values in chat. Do not create an ESO placeholder or rotate unrelated credentials.
5. On a trusted checkout, run `bun install --frozen-lockfile` and `npm run build -w @homelab/work-docker-vm`. Copy the reviewed `deploy/work-docker-vm/dist/` bundles together to a private root-owned staging directory; the host does not need npm or `node_modules`. Run `sudo /usr/bin/node ./install.mjs /path/to/private-config.json` from that directory. Supply the verified `mount`, `uuid`, node `address`/`local_ips`, `node`/`pod_cidr`, actual matching `sources[{host,guest}]`, bounded `ports{guestPort:loopbackBridgePort}`, `cpus`, `memory_mib`, `disk_gib`, `start_gib`, `stop_gib`, unique `instance_id`, official `docker_version`/`docker_key_sha256`, server leaf paths and host-only watch API/CA/token paths. No source/auth identifiers are public inputs. The installer does not download, delete, or modify work sources, and refuses changes while the guest runs.
6. Suspend deployment before merging endpoint/certificate consumers. Apply **only** new RBAC, work endpoint ConfigMap and work Docker NetworkPolicy prerequisites from the merged **clusters/home render**: the sibling endpoint's node replacement occurs after composition, not in the standalone base. Create `work-docker-client` by server-side apply through private files, never an empty Secret. Verify actual authority/hash and metadata-only RBAC, then [mint the watcher token](#watcher-token-rotation).
7. Install merged code/private units, validate AppArmor/systemd/nft syntax and absence of a conflicting table. Enable/start dedicated network, watcher, proxy, guard timer and VM services. Do not flush global nftables/k3s rules. Confirm the guest has actually booted, installed the pinned daemon and mounted the intended RO sources.
8. Run the current managed deployer with signed immutable images, then restore original replicas/suspension and remove exact maintenance helpers. If its in-cluster Node runtime is unavailable, execute its **original bytes** from a private Mac driver with explicit verified-CA kubectl and a scratch-only work path; do not rewrite redaction markers or debug unrelated runtime failures.

## Watcher token rotation

On each watcher host, use a trusted root shell and a verified operator kubeconfig authorized to request a token for that host's ServiceAccount. Set `token_path` to the exact `watch_token` path in the private watcher configuration, in a root-owned directory inaccessible to workloads and the guest. Set `account=work-docker-desktop-watch` on the desktop host.

```sh
(
  set -eu
  umask 077
  kubeconfig=/path/to/verified-operator-kubeconfig
  token_path=/path/to/configured/watch_token
  account=work-docker-watch
  tmp=$(mktemp "${token_path}.XXXXXX")
  trap 'rm -f -- "$tmp"' EXIT
  kubectl --kubeconfig "$kubeconfig" -n agents create token "$account" --duration=3600s > "$tmp"
  test -s "$tmp"
  mv -fT -- "$tmp" "$token_path"
)
```

Refresh before expiry (for example, every 30 minutes for a one-hour token; the API server can grant a different lifetime). The watcher rereads the file every poll, so no restart is needed. Keep the operator kubeconfig separate from the watcher and never print the token. If it expires, API authentication fails and the watcher clears the allowed pod source set until a refresh succeeds.

On existing installations, rotate each host first and verify that its watcher still admits the matching ready work pod. The repository no longer declares the legacy Secrets, but applying the manifests does not prune them. After both hosts are verified, an operator must delete `work-docker-watch-token` and `work-docker-desktop-watch-token` in `agents` if they still exist.

## Offsite disk backup and restore

1. Install restic 0.20.0 or newer at `/usr/bin/restic` and reinstall the host units from the reviewed build. On **one** designated Work VM host, securely provision `/etc/work-docker-vm/backup.env` and `/etc/work-docker-vm/restic-password`, both root-owned mode `0600`. The environment file contains `B2_ACCOUNT_ID`, `B2_ACCOUNT_KEY`, and `RESTIC_REPOSITORY` matching `keyID`, `appKey`, and `repository` from the approved `work-backup-b2` item. The password file contains only the password from `work-backup-restic`. Never use the personal NAS bucket or its credentials.
2. Initialize the Work repository exactly once with `restic init` in a trusted operator session using the same B2 variables and password file (`RESTIC_PASSWORD_FILE=/etc/work-docker-vm/restic-password`). Skip initialization if the Work PVC jobs already use the repository. Apply the merged NAS-backup manifests so the Work namespace gets the matching ExternalSecrets; verify both synchronize before relying on the jobs. The Work jobs now reference Secrets named `work-backup-b2` and `work-backup-restic`; leave any old `pvc-backup-*` Secrets in place until no running Work Job uses them.
3. Start `work-docker-backup.service` once and inspect its journal, then run `sudo systemctl enable --now work-docker-backup.timer`. The persistent timer runs daily at 02:30 UTC and the service skips hosts without `backup.env`. The capture requires the verified mount and room for the full virtual disk plus the pressure-stop reserve and 1 GiB. A running guest stays up during the crash-consistent QMP copy; an inactive guest is copied with `qemu-img convert`. The service checks the flattened image and retains 14 daily and 8 weekly snapshots. After an abrupt shutdown, inspect and remove orphaned files under `<mount>/backup-staging` only once the service and any QMP backup job have stopped.

Only the standalone flattened guest disk is sent offsite, **not** the host-side `seed.iso`, `base.qcow2`, host configuration or backup credentials. The image **does contain the guest's installed Docker TLS and SSH host private keys**. Only the separate, encrypted Work-approved B2 restic repository may hold it. Rotate those guest keys and replace affected trust material if the repository is ever exposed.

The daily 04:30 UTC `work-vm-restore-drill` has no dependency on the source node or its storage. A missing or ≥36-hour-old snapshot makes it fail; it also checks a quarter of the repository packs and validates the restored QCOW2 header. The VictoriaMetrics [backup rules](../victoriametrics/README.md#backup-health) cover failed and stale drills. This is not a full boot test.

For a full recovery, select the intended snapshot with `restic snapshots --host work-docker-vm` using the Work repository credentials on a trusted isolated recovery host. Run `restic restore <snapshot-id> --verify --target <scratch-directory>`, locate `work-docker-vm.qcow2` under the restored staging path, and run `qemu-img check` on it. Boot a scratch copy without production network, source exports or seed attached, and verify the expected Docker volumes and data. Re-provision host configuration and source exports separately. Do not overwrite a running disk or bring a cloned guest identity onto the production network.

## Required live acceptance

On existing hosts, stop the backup timer and ensure no backup is running, then stop the VM, guard timer, watcher and relay before reinstalling. The same private configuration and persistent inhibition marker still work; the installer reuses the existing disk and backing image. Start the updated services explicitly. Clear inhibition only with `sudo /usr/bin/node /usr/local/lib/work-docker-vm/runtime.mjs reset /etc/work-docker-vm/watch.json`.

For a fresh desktop filesystem only, create the real directory `/var/lib/work-desktop-vm` and run `sudo /usr/bin/node ./desktop-storage.mjs` from the staged build. It requires 240 GiB available on the host filesystem and refuses to overwrite an existing image, mountpoint or mount unit. Do not run it to upgrade an already provisioned desktop.

Do not call a client version, plan, HTTP check or unexercised VM recipe a usable application environment. Record real mTLS `docker info`, public pull/run, Dockerfile build; Compose up/down; actual worktree/.git bind reads and source-change visibility; named-volume persistence; and a published HTTP/database port from T3 through the authenticated relay. Verify no-cert/wrong-cert and unauthorized pod/LAN denial, guest-root inability to reach private/metadata/node endpoints or read/chmod personal/auth sources, actual UID/AppArmor/seccomp/capability/device/resource limits, and a pressure fixture that stops/inhibits the whole VM **without filling a disk**. Reset only after checking real headroom; verify the restart and both T3 routes/state/Git behavior. Keep protected-source/audit evidence private.

Application `.env`, cloud-auth and temporary source-mirror paths must be discovered in the actual checkout. Never invent missing configuration or export a home/auth directory to make a Compose command pass. Infrastructure smoke tests and a full employer application reproduction are separate claims; report any unmet gate explicitly.

Rollback: stop the VM and client forwarding; preserve guest disk/volumes, all source and all old/new work claims. Disable only these exact new units/table and restore reviewed workload configuration through git. Do not delete data, widen work privileges, restart the host or touch unrelated services.
