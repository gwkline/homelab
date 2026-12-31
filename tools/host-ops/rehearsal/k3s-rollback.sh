#!/bin/sh
# Walk the upgrade and rollback in docs/k3s-upgrade-runbook.md on a disposable
# k3s cluster in Docker. Touches only the containers, volumes and network it
# creates.
#
#   k3s-rollback.sh etcd|sqlite <new-tag> [old-tag]
#
# etcd is three servers restored from a snapshot; sqlite is one server restored
# from a copy of its data directory. old-tag defaults to the repo pin.
set -eu

repo=$(cd "$(dirname "$0")/../../.." && pwd)
mode=${1:?usage: k3s-rollback.sh etcd|sqlite <new-tag> [old-tag]}
new=${2:?usage: k3s-rollback.sh etcd|sqlite <new-tag> [old-tag]}
old=${3:-$(sed -n 's/^export const K3S_VERSION = "\(.*\)";$/\1/p' "$repo/tools/host-ops/src/versions.ts")}
case $mode in
  etcd) servers="1 2 3" ;;
  sqlite) servers="1" ;;
  *)
    echo "mode must be etcd or sqlite" >&2
    exit 2
    ;;
esac

name="k3s-rehearsal-$$"
subnet=${REHEARSAL_SUBNET:-172.31.84}
token="rehearsal-only-$$"

cleanup() {
  for i in 1 2 3; do
    docker rm -fv "$name-$i" >/dev/null 2>&1 || :
    docker volume rm "$name-data-$i" "$name-node-$i" >/dev/null 2>&1 || :
  done
  docker volume rm "$name-backup" >/dev/null 2>&1 || :
  docker network rm "$name" >/dev/null 2>&1 || :
}
trap cleanup EXIT
trap 'exit 130' INT TERM

step() { printf '\n== %s ==\n' "$*"; }
fail() {
  echo "FAIL: $*" >&2
  exit 1
}
image() { echo "rancher/k3s:$(echo "$1" | tr + -)"; }

# volumes <i>: the state that survives replacing the k3s binary.
volumes() {
  echo "-v $name-data-$1:/var/lib/rancher/k3s -v $name-node-$1:/etc/rancher/node \
    -v $name-backup:/backup \
    -v $repo/bootstrap/k3s-server-config.yaml:/etc/rancher/k3s/config.yaml.d/05-server.yaml:ro \
    -v $repo/bootstrap/audit-policy.yaml:/etc/rancher/k3s/audit-policy.yaml:ro"
}

# start <i> <tag>
start() {
  docker rm -fv "$name-$1" >/dev/null 2>&1 || :
  if [ "$mode" = sqlite ]; then
    role=""
  elif [ "$1" = 1 ]; then
    role="--cluster-init"
  else
    role="--server=https://$subnet.11:6443"
  fi
  # shellcheck disable=SC2046,SC2086 # word splitting is intended
  docker run -d --name "$name-$1" --hostname "server-$1" --privileged \
    --network "$name" --ip "$subnet.1$1" --tmpfs /run --tmpfs /var/run \
    -e K3S_TOKEN="$token" $(volumes "$1") \
    "$(image "$2")" server $role >/dev/null
}

kube() { docker exec "$name-1" kubectl "$@"; }

wait_for() {
  what=$1
  shift
  n=0
  until "$@" >/dev/null 2>&1; do
    n=$((n + 1))
    if [ "$n" -ge 150 ]; then
      docker logs --tail 40 "$name-1" >&2 || :
      fail "timed out waiting for $what"
    fi
    sleep 2
  done
}

node_is() {
  [ "$(kube get node "server-$1" -o jsonpath='{.status.nodeInfo.kubeletVersion} {.status.conditions[?(@.type=="Ready")].status}')" = "$2 True" ]
}

all_nodes_are() {
  for i in $servers; do
    wait_for "server-$i Ready on $1" node_is "$i" "$1"
  done
  kube get nodes
}

marker_secret() {
  [ "$(kube get secret before-upgrade -o jsonpath='{.data.marker}' | base64 -d)" = kept ]
}

# Reads through server-<i>'s own API server and etcd member.
serves() { docker exec "$name-$1" kubectl get configmap "$2"; }

backup_dir() { docker exec "$name-1" sh -c "$1"; }

step "old: $mode cluster on $old"
docker network create --subnet "$subnet.0/24" "$name" >/dev/null
for i in $servers; do
  start "$i" "$old"
  wait_for "server-$i Ready" node_is "$i" "$old"
done
all_nodes_are "$old"
wait_for "default service account" kube get serviceaccount default
kube create configmap before-upgrade --from-literal=marker=kept
kube create secret generic before-upgrade --from-literal=marker=kept

step "pre-flight backup"
if [ "$mode" = etcd ]; then
  docker exec "$name-1" k3s etcd-snapshot save --name pre-upgrade
  backup_dir 'cp /var/lib/rancher/k3s/server/db/snapshots/pre-upgrade-* /backup/ && cp /var/lib/rancher/k3s/server/token /backup/ && ls /backup'
else
  docker stop "$name-1" >/dev/null
  docker run --rm -v "$name-data-1:/data:ro" -v "$name-backup:/backup" \
    --entrypoint sh "$(image "$old")" -c 'cp -a /data/server /backup/server && ls /backup/server'
  docker start "$name-1" >/dev/null
  all_nodes_are "$old"
fi

step "upgrade to $new, one server at a time"
for i in $servers; do
  docker stop "$name-$i" >/dev/null
  start "$i" "$new"
  wait_for "server-$i Ready on $new" node_is "$i" "$new"
  echo "server-$i Ready on $new"
done
all_nodes_are "$new"
wait_for "marker secret after upgrade" marker_secret
kube create configmap after-upgrade --from-literal=marker=discarded

step "roll back to $old"
for i in $servers; do
  docker stop "$name-$i" >/dev/null
  docker rm -v "$name-$i" >/dev/null
done
if [ "$mode" = etcd ]; then
  # shellcheck disable=SC2046 # word splitting is intended
  docker run --rm --hostname server-1 --privileged --network "$name" \
    --ip "$subnet.11" --tmpfs /run --tmpfs /var/run -e K3S_TOKEN="$token" \
    $(volumes 1) --entrypoint sh "$(image "$old")" -c \
    'k3s server --cluster-reset --cluster-reset-restore-path="$(ls /backup/pre-upgrade-*)"' \
    >/tmp/"$name"-reset.log 2>&1 || {
    tail -40 /tmp/"$name"-reset.log >&2
    fail "cluster reset"
  }
  grep -m1 -i "cluster-reset" /tmp/"$name"-reset.log || :
  rm -f /tmp/"$name"-reset.log
  start 1 "$old"
  wait_for "restored server-1" node_is 1 "$old"
  for i in 2 3; do
    docker run --rm -v "$name-data-$i:/data" --entrypoint sh "$(image "$old")" \
      -c 'rm -rf /data/server/db'
    start "$i" "$old"
    # node status is restored from the snapshot, so only a new write proves this
    wait_for "write with server-$i joining" kube create configmap "rejoined-$i"
    wait_for "server-$i rejoined" serves "$i" "rejoined-$i"
    echo "server-$i serves writes made after the restore"
  done
else
  docker run --rm -v "$name-data-1:/data" -v "$name-backup:/backup:ro" \
    --entrypoint sh "$(image "$old")" \
    -c 'rm -rf /data/server && cp -a /backup/server /data/server'
  start 1 "$old"
fi

step "post-flight after rollback"
all_nodes_are "$old"
wait_for "marker secret after rollback" marker_secret
kube get configmap before-upgrade -o name
if kube get configmap after-upgrade >/dev/null 2>&1; then
  fail "a post-upgrade object survived the restore"
fi
echo "after-upgrade configmap is gone, as expected"
kube get secret before-upgrade -o name
kube create configmap after-rollback --from-literal=marker=writable
if [ "$mode" = etcd ]; then
  members=$(kube get nodes -l node-role.kubernetes.io/etcd=true -o name | wc -l)
  [ "$members" -eq 3 ] || fail "expected 3 etcd servers, found $members"
fi

step "PASS: $mode $old -> $new -> $old"
