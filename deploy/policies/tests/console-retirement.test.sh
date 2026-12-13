#!/bin/sh
# Offline contract for Console registration and Panel data retention.
# It renders only; it never contacts the configured cluster.
set -eu
cd "$(dirname "$0")/../../.."
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT

kubectl kustomize clusters/home > "$work/home.yaml"
KUBECONFIG=/dev/null kubectl label --local -f "$work/home.yaml" verify=render -o json | jq -s . > "$work/home.json"
jq -e '
  ( [ .[] | select(.kind == "Deployment" and .metadata.namespace == "agents" and .metadata.name == "panel") ] | length ) == 0 and
  ( [ .[] | select(.kind == "Service" and .metadata.namespace == "agents" and .metadata.name == "panel-http") ] | length ) == 0 and
  ( [ .[] | select(.kind == "Ingress" and .metadata.namespace == "agents" and .metadata.name == "panel") ] | length ) == 0 and
  ( [ .[] | select(.kind == "CronJob" and .metadata.namespace == "agents" and .metadata.name == "factory-stats-snapshot") ] | length ) == 0 and
  any(.[]; .kind == "Deployment" and .metadata.namespace == "agents" and .metadata.name == "console"
    and .spec.template.spec.serviceAccountName == "console"
    and any(.spec.template.spec.containers[]; .name == "console" and .image == "ghcr.io/gwkline/homelab/console:latest"
      and .readinessProbe.httpGet.path == "/readyz" and .livenessProbe.httpGet.path == "/healthz")) and
  any(.[]; .kind == "Service" and .metadata.namespace == "agents" and .metadata.name == "console-http"
    and .spec.ports[0].port == 8788) and
  any(.[]; .kind == "Ingress" and .metadata.namespace == "agents" and .metadata.name == "console"
    and .spec.tls[0].hosts == ["console"] and .spec.defaultBackend.service.name == "console-http") and
  any(.[]; .kind == "ClusterRole" and .metadata.name == "console-reader"
    and (.rules | length) == 1 and .rules[0].apiGroups == [""]
    and (.rules[0].resources | sort) == ["nodes", "pods"]
    and (.rules[0].verbs | sort) == ["list", "watch"]) and
  any(.[]; .kind == "PersistentVolumeClaim" and .metadata.namespace == "agents" and .metadata.name == "panel-stats"
    and .spec.resources.requests.storage == "1Gi") and
  ( [ .[] | select(.kind == "PersistentVolumeClaim" and .metadata.namespace == "agents" and .metadata.name == "panel-stats") ] | length ) == 1
' "$work/home.json" >/dev/null

grep -Fq 'deploy/console/base Deployment' deploy/deployer/base/deploy.sh
grep -Fq 'deploy/panel-storage/base' clusters/home/base/kustomization.yaml
if grep -Eq 'deploy/panel/base|deploy/panel/base (CronJob|Deployment)' deploy/deployer/base/deploy.sh clusters/home/base/kustomization.yaml; then
  echo 'retired Panel workload remains registered' >&2
  exit 1
fi
printf '%s\n' 'Console retirement manifest contract: PASS'
