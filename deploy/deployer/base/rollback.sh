#!/bin/sh
set -eu

# shellcheck source=deploy/deployer/base/lib.sh
. "$(dirname "$0")/lib.sh"

queue=$(kubectl -n agents get configmap deployer-rollback -o json)
request=$(printf '%s' "$queue" | jq -c '.data.request // "null" | fromjson')
[ "$request" != null ] || exit 0
id=$(printf '%s' "$request" | jq -er '.id | select(test("^[a-f0-9-]{36}$"))')
outcome_id=$(printf '%s' "$queue" | jq -r '.data.outcome // "{}" | fromjson | .id')
[ "$id" != "$outcome_id" ] || exit 0

finish() {
  patch=$(printf '%s' "$queue" | jq -c --arg id "$id" --arg state "$1" --arg message "$2" '{
    metadata: {resourceVersion: .metadata.resourceVersion},
    data: {outcome: ({id: $id, state: $state, message: $message} | tojson)}
  }')
  kubectl -n agents patch configmap deployer-rollback --type=merge -p "$patch"
  [ "$1" = applied ] || exit 1
}

apply_rollback() {
  kubectl -n "$namespace" apply --server-side --field-manager=deployer --force-conflicts -f - -o json --request-timeout=10s "$@"
}

if ! target=$(printf '%s' "$request" | jq -er '
  .app | select(
    (.namespace == "agents" or .namespace == "work") and
    (.kind == "Deployment" or .kind == "StatefulSet") and
    (.name | test("^[a-z0-9]([-a-z0-9.]*[a-z0-9])?$") and
      . != "console" and (startswith("console-") or startswith("factory-") | not))
  ) | [.namespace, ((.kind | ascii_downcase) + "/" + .name)] | join(" ")
'); then
  finish failed "The workload is not eligible for rollback."
fi
read -r namespace workload <<EOF
$target
EOF
if ! schedule=$(kubectl -n agents get cronjob deployer -o json --request-timeout=10s); then
  finish failed "Could not verify the deployer is paused."
fi
if ! printf '%s' "$schedule" | jq -e '.spec.suspend == true and ((.status.active // []) | length == 0)' >/dev/null; then
  finish failed "The deployer must be paused and idle."
fi
if ! current=$(kubectl -n "$namespace" get "$workload" -o json --request-timeout=10s); then
  finish failed "The workload could not be read."
fi
expected_uid=$(printf '%s' "$request" | jq -er '.app.uid')
if ! printf '%s' "$current" | jq -e --arg uid "$expected_uid" '.metadata.uid == $uid' >/dev/null; then
  finish failed "The workload was replaced."
fi
if ! printf '%s' "$current" | jq -e --arg id "$id" '.metadata.annotations["deployer.homelab/rollback-id"] == $id' >/dev/null; then
  if ! manifest=$(printf '%s' "$current" | rollback_manifest "$request"); then
    finish failed "The workload or its previous good revision changed."
  fi
  if ! projected=$(printf '%s' "$manifest" | apply_rollback --dry-run=server); then
    finish failed "Kubernetes rejected the rollback dry run."
  fi
  projected_generation=$(printf '%s' "$projected" | jq -er '.metadata.generation')
  if ! printf '%s' "$projected" | confirmed_rollback_patch "$request" "$projected_generation" >/dev/null; then
    finish failed "Kubernetes would keep pod settings outside the recorded revision. The workload was not changed."
  fi
  if ! current=$(printf '%s' "$manifest" | apply_rollback); then
    finish failed "Kubernetes did not confirm the rollback apply."
  fi
fi
recover_stateful_rollback() {
  kubectl -n "$namespace" wait "$workload" --for="jsonpath={.status.observedGeneration}=$generation" --timeout=30s || return 1
  observed=$(kubectl -n "$namespace" get "$workload" -o json --request-timeout=10s) || return 1
  revision=$(printf '%s' "$observed" | jq -er --arg generation "$generation" --arg id "$id" --arg uid "$expected_uid" '
    select((.metadata.generation | tostring) == $generation and .status.observedGeneration == .metadata.generation and
      .metadata.uid == $uid and .metadata.annotations["deployer.homelab/rollback-id"] == $id) |
    .status.updateRevision | select(type == "string" and length > 0)
  ') || return 1
  pods=$(kubectl -n "$namespace" get pods -l 'controller-revision-hash' -o json --request-timeout=10s) || return 1
  victims=$(printf '%s' "$pods" | stateful_rollback_pods "$expected_uid" "$revision") || return 1
  [ -n "$victims" ] || return 0
  while read -r pod uid version; do
    options=$(jq -nc --arg uid "$uid" --arg version "$version" '
      {apiVersion: "v1", kind: "DeleteOptions", preconditions: {uid: $uid, resourceVersion: $version}}
    ') || return 1
    if ! printf '%s' "$options" | kubectl delete --raw "/api/v1/namespaces/$namespace/pods/$pod" -f - --request-timeout=10s >/dev/null; then
      return 1
    fi
  done <<EOF
$victims
EOF
}

generation=$(printf '%s' "$current" | jq -er '.metadata.generation')
case "$workload" in
  statefulset/*)
    if ! recover_stateful_rollback; then
      finish failed "The deployer could not recover pods from the old StatefulSet revision."
    fi
    ;;
esac
if ! kubectl -n "$namespace" rollout status "$workload" --timeout=150s; then
  finish failed "The restored revision did not finish rolling out."
fi
if ! current=$(kubectl -n "$namespace" get "$workload" -o json --request-timeout=10s) ||
  ! patch=$(printf '%s' "$current" | confirmed_rollback_patch "$request" "$generation"); then
  finish failed "The workload changed before the deployer could confirm the restored revision."
fi
kubectl -n "$namespace" patch "$workload" --type=merge -p "$patch" --request-timeout=10s
finish applied "The restored revision finished rolling out."
