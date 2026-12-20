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
  | {kind:"Service",metadata:{namespace:"photos"},spec:{type:"ClusterIP",ports:[{port:2283}]}} as $internal
  | all(($photos,$internal,$console,$service,{kind:"ConfigMap"}); tailnet_valid)
    and all((
      ($photos | .metadata.namespace="agents"),
      ($photos | .metadata.name="other" | .spec.tls[0].hosts=["other"] | tagged("tag:k8s-operator")),
      ($photos | .metadata.name="public" | .spec.ingressClassName="nginx" | del(.metadata.annotations)),
      ($photos | .metadata.annotations["kubernetes.io/ingress.class"]="nginx"),
      ($internal | .spec.type="NodePort"),
      ($internal | .spec.type="LoadBalancer"),
      ($internal | .spec.externalIPs=["192.0.2.1"]),
      ($internal | .metadata.annotations["tailscale.com/expose"]="true" | tagged("tag:k8s-operator")
        | .metadata.annotations["tailscale.com/hostname"]="other"),
      ($internal | .spec.ports[0].nodePort=30001),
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
