# Tailscale

The [Tailscale Kubernetes operator](https://tailscale.com/kb/1236/kubernetes-operator) puts cluster services on the tailnet. Tailnet identity is the auth layer for every UI here.

## What's here

| File | Purpose |
| --- | --- |
| `base/namespace.yaml` | `tailscale` namespace (operator + its `ts-*` proxy pods) |
| `base/operator-oauth.yaml` | ExternalSecret (via `ClusterSecretStore` `onepassword`) producing Secret `operator-oauth` |
| `values.yaml` | pinned helm values for the operator chart: operator and proxy image digests, operator resources, default proxy tag and ProxyClass |
| `proxyclass.yaml` | ProxyClasses `homelab` (default) and `homelab-console` (Console only). Applied after helm, which installs the CRD |

## Install the operator

Prerequisite: External Secrets Operator is running and `ClusterSecretStore` `onepassword` (in `clusters/home`) is Ready.

```sh
kubectl apply -k deploy/tailscale/base # namespace + ExternalSecret -> Secret operator-oauth
helm repo add tailscale https://pkgs.tailscale.com/helmcharts
helm upgrade --install tailscale-operator tailscale/tailscale-operator \
  --version 1.104.7 \
  -n tailscale --create-namespace \
  -f deploy/tailscale/values.yaml
kubectl apply -f deploy/tailscale/proxyclass.yaml
```

- OAuth values are never passed to helm. With `oauth.clientId`/`clientSecret` empty, the chart mounts the pre-created Secret `operator-oauth` at `/oauth`.
- `proxyConfig.defaultTags` sets the operator's `PROXY_TAGS` to `tag:k8s-operator`. Do not set `PROXY_TAGS` via `operatorConfig.extraEnv` — it duplicates the env entry and the release fails.
- `proxyConfig.defaultProxyClass: homelab` applies to proxies unless their parent selects a different class. The operator creates no proxy until its class exists, so apply `proxyclass.yaml` right after the helm install.
- The Console Ingress selects `homelab-console`, which keeps the default resource bounds but schedules the proxy StatefulSet on the k3s server. A StatefulSet pod can stay Terminating after a worker disappears, blocking its replacement; keeping the proxy off workers avoids that delay. The Console Deployment can still run on either node and uses 30-second node failure tolerations. On an existing cluster, apply `proxyclass.yaml` before applying the updated Console Ingress. The deployer updates the Console Deployment but does not apply the ProxyClass or Ingress.
- The chart creates the `tailscale` IngressClass by default.
- `values.yaml` pins the operator and proxy images by digest to the chart's appVersion. Bump the tags and digests with `--version`, then re-run the `helm upgrade`.

1Password item: vault `homelab`, item `tailscale-operator-oauth`, fields `client_id` and `client_secret`. Scopes: Devices/Core + Auth Keys read-or-modify, Routes read. The OAuth client must be created **with** `tag:k8s-operator` (it cannot be added later).

Tailnet policy: `tagOwners` must own `tag:k8s-operator`, ACLs must let tailnet users reach devices with that tag, and MagicDNS + HTTPS certificates must be enabled.

Rotating the credential: create a new OAuth client with the same tag and scopes, update the 1Password fields, then `kubectl -n tailscale annotate externalsecret operator-oauth external-secrets.io/force-sync="$(date +%s)" --overwrite` and `kubectl -n tailscale rollout restart deploy/operator`. Existing proxies are keyed by hostname and keep working; delete the old client once `node tools/host-ops/src/rebuild-check-main.ts` passes.

## How exposure works

Every UI is a Tailscale Ingress in front of a ClusterIP Service: console (read-only Machines view), t3code-0, work-t3code-0, grafana, headlamp, cloudbeaver and knowledge. The Ingress proxy terminates HTTPS with a tailnet cert and forwards (websockets included) to the Service, so pod restarts need no proxy changes. Ingress proxies run in userspace and are unprivileged. The tailnet hostname is `spec.tls[0].hosts[0]`.

```yaml
apiVersion: networking.k8s.io/v1
kind: Ingress
metadata:
  name: my-app
  annotations:
    tailscale.com/tags: tag:k8s-operator # required by our OAuth client
spec:
  ingressClassName: tailscale
  defaultBackend:
    service:
      name: my-app # ClusterIP Service (not headless)
      port:
        number: 80
  tls:
    - hosts: [my-app] # -> https://my-app.<tailnet>.ts.net
```

Don't use `type: LoadBalancer` with `loadBalancerClass: tailscale`. Its proxy needs privileged containers (a `sysctler` init container plus a privileged `tailscale` container), which the namespace's baseline Pod Security rejects, and the Service allocates NodePorts. The executor Service is the one left; move it to an Ingress before deploying it.

`scripts/verify.sh` fails if a tailscale Ingress lacks the tags annotation or a TLS host, or a tailscale LoadBalancer Service lacks the hostname or tags annotation. `node tools/host-ops/src/rebuild-check-main.ts` checks the same on the live cluster and curls each Ingress over HTTPS.

Moving an existing hostname from a LoadBalancer Service to an Ingress: switch the Service to ClusterIP first and wait for its `ts-<name>-*` proxy to disappear (the operator deletes the old device), then create the Ingress. Otherwise the new device registers as `<name>-1`.

Proxy pods carry `tailscale.com/parent-resource=<name>` and `tailscale.com/parent-resource-type=ingress|svc`. App NetworkPolicies admit them by namespace (`kubernetes.io/metadata.name: tailscale`).

Not done: per-UI tags and a ProxyGroup. Per-UI tags need `tagOwners` entries for each tag in the tailnet policy first; the policy is not in this repo. A ProxyGroup of type `ingress` would share one proxy set across all UIs (about 8 × 35Mi today), but it serves them as Tailscale Services, which need their own tailnet-policy approval.

## Tailnet DNS suffix

The suffix (e.g. `tailabc1234.ts.net`) is never committed — `scripts/verify.sh` rejects real `*.ts.net` names. The Console reads it from its own Ingress status unless `PANEL_TAILNET_NAME` is set; no runtime ConfigMap is needed for the landing page. Read the full hostname with `kubectl get ingress Console -n agents -o jsonpath='{.status.loadBalancer.ingress[0].hostname}'`, or set `TAILNET_NAME` in the shell.

The optional, undeployed Executor reads the suffix from ConfigMap `agents/tailnet-env` key `tailnet-name`. Before deploying it, create that runtime config (never commit the value): `kubectl -n agents create configmap tailnet-env --from-literal=tailnet-name=<tailnet>.ts.net`.

## Reserve a private destination for Photos

The [rendered manifest check](../../scripts/ci/verify-checks.ts) reserves the hostname `photos` and tag `tag:photos` for one dedicated Tailscale Ingress named `photos` in namespace `photos`. Its sole backend is `immich-server` on port 2283. No shared proxy, second route, operator tag or Funnel annotation is permitted on that ingress. The check rejects any other ingress in the Photos namespace and requires unannotated internal Services there. The [two-stage private proxy trial](../photos/README.md#private-proxy-trial) stays out of the home deployment. The check does not provision the proxy or change tailnet access.

Before enabling the proxy, review [operator tag ownership](https://tailscale.com/docs/kubernetes-operator/reference/tags) against the installed version and #492. Restrict who can change the ingress, backend Service and its endpoints. Verify the actual proxy identity after provisioning. Keep the default operator tag on existing services.

Merge the following fields into the private tailnet policy only after reviewing existing access. Replace the example identity privately. Preserve existing owners and administrator access. Grants are additive. Remove any broader access for the pilot user, including wildcard rules, overlapping groups, subnet routes and SSH permissions. The deny entries below are [policy tests](https://tailscale.com/docs/reference/syntax/policy-file), not enforcement rules.

```json
{
  "tagOwners": { "tag:photos": ["tag:k8s-operator"] },
  "groups": { "group:family": ["pilot@example.com"] },
  "grants": [
    { "src": ["group:family"], "dst": ["tag:photos"], "ip": ["tcp:443"] }
  ],
  "tests": [
    {
      "src": "pilot@example.com",
      "proto": "tcp",
      "accept": ["tag:photos:443"],
      "deny": [
        "tag:photos:22",
        "tag:photos:80",
        "tag:photos:2283",
        "tag:k8s-operator:443"
      ]
    }
  ]
}
```

Add tests for actual node, work and admin destinations privately. Verify family denial and owner access using the [pilot matrix](../../docs/family-cloud-plan.md#3-establish-the-family-boundary) over cellular before inviting relatives. If any test fails, withhold access and check grants and active sessions again. Removing the narrow grant alone cannot revoke another grant.
