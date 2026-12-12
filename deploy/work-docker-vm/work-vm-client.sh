#!/bin/sh
# Access the isolated desktop work VM. The pinned host key and client key are
# generated for this workload only and kept on its persistent state volume.
set -eu
root="${HOME}/.t3/tools/work-desktop-vm"
[ -r "$root/id_ed25519" ] && [ -r "$root/known_hosts" ] || {
  echo "work-vm: desktop VM identity is not provisioned" >&2
  exit 1
}
exec /usr/bin/ssh -p 2222 -i "$root/id_ed25519" \
  -o BatchMode=yes -o IdentitiesOnly=yes -o StrictHostKeyChecking=yes \
  -o "UserKnownHostsFile=$root/known_hosts" \
  -o GlobalKnownHostsFile=/dev/null -o ConnectTimeout=10 \
  workvm@10.42.1.1 "$@"
