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
  ([.[] | select(.kind == "ClusterRole" and .metadata.name == "console-reader")] | length) == 1 and
  any(.[]; .kind == "ClusterRole" and .metadata.name == "console-reader"
    and ([.rules[] | {apiGroups: (.apiGroups | sort), resources: (.resources | sort), verbs: (.verbs | sort)}]
      | sort_by([.apiGroups[0], .resources[0]])) == [
        {apiGroups: [""], resources: ["events", "namespaces", "nodes", "pods", "services"], verbs: ["list", "watch"]},
        {apiGroups: ["apps"], resources: ["deployments", "replicasets", "statefulsets"], verbs: ["list", "watch"]},
        {apiGroups: ["batch"], resources: ["cronjobs", "jobs"], verbs: ["list", "watch"]},
        {apiGroups: ["external-secrets.io"], resources: ["clustersecretstores"], verbs: ["list"]},
        {apiGroups: ["external-secrets.io"], resources: ["externalsecrets"], verbs: ["list", "watch"]},
        {apiGroups: ["networking.k8s.io"], resources: ["ingresses"], verbs: ["list", "watch"]}
      ]) and
  ([.[] | select(.kind == "ClusterRoleBinding" and .metadata.name == "console-reader")] | length) == 1 and
  any(.[]; .kind == "ClusterRoleBinding" and .metadata.name == "console-reader"
    and .roleRef.kind == "ClusterRole" and .roleRef.name == "console-reader"
    and .subjects == [{kind: "ServiceAccount", name: "console", namespace: "agents"}]) and
  any(.[]; .kind == "ClusterRole" and .metadata.name == "console-logs"
    and .rules == [{apiGroups: [""], resources: ["pods/log"], verbs: ["get"]}]) and
  ([.[] | select(.kind == "RoleBinding" or .kind == "ClusterRoleBinding")
    | select(.roleRef.name == "console-logs" or
        any(.subjects[]?; .kind == "ServiceAccount" and .name == "console" and .namespace == "agents"))
    | [.kind, .metadata.namespace, .roleRef.kind, .roleRef.name, .subjects]] | sort) ==
    ([["ClusterRoleBinding", null, "ClusterRole", "console-reader"],
      ["RoleBinding", "agents", "ClusterRole", "console-logs"],
      ["RoleBinding", "console-audit", "Role", "console-knowledge-audit"],
      ["RoleBinding", "sandbox", "ClusterRole", "console-logs"]]
      | map(. + [[{kind: "ServiceAccount", name: "console", namespace: "agents"}]]) | sort) and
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
