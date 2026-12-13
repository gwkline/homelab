#!/bin/bash
set -euo pipefail
base=/var/lib/work-desktop-vm
image="$base/work-data.img"
mountpoint=/srv/work-docker
unit='/etc/systemd/system/srv-work\x2ddocker.mount'
[ -d "$base" ] && [ ! -L "$base" ] || { echo 'Unexpected base directory' >&2; exit 1; }
[ ! -e "$image" ] && [ ! -L "$image" ] || { echo 'Image path already exists' >&2; exit 1; }
[ ! -e "$mountpoint" ] && [ ! -L "$mountpoint" ] || { echo 'Mountpoint already exists' >&2; exit 1; }
[ ! -e "$unit" ] && [ ! -L "$unit" ] || { echo 'Mount unit already exists' >&2; exit 1; }
python3 - "$base" <<'PY'
import os,sys
v=os.statvfs(sys.argv[1]); available=v.f_bavail*v.f_frsize
if available < 240 * 2**30:
    raise SystemExit('Not enough real host filesystem headroom for 120 GiB reservation')
PY
python3 - "$image" <<'PY'
import os,sys
fd=os.open(sys.argv[1],os.O_CREAT|os.O_EXCL|os.O_RDWR|os.O_NOFOLLOW,0o600)
os.close(fd)
PY
fallocate -l 120G "$image"
[ "$(stat -c '%F:%h:%U' "$image")" = 'regular file:1:root' ] || { echo 'Image identity changed; refusing format' >&2; exit 1; }
# This formats only the newly created regular file, never a host disk or partition.
mkfs.ext4 -q -F -m 0 "$image"
# mkfs defaults to discarding the backing file; reserve it again after format.
fallocate -l 120G "$image"
install -d -m 0755 "$mountpoint"
printf '%s\n' '[Unit]' 'Description=Dedicated work desktop VM filesystem' 'After=local-fs-pre.target' 'Before=work-docker-network.service' '' '[Mount]' 'What=/var/lib/work-desktop-vm/work-data.img' 'Where=/srv/work-docker' 'Type=ext4' 'Options=loop,nodev,nosuid' '' '[Install]' 'WantedBy=multi-user.target' > "$unit"
chmod 0644 "$unit"
systemd-analyze verify "$unit"
systemctl daemon-reload
systemctl enable --now 'srv-work\x2ddocker.mount'
udevadm settle
findmnt --mountpoint "$mountpoint" -o TARGET,SOURCE,FSTYPE,OPTIONS
uuid=$(findmnt -n -o UUID --mountpoint "$mountpoint")
[ -n "$uuid" ] && [ -b "/dev/disk/by-uuid/$uuid" ] || { echo 'Loop filesystem UUID is not resolvable' >&2; exit 1; }
printf 'filesystem UUID: %s\n' "$uuid"
df -h "$mountpoint" /