# Hermes desktop SSD and staged deployment

Gavin and Homelabby run this only in an approved window. The [desktop trial](../deploy/hermes/trial/desktop) is not in the home bundle or deployer targets. Do not change the existing gateway or PVC in Phase 2. Use fresh configs and no copied profiles, crons, or active Discord/Photon credentials while the old gateway is running. Follow the [credential checklist](hermes-desktop-secrets.md) for fixture rehearsal and later credential activation.

## 1. Identify the dedicated drive on gkline-desktop

Compare the 465.8 GiB SATA SSD's model and serial to the independently recorded reservation. Use its whole-disk `/dev/disk/by-id/ata-…` symlink, not a kernel device name, root SSD, NAS drive, or partition. These commands are read-only:

```sh
hostname -s
lsblk -o NAME,SIZE,MODEL,SERIAL,TYPE,FSTYPE,MOUNTPOINTS
ls -l /dev/disk/by-id/ata-*
printf 'Reserved whole-disk by-id path: '
IFS= read -r disk
lsblk -o NAME,SIZE,MODEL,SERIAL,TYPE,FSTYPE,MOUNTPOINTS "$disk"
sudo wipefs --no-act "$disk"
```

Stop unless the hostname, serial, model and size all match the reservation and the disk has no partitions, signatures, holders or mounts. An empty `wipefs` listing is expected.

## 2. Format, mount and prepare the state directory

The next block destroys data on the selected drive. Run in the same shell after verifying it above; type the recorded serial again at the prompt. If any command fails, stop and inspect the result before proceeding; do not rerun the format block to repair an existing filesystem.

```sh
(
  set -eu
  test "$(hostname -s)" = gkline-desktop
  case "$disk" in /dev/disk/by-id/ata-*) ;; *) exit 1 ;; esac
  test -L "$disk" && test -b "$disk" || exit 1
  test "$(lsblk -nr -o TYPE "$disk")" = disk
  printf 'Type the independently recorded SSD serial to authorize formatting: '
  IFS= read -r serial
  test -n "$serial" && test "$(lsblk -dnro SERIAL "$disk")" = "$serial" || exit 1
  signatures=$(sudo wipefs --no-act --noheadings "$disk")
  test -z "$signatures"
  test -z "$(lsblk -nr -o MOUNTPOINTS "$disk")"
  device=$(basename "$(readlink -f "$disk")")
  test -z "$(ls -A "/sys/class/block/$device/holders")"

  mnt=/mnt/hermes-state
  if findmnt --mountpoint "$mnt" >/dev/null ||
     findmnt --fstab --mountpoint "$mnt" >/dev/null; then
    echo 'Mount or fstab entry already exists; stop and review.' >&2
    exit 1
  fi
  test ! -L "$mnt"
  sudo install -d -m 000 -o root -g root "$mnt"
  test -z "$(sudo ls -A "$mnt")"

  sudo parted --script "$disk" mklabel gpt mkpart primary ext4 1MiB 100%
  sudo partprobe "$disk"
  sudo udevadm settle
  part="${disk}-part1"
  test -L "$part" && test -b "$part" || exit 1
  test "$(lsblk -dnro PKNAME "$part")" = "$device"
  sudo mkfs.ext4 -L hermes-state "$part"
  uuid=$(sudo blkid -s UUID -o value "$part")
  test -n "$uuid"
  printf 'Record the new filesystem UUID: %s\n' "$uuid"
  sudo cp --preserve=all --backup=numbered /etc/fstab /etc/fstab.pre-hermes
  printf 'UUID=%s %s ext4 defaults,nofail,nodev,nosuid 0 2\n' "$uuid" "$mnt" |
    sudo tee -a /etc/fstab >/dev/null
  sudo systemctl daemon-reload
  sudo mount "$mnt"
  test "$(findmnt -n --mountpoint "$mnt" -o UUID)" = "$uuid"
  test "$(findmnt -n --mountpoint "$mnt" -o FSTYPE)" = ext4
  findmnt --mountpoint "$mnt" --output TARGET,SOURCE,UUID,FSTYPE
  df -h / "$mnt"

  sudo chown root:root "$mnt"
  sudo chmod 0755 "$mnt"
  printf '%s\n' hermes-desktop | sudo tee "$mnt/.hermes-state" >/dev/null
  sudo chown root:root "$mnt/.hermes-state"
  sudo chmod 0444 "$mnt/.hermes-state"
  sudo install -d -m 0700 -o 10000 -g 10000 "$mnt/state" "$mnt/state/profiles" "$mnt/state/profiles/homelab"
)
```

The marker and writable state must never exist under the unmounted path. The marker detects accidental substitution at pod start; it does not authenticate a disk or monitor an active mount. Before using the real mount, rehearse correct, absent and substitute mounts on a disposable host with no real credentials. Verify the exact image runs as UID:GID `10000:10000` with its Docker entrypoint bypassed and only one `gateway run` process. After a reboot recheck the recorded UUID before trusting free-space readings.

On the desktop, install this drop-in before the next reboot. With `nofail`, the default boot order can let kubelet bind the bare directory before the SSD mounts. `Wants=` starts the mount attempt when `k3s-agent.service` starts, and `After=` makes the agent wait for that attempt to finish. If the SSD is missing, the agent can still start after the attempt fails; the Hermes marker guard must keep its pod from starting on the root disk.

```sh
(
  set -eu
  test "$(hostname -s)" = gkline-desktop
  systemctl cat k3s-agent.service >/dev/null
  mount_unit=$(systemd-escape --path --suffix=mount /mnt/hermes-state)
  drop_in=/etc/systemd/system/k3s-agent.service.d/50-hermes-state.conf
  sudo test ! -e "$drop_in"
  sudo test ! -L "$drop_in"
  sudo install -d -m 0755 /etc/systemd/system/k3s-agent.service.d
  printf '[Unit]\nWants=%s\nAfter=%s\n' "$mount_unit" "$mount_unit" |
    sudo install -m 0644 /dev/stdin "$drop_in"
  sudo systemctl daemon-reload
  systemctl show k3s-agent.service --property=Wants,After
)
```

Confirm the escaped mount unit appears in both properties. Do not restart the agent just to load the drop-in. In the approved reboot test, verify that the recorded UUID is mounted before the agent uses the claim. If the agent starts without the SSD and the disk is mounted later, verify the UUID and marker on the host first. Then, from the operator laptop, recreate the trial pod so it binds the verified mount rather than reusing its old volume mount:

```sh
KUBECONFIG=~/kubeconfig-homelab kubectl -n hermes-desktop rollout restart deployment/hermes-desktop
KUBECONFIG=~/kubeconfig-homelab kubectl -n hermes-desktop rollout status deployment/hermes-desktop --timeout=240s
```

## 3. Seed fresh profiles

Run on the desktop. Enter the full approved Tailnet HTTPS origin for the Ingress's short hostname (`hermes-desktop`); confirm it with the tailnet operator before publishing the route. Do not use a public hostname or put the real origin in Git. These files are initial trial settings: do not overwrite migrated configs.

Install the files as root with numeric ownership for the container. No host account or group needs to exist for UID/GID 10000.

```sh
(
  set -eu
  mnt=/mnt/hermes-state
  printf 'Recorded Hermes filesystem UUID: '
  IFS= read -r uuid
  test -n "$uuid" && test "$(findmnt -n --mountpoint "$mnt" -o UUID)" = "$uuid" || exit 1
  test "$(cat "$mnt/.hermes-state")" = hermes-desktop
  printf 'Approved HTTPS Webapp origin: '
  IFS= read -r origin
  printf '%s\n' "$origin" | grep -Eq '^https://hermes-desktop\.[a-z0-9.-]+$'
  sudo test ! -e "$mnt/state/config.yaml"
  sudo test ! -L "$mnt/state/config.yaml"
  sudo test ! -e "$mnt/state/profiles/homelab/config.yaml"
  sudo test ! -L "$mnt/state/profiles/homelab/config.yaml"
  printf '{"model":{"provider":"openai-codex"},"webapp":{"enabled":true,"host":"0.0.0.0","port":9120,"public_url":"%s"}}\n' "$origin" |
    sudo install -m 0600 -o 10000 -g 10000 /dev/stdin "$mnt/state/config.yaml"
  printf '{"model":{"provider":"openai-codex"}}\n' |
    sudo install -m 0600 -o 10000 -g 10000 /dev/stdin "$mnt/state/profiles/homelab/config.yaml"
)
```

Before starting the gateway, use the approved subscription sign-in flow for the pinned image to provision a fresh `default` profile `auth.json`. Leave the `homelab` auth file absent to use the verified Codex OAuth grant fallback, or provision a distinct grant directly for `homelab`; never copy or symlink an auth store. For offline rehearsal, use synthetic auth and do not attempt model calls. The start gate checks auth file structure and rejects store copies; it does not verify OAuth validity or issuance. Keep both configs on `openai-codex` with no provider or model fallback and no paid API keys. JSON-form YAML works even without PyYAML.

The pod mounts two read-only, in-memory `.env` files; restart the Deployment after approved credential changes. Keep backup credentials out of the pod. The optional Photon bindings preserve the default profile; the trial does not select either Discord bot. Do not enable production adapters while the old gateway is consuming. Confirm Photon sidecar startup with fixtures during rehearsal; use the [cutover runbook](runbook-hermes-desktop-cutover.md#2-verify-the-desktop-and-repoint-clients) for the approved live round trip. The manifest does not publish the sidecar port.

## 4. Admit, then activate only the reviewed subset

Run from the repository root on the operator laptop. Confirm the ESO CRDs, Tailscale operator, and private tailnet policy are already available. Use Mike Farah `yq` v4 for local selection; keep generated manifests out of Git. The full server dry-run requires the namespace to **already exist**: a dry-run Namespace is not persisted. In the approved window, adopt the namespace if present or apply just the Namespace first.

Use `deploy/hermes/trial/desktop` with the shared `homelab-ingress` ProxyGroup. If that ProxyGroup is not present, opt in to `deploy/hermes/trial/desktop-standalone-ingress` instead. This uses a dedicated operator proxy for the same private HTTPS endpoint. Choose one directory for the entire procedure so the NetworkPolicy admits the proxy for the chosen Ingress. Neither directory is enabled by the home cluster or the deployer.

Before applying the standalone Ingress, confirm that `ProxyClass/homelab` already exists. It is the [operator's default ProxyClass](../deploy/tailscale/README.md#install-the-operator), and the operator will not create the proxy until the class exists.

**Switching from HA to standalone:** Do not apply the standalone overlay in place over an existing HA `Ingress/hermes-desktop` in the `hermes-desktop` namespace. Delete the HA Ingress first with its `tailscale.com/proxy-group` annotation intact so the operator can withdraw the HA Service. Follow the [Tailscale rollback procedure](../deploy/tailscale/README.md#roll-back-to-standalone-ingress) to confirm withdrawal before applying the standalone NetworkPolicy and Ingress.

```sh
trial_dir=deploy/hermes/trial/desktop
# If homelab-ingress is absent: trial_dir=deploy/hermes/trial/desktop-standalone-ingress
KUBECONFIG=~/kubeconfig-homelab kubectl apply --server-side -f deploy/hermes/trial/desktop/namespace.yaml
KUBECONFIG=~/kubeconfig-homelab kubectl apply --server-side --dry-run=server -k "$trial_dir"
```

Stop if admission fails or a same-named resource exists and is not the reviewed trial resource. Dry-run does not bind storage, fetch credentials, schedule a pod or publish a route. Check existing PV/PVC ownership before applying storage. Never blanket-apply the full trial: that requests unapproved adapter and backup credentials and publishes Ingress before readiness has been checked.

```sh
(
  set -e
  set -o pipefail
  KUBECONFIG=~/kubeconfig-homelab kubectl kustomize "$trial_dir" |
    yq 'select(.kind == "NetworkPolicy" and (.metadata.name == "default-deny" or .metadata.name == "hermes-desktop-gateway"))' |
    KUBECONFIG=~/kubeconfig-homelab kubectl apply --server-side -f -
)
KUBECONFIG=~/kubeconfig-homelab kubectl apply --server-side -f deploy/hermes/trial/desktop/storage.yaml
KUBECONFIG=~/kubeconfig-homelab kubectl -n hermes-desktop get pvc hermes-desktop-state
```

Stop unless the claim is Bound to `hermes-desktop-state` and the PV's path and node match the prepared disk. After the protected ESO bootstrap, the following selects just the store and Webapp credential. Use the credential checklist to approve and resolve additional profile items individually if needed; leave integrations and the optional Console API off for the initial trial.

```sh
(
  set -e
  set -o pipefail
  KUBECONFIG=~/kubeconfig-homelab kubectl kustomize "$trial_dir" |
    yq 'select(.kind == "ClusterSecretStore" or (.kind == "ExternalSecret" and .metadata.name == "hermes-webapp"))' |
    KUBECONFIG=~/kubeconfig-homelab kubectl apply --server-side -f -
  KUBECONFIG=~/kubeconfig-homelab kubectl -n hermes-desktop wait --for=condition=Ready externalsecret/hermes-webapp --timeout=120s
  KUBECONFIG=~/kubeconfig-homelab kubectl kustomize "$trial_dir" |
    yq 'select(.kind == "ConfigMap" or .kind == "Service" or .kind == "Deployment")' |
    KUBECONFIG=~/kubeconfig-homelab kubectl apply --server-side -f -
  KUBECONFIG=~/kubeconfig-homelab kubectl -n hermes-desktop rollout status deployment/hermes-desktop --timeout=240s
)
```

Before publishing the route, verify exactly one ready pod on the target node, signed-out requests cannot read sessions, and the owner approves the tailnet access policy. Apply only the Ingress:

```sh
(
  set -e
  set -o pipefail
  KUBECONFIG=~/kubeconfig-homelab kubectl kustomize "$trial_dir" |
    yq 'select(.kind == "Ingress")' |
    KUBECONFIG=~/kubeconfig-homelab kubectl apply --server-side -f -
)
```

Confirm tailnet HTTPS and signed-out denial. Session-token auth has no interactive browser login; verify supported client sign-in with Gavin and keep exposure closed if an owner-approved provider is needed. Don't expose the API or dashboard through Tailscale. Test the optional private API only after the bearer and Console consumer are approved.

## 5. Roll back

Before import, delete the trial Ingress (if using the shared ProxyGroup, keep its annotation intact so cleanup runs), then delete the trial Deployment and wait for its pods to terminate. Leave the old gateway, PVC, and shared resources alone. Do not delete the trial namespace or storage in bulk.

```sh
KUBECONFIG=~/kubeconfig-homelab kubectl -n hermes-desktop delete ingress hermes-desktop --ignore-not-found --wait=true --timeout=180s
KUBECONFIG=~/kubeconfig-homelab kubectl -n hermes-desktop delete deployment hermes-desktop --wait=true --timeout=180s
KUBECONFIG=~/kubeconfig-homelab kubectl -n hermes-desktop get pods -l app=hermes-desktop
```

Confirm no pods use the claim. On the desktop, unmount if still mounted. Whether or not it was mounted, use `sudoedit` to remove only the recorded UUID entry if present, remove the trial's k3s agent drop-in, and reload systemd. Keep the partition, marker and retained volume metadata for review:

```sh
(
  set -eu
  if mountpoint -q /mnt/hermes-state; then
    sudo umount /mnt/hermes-state
  fi
  sudoedit /etc/fstab
  sudo rm -f /etc/systemd/system/k3s-agent.service.d/50-hermes-state.conf
  sudo systemctl daemon-reload
)
```

Check that neither the mount nor its fstab entry remains:

```sh
findmnt --mountpoint /mnt/hermes-state
findmnt --fstab --mountpoint /mnt/hermes-state
```

Both checks should find no entry. Coordinate cleanup of only the trial Secret references and bootstrap account with Gavin. After any import, preserve the disk and reconcile state using the coordinated laptop fallback; never format or discard the disk as rollback.
