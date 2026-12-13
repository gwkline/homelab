#!/bin/sh
# Docker client for the isolated desktop VM, never the node's Docker socket.
set -eu
root="${HOME}/.t3/tools/work-desktop-vm"
[ -r "$root/tls/ca.pem" ] && [ -r "$root/tls/cert.pem" ] && [ -r "$root/tls/key.pem" ] || {
  echo "work desktop Docker credentials are not provisioned" >&2
  exit 1
}
export DOCKER_HOST=tcp://10.42.1.1:2376
export DOCKER_CERT_PATH="$root/tls"
export DOCKER_TLS_VERIFY=1
exec /usr/local/bin/docker "$@"
