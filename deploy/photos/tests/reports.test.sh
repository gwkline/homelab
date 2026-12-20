#!/bin/sh
set -eu
cd "$(dirname "$0")/../../.."
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
export KUBECONFIG=/dev/null
for target in deploy/console/trial/photos clusters/home; do
  kubectl kustomize "$target" > "$tmp/render.yaml"
  kubectl label --local -f "$tmp/render.yaml" verify=render -o json > "$tmp/objects"
  jq -se '
    [.[] | select(.kind=="Deployment" and .metadata.name=="console" and .metadata.namespace=="agents")
      | .spec.template.spec] | select(length==1) | .[0]
  ' "$tmp/objects" > "$tmp/${target##*/}.json"
done
jq -e '
  [.volumes[] | select(.name | startswith("photos-"))] | length == 0
' "$tmp/home.json" >/dev/null
jq -e '
  . as $pod | all(["disk","recovery"][];
    . as $kind | ("photos-"+$kind) as $name |
    any($pod.volumes[]; .name==$name and
      .persistentVolumeClaim=={claimName:($name+"-report"),readOnly:true}) and
    any($pod.containers[]; .name=="console" and
      any(.volumeMounts[]; .=={name:$name,mountPath:("/run/photos-evidence/"+$kind),readOnly:true})))
' "$tmp/photos.json" >/dev/null
