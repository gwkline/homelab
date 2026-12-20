#!/bin/sh
set -eu
cd "$(dirname "$0")/../../.."
jq -ne -L scripts '
  include "tailnet";
  def tagged($tag): .metadata.annotations["tailscale.com/tags"] = $tag;
  {kind:"Ingress", metadata:{namespace:"photos",name:"photos"},spec:{
    ingressClassName:"tailscale",tls:[{hosts:["photos"]}],
    defaultBackend:{service:{name:"immich-server",port:{number:2283}}}
  }} | tagged("tag:photos") as $photos
  | ($photos | .metadata.namespace="agents" | .metadata.name="console"
     | .spec.tls[0].hosts=["console"] | tagged("tag:k8s-operator")) as $console
  | ({kind:"Service",spec:{loadBalancerClass:"tailscale"}}
     | tagged("tag:k8s-operator") | .metadata.annotations["tailscale.com/hostname"]="executor") as $service
  | all(($photos,$console,$service,{kind:"ConfigMap"}); tailnet_valid)
    and all((
      ($photos | .metadata.namespace="agents"),
      ($photos | .metadata.name="other"),
      ($photos | tagged("tag:k8s-operator")),
      ($photos | tagged("tag:photos,tag:k8s-operator")),
      ($photos | .spec.defaultBackend.service.name="admin"),
      ($photos | .spec.rules=[{}]),
      ($photos | .metadata.annotations["tailscale.com/funnel"]="true"),
      ($photos | .metadata.annotations["tailscale.com/proxy-group"]="shared"),
      ($console | tagged("tag:photos")),
      ($console | tagged("tag:k8s-operator,tag:photos")),
      ($console | del(.metadata.annotations) | .metadata.labels["tailscale.com/tags"]="tag:k8s-operator"),
      ($console | .spec.tls=[]),
      ($service | tagged("tag:photos")),
      ($service | del(.metadata.annotations["tailscale.com/hostname"]))
    ); tailnet_valid | not)
' >/dev/null
