#!/bin/sh
# Offline contract: Console may reach only the fixed Knowledge corpus.
set -eu
cd "$(dirname "$0")/../../.."
work=$(mktemp -d "${TMPDIR:-/tmp}/console-knowledge.XXXXXX")
trap 'rm -rf "$work"' EXIT
kubectl kustomize clusters/home > "$work/home.yaml"
printf '\n---\n' >> "$work/home.yaml"
kubectl kustomize deploy/knowledge/base >> "$work/home.yaml"
KUBECONFIG=/dev/null kubectl label --local -f "$work/home.yaml" verify=render -o json | jq -s . > "$work/home.json"
jq -e '
  any(.[]; .kind == "Deployment" and .metadata.namespace == "agents" and .metadata.name == "console"
    and any(.spec.template.spec.containers[]; .name == "console"
      and any(.env[]; .name == "CONSOLE_KNOWLEDGE_API_BASE" and .value == "http://knowledge-retrieval-http.agents.svc.cluster.local:3000")
      and any(.env[]; .name == "CONSOLE_KNOWLEDGE_NAMESPACE" and .value == "personal")
      and any(.env[]; .name == "CONSOLE_ACTION_ACTORS" and .valueFrom.configMapKeyRef.name == "console-action-actors")
      and any(.env[]; .name == "CONSOLE_KNOWLEDGE_API_TOKEN" and .valueFrom.secretKeyRef.name == "knowledge-search-token" and .valueFrom.secretKeyRef.key == "token"))) and
  any(.[]; .kind == "Deployment" and .metadata.namespace == "agents" and .metadata.name == "knowledge-retrieval"
    and any(.spec.template.spec.containers[]; .name == "knowledge-retrieval"
      and any(.env[]; .name == "KNOWLEDGE_RETRIEVAL_SEARCH_NAMESPACE" and .value == "personal")
      and any(.env[]; .name == "KNOWLEDGE_RETRIEVAL_SEARCH_TOKEN_FILE" and .value == "/secrets-search/token"))) and
  any(.[]; .kind == "NetworkPolicy" and .metadata.name == "console-to-knowledge" and .metadata.namespace == "agents"
    and .spec.podSelector.matchLabels.app == "console"
    and any(.spec.egress[]; any(.to[]; .podSelector.matchLabels.app == "knowledge-retrieval")
      and any(.ports[]; .protocol == "TCP" and .port == 3000))) and
  any(.[]; .kind == "NetworkPolicy" and .metadata.name == "allow-to-knowledge-retrieval" and .metadata.namespace == "agents"
    and .spec.podSelector.matchLabels.app == "knowledge-retrieval"
    and any(.spec.ingress[]; any(.from[]; .podSelector.matchLabels.app == "console")
      and any(.ports[]; .protocol == "TCP" and .port == 3000))) and
  any(.[]; .kind == "Role" and .metadata.namespace == "console-audit" and .metadata.name == "console-knowledge-audit"
    and .rules == [{"apiGroups":[""],"resources":["configmaps"],"verbs":["create"]}]) and
  any(.[]; .kind == "RoleBinding" and .metadata.namespace == "console-audit" and .metadata.name == "console-knowledge-audit"
    and .roleRef.name == "console-knowledge-audit"
    and .subjects == [{"kind":"ServiceAccount","name":"console","namespace":"agents"}]) and
  any(.[]; .kind == "ExternalSecret" and .metadata.namespace == "agents" and .metadata.name == "knowledge-search-token"
    and .spec.target.name == "knowledge-search-token"
    and any(.spec.data[]; .secretKey == "token" and .remoteRef.key == "knowledge-search-token/token"))
' "$work/home.json" >/dev/null
printf '%s\n' 'Console Knowledge manifest contract: PASS'
