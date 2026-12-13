#!/bin/sh
# Operator-only desktop-node bootstrap. Refuse to overwrite divergent profiles.
set -eu
[ "$(id -u)" = 0 ] || { echo 'run as root' >&2; exit 1; }
[ "$(hostname -s)" = gkline-desktop ] || { echo 'wrong node' >&2; exit 1; }
root=$(CDPATH='' cd -- "$(dirname "$0")" && pwd)
check_existing() {
  source_file=$1
  target=$2
  [ ! -L "$target" ] || { echo "profile path is a symlink: $target" >&2; exit 1; }
  if [ -e "$target" ]; then
    case "$target" in
      *.json)
        python3 - "$source_file" "$target" <<'PY' || { echo "existing profile differs: $target" >&2; exit 1; }
import json, sys
with open(sys.argv[1]) as source, open(sys.argv[2]) as target:
    if json.load(source) != json.load(target):
        raise SystemExit(1)
PY
        ;;
      *) cmp -s "$source_file" "$target" || { echo "existing profile differs: $target" >&2; exit 1; } ;;
    esac
  fi
}
check_existing "$root/cri-containerd-t3.apparmor" /etc/apparmor.d/cri-containerd-t3
check_existing "$root/chrome-sandbox-seccomp.json" /var/lib/kubelet/seccomp/chrome-sandbox-seccomp.json
check_existing "$root/99-t3-userns.conf" /etc/sysctl.d/99-t3-userns.conf
install -D -m 0644 "$root/cri-containerd-t3.apparmor" /etc/apparmor.d/cri-containerd-t3
install -D -m 0644 "$root/chrome-sandbox-seccomp.json" /var/lib/kubelet/seccomp/chrome-sandbox-seccomp.json
install -D -m 0644 "$root/99-t3-userns.conf" /etc/sysctl.d/99-t3-userns.conf
apparmor_parser -r /etc/apparmor.d/cri-containerd-t3
sysctl -w kernel.apparmor_restrict_unprivileged_userns=0
printf '%s\n' 'Personal desktop browser sandbox profiles installed'
