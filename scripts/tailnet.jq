# Validate structured annotations on each rendered object, including overlays.
def tailnet_valid:
  (.metadata.annotations // {}) as $a
  | ($a["tailscale.com/tags"] // "") as $tags
  | (.kind == "Ingress" and .metadata.namespace == "photos" and .metadata.name == "photos") as $photos
  | (.kind == "Ingress" and .spec.ingressClassName == "tailscale") as $ingress
  | (.kind == "Service" and (.spec.loadBalancerClass == "tailscale" or $a["tailscale.com/expose"] == "true")) as $service
  | if ($a | has("tailscale.com/funnel")) then false
    elif $photos then
      $ingress and $tags == "tag:photos"
      and .spec.tls == [{"hosts":["photos"]}]
      and .spec.defaultBackend == {"service":{"name":"immich-server","port":{"number":2283}}}
      and (.spec.rules // []) == []
      and ([$a | keys[] | select(startswith("tailscale.com/"))] == ["tailscale.com/tags"])
    elif $ingress then
      $tags == "tag:k8s-operator"
      and any(.spec.tls[]?.hosts[]?; type == "string" and test("^[a-z0-9-]+$"))
      and all(.spec.tls[]?.hosts[]?; . != "photos")
    elif $service then
      $tags == "tag:k8s-operator"
      and ($a["tailscale.com/hostname"] | type == "string" and test("^[a-z0-9-]+$") and . != "photos")
    else $tags == ""
    end;
