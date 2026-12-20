#!/bin/sh
set -eu
cd "$(dirname "$0")/../../.."
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
export KUBECONFIG=/dev/null
kubectl kustomize deploy/photos/base >"$tmp/base.yaml"
kubectl label --local -f "$tmp/base.yaml" verify=render -o json >"$tmp/objects"
# Keep activation steps independent. The proxy stage cannot grant backend access.
kubectl label --local -f deploy/photos/tailnet.yaml verify=render -o json >"$tmp/route"
kubectl label --local -f deploy/photos/proxy-access.yaml verify=render -o json >"$tmp/access"
jq -se 'map(.kind) == ["Ingress"]' "$tmp/route" >/dev/null
jq -se 'map(.kind) == ["NetworkPolicy"]' "$tmp/access" >/dev/null
jq -se -L scripts '
  include "tailnet";
  all(.[]; tailnet_valid) and
  ([.[] | select(.kind=="Ingress") | [.metadata.namespace,.metadata.name]] == [["photos","photos"]]) and
  ([.[] | select(.kind=="NetworkPolicy" and .metadata.name=="photos-proxy-to-server")
     | [.metadata.namespace, .spec]] == [["photos", {
       podSelector:{matchLabels:{app:"immich-server"}},
       policyTypes:["Ingress"],
       ingress:[{
         from:[{
           namespaceSelector:{matchLabels:{"kubernetes.io/metadata.name":"tailscale"}},
           podSelector:{matchLabels:{
             "tailscale.com/parent-resource":"photos",
             "tailscale.com/parent-resource-ns":"photos",
             "tailscale.com/parent-resource-type":"ingress"
           }}
         }],
         ports:[{protocol:"TCP",port:2283}]
       }]
     }]]) and
  ([.[] | select(.kind=="NetworkPolicy")] | length == 5)
' "$tmp/objects" "$tmp/route" "$tmp/access" >/dev/null
