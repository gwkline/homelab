#!/bin/sh
set -eu
cd "$(dirname "$0")/../../.."

kubectl kustomize clusters/home |
  KUBECONFIG=/dev/null kubectl label --local -f - verify=render -o json |
  jq -se '
    def console: .metadata.namespace == "agents" and .metadata.name == "console";
    [ .[] | select(.kind == "Ingress" and .metadata.annotations["tailscale.com/proxy-class"] == "homelab-console") ]
      | length == 1 and (.[0] | console)
  ' >/dev/null

kubectl kustomize deploy/console/base | node --input-type=module -e "$(cat <<'JS'
  import {parseAllDocuments} from "yaml";
  import {readFileSync} from "node:fs";
  import {isDeepStrictEqual} from "node:util";
  const [base, console] = parseAllDocuments(readFileSync("deploy/tailscale/proxyclass.yaml", "utf8")).map(d => d.toJS());
  const tolerations = ["not-ready", "unreachable"].map(key => ({
    key: `node.kubernetes.io/${key}`, operator: "Exists", effect: "NoExecute", tolerationSeconds: 30
  }));
  const deployment = parseAllDocuments(readFileSync(0, "utf8")).map(d => d.toJS())
    .find(d => d.kind === "Deployment" && d.metadata.name === "console");
  const {affinity, ...proxy} = console.spec.statefulSet.pod;
  const controlPlane = {nodeAffinity: {requiredDuringSchedulingIgnoredDuringExecution: {
    nodeSelectorTerms: [{matchExpressions: [{key: "node-role.kubernetes.io/control-plane", operator: "Exists"}]}]
  }}};
  const same = (a, b) => isDeepStrictEqual(a, b);
  if (base.metadata.name !== "homelab" || console.metadata.name !== "homelab-console" ||
      base.spec.statefulSet.pod.tolerations || !same(proxy, base.spec.statefulSet.pod) ||
      !same(affinity, controlPlane) || !same(deployment.spec.template.spec.tolerations, tolerations)) {
    throw Error("Console fast-eviction policy is missing, inconsistent, or changes the default");
  }
JS
)"
echo 'Console fast-eviction manifest contract: PASS'
