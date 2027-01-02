# Tailscale

The [Tailscale Kubernetes operator](https://tailscale.com/kb/1236/kubernetes-operator) puts cluster services on the tailnet. Tailnet identity is the auth layer for every UI here.

## What's here

| File | Purpose |
| --- | --- |
| `base/namespace.yaml` | dedicated `tailscale` namespace for the operator and proxy pods |
| `base/operator-oauth.yaml` | ExternalSecret (via `ClusterSecretStore` `onepassword`) producing Secret `operator-oauth` |
| `values.yaml` | pinned helm values for the operator chart: operator and proxy image digests, operator resources, default proxy tag and ProxyClass |
| `proxyclass.yaml` | resource limits and priority for standalone (`homelab`) and HA (`homelab-ingress`) proxies |
| `proxygroup.yaml` | two shared ingress replicas; apply after Helm installs the CRDs |
| `Corefile` | optional restricted DNS resolver for internal aliases |

## Install the operator

Prerequisites: External Secrets Operator is running, `ClusterSecretStore` `onepassword` (in `clusters/home`) is Ready, and the [tailnet policy and OAuth credential](#tailnet-policy-for-ha-ingress) are ready.

```sh
KUBECONFIG=~/kubeconfig-homelab kubectl apply -k deploy/tailscale/base # namespace + ExternalSecret -> Secret operator-oauth
helm repo add tailscale https://pkgs.tailscale.com/helmcharts
helm upgrade --install tailscale-operator tailscale/tailscale-operator \
  --version 1.104.7 \
  -n tailscale --create-namespace \
  -f deploy/tailscale/values.yaml
KUBECONFIG=~/kubeconfig-homelab kubectl apply -f deploy/tailscale/proxyclass.yaml
KUBECONFIG=~/kubeconfig-homelab kubectl apply -f deploy/tailscale/proxygroup.yaml
KUBECONFIG=~/kubeconfig-homelab kubectl wait --for=condition=ProxyGroupAvailable proxygroup/homelab-ingress --timeout=180s
```

- OAuth values are never passed to helm. With `oauth.clientId`/`clientSecret` empty, the chart mounts the pre-created Secret `operator-oauth` at `/oauth`.
- `proxyConfig.defaultTags` sets the operator's `PROXY_TAGS` to `tag:k8s-operator`. Do not set `PROXY_TAGS` via `operatorConfig.extraEnv` — it duplicates the env entry and the release fails.
- `proxyConfig.defaultProxyClass: homelab` applies to proxies unless their parent selects a different class. The operator creates no proxy until its class exists, so apply `proxyclass.yaml` right after the helm install.
- `homelab-ingress` prefers different nodes by `kubernetes.io/hostname` but can schedule both replicas on one node. One connected proxy can serve traffic; co-locating replicas does not protect against loss of that last node.
- The pinned operator runs ProxyGroup replicas in kernel mode with a privileged `sysctler` init container and a privileged `tailscale` container. The dedicated `tailscale` namespace enforces the privileged Pod Security profile for this reason; restricted audit/warn and the namespace's default-deny ingress policy stay in place. Do not put application pods there or grant app deployers write access to it.
- The chart creates the `tailscale` IngressClass by default.
- `values.yaml` pins the operator and proxy images by digest to the chart's appVersion. Bump the tags and digests with `--version`, then re-run the `helm upgrade`.

## Tailnet policy for HA ingress

In [Trust credentials](https://console.tailscale.com/admin/settings/trust-credentials), use an OAuth client with write access to **General/Services**, **Devices/Core**, and **Keys/Auth Keys**, all with `tag:k8s-operator`. Preserve any existing scopes such as Routes read. Update vault `homelab`, item `tailscale-operator-oauth`, fields `client_id` and `client_secret` if you rotate the client. In [DNS](https://console.tailscale.com/admin/dns) keep MagicDNS and HTTPS certificates enabled.

Merge the following entries into [Access controls](https://console.tailscale.com/admin/acls), not over the existing policy. Keep the existing owners of `tag:k8s-operator`. Replace `group:homelab-users` with the existing principals allowed to use these apps; split this grant by destination if work and personal apps have different audiences. Do not add Photos users or broaden wildcard grants.

```json
{
  "tagOwners": {
    "tag:k8s-proxy": ["tag:k8s-operator"]
  },
  "autoApprovers": {
    "services": {
      "svc:console": ["tag:k8s-proxy"],
      "svc:email-classifier": ["tag:k8s-proxy"],
      "svc:knowledge": ["tag:k8s-proxy"],
      "svc:t3code-0": ["tag:k8s-proxy"],
      "svc:t3code-desktop-0": ["tag:k8s-proxy"],
      "svc:work-t3code-0": ["tag:k8s-proxy"],
      "svc:work-t3code-desktop-0": ["tag:k8s-proxy"]
    }
  },
  "grants": [
    {
      "src": ["group:homelab-users"],
      "dst": [
        "svc:console",
        "svc:email-classifier",
        "svc:knowledge",
        "svc:t3code-0",
        "svc:t3code-desktop-0",
        "svc:work-t3code-0",
        "svc:work-t3code-desktop-0"
      ],
      "ip": ["tcp:443"]
    }
  ]
}
```

`tag:k8s-proxy` tags the replica devices. The Ingress annotation retains `tag:k8s-operator` as the **Service** tag; the named approval rules do not allow replicas to advertise every service with that tag. If you deploy the optional Executor, add `"svc:executor": ["tag:k8s-proxy"]` to `autoApprovers.services` and grant `tcp:443` to that destination for its intended users. No subnet route auto-approvals are needed.

After replacing OAuth credentials, sync the ExternalSecret (`KUBECONFIG=~/kubeconfig-homelab kubectl -n tailscale annotate externalsecret operator-oauth external-secrets.io/force-sync="$(date +%s)" --overwrite`) and restart `deploy/operator` in `tailscale`. Keep the old credential until service checks pass.

## Cut over existing Ingresses

1. Apply the policy and OAuth changes first. Apply `deploy/tailscale/base` to update namespace admission, then apply the ProxyClass and ProxyGroup and wait for availability as above.
2. Apply the changed NetworkPolicy and Ingress resources from the merged manifests (the deployer does not apply them). Apply the Console NetworkPolicy with its Ingress; those changes must happen together. Apply Knowledge separately if installed. Budget a brief interruption while the standalone device is removed and the Service is advertised.
3. In [Services](https://console.tailscale.com/admin/services) check that each service has approved replica hosts. Verify HTTPS using the hostnames from `KUBECONFIG=~/kubeconfig-homelab kubectl get ingress -A` and test a signed-in Console session from a user-owned tailnet device. With two nodes, check `KUBECONFIG=~/kubeconfig-homelab kubectl -n tailscale get pods -l tailscale.com/parent-resource=homelab-ingress -o wide` for placement. On a planned one-node test, verify HTTPS via the remaining replica, then bring the other node back.
4. Keep the old `homelab-console` ProxyClass until verified.

### Roll back to standalone ingress

1. Keep the operator, OAuth credential, tailnet policy, and ProxyGroup in place for cleanup. For each Ingress being rolled back, delete it **with the `tailscale.com/proxy-group` annotation still present** (for example, `KUBECONFIG=~/kubeconfig-homelab kubectl -n agents delete ingress console --wait=true --timeout=180s`). Removing the annotation first prevents the operator from finding the group and running HA finalization.
2. In [Services](https://console.tailscale.com/admin/services), confirm the matching `svc:` Service has been withdrawn before recreating the Ingress. If deletion stalls or the Service remains, diagnose the operator and its OAuth permissions; do not strip finalizers or delete the group to unblock it.
3. Reapply the standalone Ingress from the previous revision, along with the previous Console NetworkPolicy when rolling back Console. Verify that the standalone proxy comes up and HTTPS works. Delete the ProxyGroup only after every HA Ingress referencing it has finalized. Restore the baseline namespace label only after the privileged pods are gone.

## How exposure works

Console and the app Ingresses use the same ProxyGroup in front of their respective ClusterIP Services. The two [CLIProxyAPI hubs](../cliproxyapi/README.md) are the exception: each uses a standalone proxy, so neither depends on the ProxyGroup being installed. Each Ingress in the group creates a distinct Tailscale Service. The proxy terminates HTTPS and forwards requests (including WebSockets). The first label is `spec.tls[0].hosts[0]`; Kubernetes Ingress status reports the full MagicDNS hostname.

```yaml
apiVersion: networking.k8s.io/v1
kind: Ingress
metadata:
  name: my-app
  annotations:
    tailscale.com/proxy-group: homelab-ingress
    tailscale.com/tags: tag:k8s-operator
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

Use an Ingress and ClusterIP backend, not a LoadBalancer or NodePort.

`scripts/verify.sh` fails if a tailscale Ingress lacks the tags annotation or a TLS host, or a tailscale LoadBalancer Service lacks the hostname or tags annotation. `node tools/host-ops/src/rebuild-check-main.ts` checks the same on the live cluster and curls each Ingress over HTTPS.

Moving an existing hostname from a LoadBalancer Service to an Ingress: switch the Service to ClusterIP first and wait for its `ts-<name>-*` proxy to disappear (the operator deletes the old device), then create the Ingress. Otherwise the new device registers as `<name>-1`.

HA proxy pods carry `tailscale.com/parent-resource=homelab-ingress` and `tailscale.com/parent-resource-type=proxygroup`. Console's NetworkPolicy admits pods in the `tailscale` namespace that carry both labels, or Console's own standalone proxy, which serves it while the ProxyGroup is not installed.

## Tailnet DNS suffix

To rename the tailnet suffix, change it in the [Tailscale DNS settings](https://console.tailscale.com/admin/dns). Keep bare names in `spec.tls.hosts`; the operator discovers the suffix from the tailnet. Console's app links use the assigned Ingress status. To read Console's current hostname:

```sh
KUBECONFIG=~/kubeconfig-homelab kubectl -n agents get ingress console -o jsonpath='{.status.loadBalancer.ingress[0].hostname}'
```

Store the canonical suffix in one private file named `tailnet-name` inside a local Kustomize directory (don't commit it). The file contains only the full suffix (e.g. `<tailnet>.ts.net`) **without a trailing newline**. Both CoreDNS and the runtime ConfigMap for the optional Console Photos link and Executor browser origin read that file:

```yaml
apiVersion: kustomize.config.k8s.io/v1beta1
kind: Kustomization
namespace: agents
generatorOptions:
  disableNameSuffixHash: true
configMapGenerator:
  - name: tailnet-env
    files:
      - tailnet-name
```

Apply only that ConfigMap with `KUBECONFIG=~/kubeconfig-homelab kubectl apply -k <private-config-directory>`. Roll out Console and Executor (if deployed) after changing the value; environment variables do not update in existing pods. Without the ConfigMap, Console's owner-only Photos link still derives the suffix from the canonical request hostname. Executor requires the ConfigMap.

### Optional internal DNS

1. Run a dedicated CoreDNS on a tailnet-connected host. Use a host where `dig @100.100.100.100 console.$TAILNET_NAME` resolves after setting the variables below, and where UDP and TCP port 53 on its Tailscale IP are available. This instance serves only the chosen internal suffix; do not replace Kubernetes' cluster resolver.

   ```sh
   DNS_CONFIG_DIR="$HOME/homelab-dns"
   export TAILNET_NAME="$(cat "$DNS_CONFIG_DIR/tailnet-name")"
   export INTERNAL_DOMAIN=home.arpa
   export DNS_LISTEN_IP='<CoreDNS-host-tailnet-IP>'
   coredns -conf deploy/tailscale/Corefile
   ```

2. In [Tailscale DNS](https://console.tailscale.com/admin/dns), add `DNS_LISTEN_IP` as a restricted nameserver for `INTERNAL_DOMAIN`. Grant only the intended clients UDP **and** TCP port 53 to that DNS host; keep the HTTPS service grants above. On a client that accepts Tailscale DNS, verify `dig @<CoreDNS-host-tailnet-IP> console.home.arpa` and `getent hosts console.home.arpa` return the Console service VIP. Change the restricted nameserver entry when you change `INTERNAL_DOMAIN`, and restart CoreDNS after changing either suffix.
3. DNS aliases do not change SNI, HTTP Host or TLS certificates. Use the canonical `https://console.<tailnet>.ts.net` URL for Console and the equivalent canonical name for each app. To use a custom name in a browser, provide a separately managed HTTPS redirect with a certificate trusted for that name; do not disable TLS verification or put the custom suffix in the Tailscale Ingress. The custom DNS zone does not publish applications or grant access to them.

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
