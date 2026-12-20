# Validate structured annotations on each rendered object, including overlays.
def tailnet_valid:
  (.metadata.annotations // {}) as $a
  | ($a["tailscale.com/tags"] // "") as $tags
  | (.metadata.namespace == "photos") as $photos
  | (.kind == "Ingress" and .spec.ingressClassName == "tailscale") as $ingress
  | (.kind == "Service" and (.spec.loadBalancerClass == "tailscale" or $a["tailscale.com/expose"] == "true")) as $service
  | if ($a | has("tailscale.com/funnel")) then false
    elif $photos and .kind == "Ingress" then
      .metadata.name == "photos"
      and $a == {"tailscale.com/tags":"tag:photos"}
      and .spec == {
        ingressClassName:"tailscale",
        tls:[{hosts:["photos"]}],
        defaultBackend:{service:{name:"immich-server",port:{number:2283}}}
      }
    elif $photos and .kind == "Service" then
      $a == {} and .spec.type == "ClusterIP"
      and (.spec.externalIPs // []) == []
      and (.spec.loadBalancerClass == null)
      and all(.spec.ports[]?; .nodePort == null)
    elif $ingress then
      $tags == "tag:k8s-operator"
      and any(.spec.tls[]?.hosts[]?; type == "string" and test("^[a-z0-9-]+$"))
      and all(.spec.tls[]?.hosts[]?; . != "photos")
    elif $service then
      $tags == "tag:k8s-operator"
      and ($a["tailscale.com/hostname"] | type == "string" and test("^[a-z0-9-]+$") and . != "photos")
    else $tags == ""
    end;
