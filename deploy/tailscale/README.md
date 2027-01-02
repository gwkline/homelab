# Tailscale

The [Tailscale Kubernetes operator](https://tailscale.com/kb/1236/kubernetes-operator) puts cluster services on the tailnet. Tailnet identity is the auth layer for every UI here.

## What's here

| File | Purpose |
| --- | --- |
| `base/namespace.yaml` | dedicated `tailscale` namespace for the operator and proxy pods |
| `base/operator-oauth.yaml` | ExternalSecret (via `ClusterSecretStore` `onepassword`) producing Secret `operator-oauth` |
| `values.yaml` | pinned helm values for the operator chart: operator and proxy image digests, operator resources, default proxy tag and ProxyClass |
| `proxyclass.yaml` | default (`homelab`), pinned core standalone (`homelab-core-standalone`), and optional HA (`homelab-ingress`) classes |
| `proxygroup.yaml` | opt-in shared ingress replicas; not applied by standalone bootstrap |
| `Corefile` | optional restricted DNS resolver for internal aliases |

## Install the operator

Prerequisites: External Secrets Operator is running, `ClusterSecretStore` `onepassword` (in `clusters/home`) is Ready, and the existing operator OAuth credential can provision `tag:k8s-operator` devices. Keep MagicDNS and HTTPS certificates enabled and verify access to operator-tagged devices is limited to the intended clients. Standalone does not need Tailscale Services scopes or a ProxyGroup.

```sh
KUBECONFIG=~/kubeconfig-homelab kubectl apply -k deploy/tailscale/base # namespace + ExternalSecret -> Secret operator-oauth
helm repo add tailscale https://pkgs.tailscale.com/helmcharts
helm upgrade --install tailscale-operator tailscale/tailscale-operator \
  --version 1.104.7 \
  -n tailscale --create-namespace \
  -f deploy/tailscale/values.yaml
KUBECONFIG=~/kubeconfig-homelab kubectl apply -f deploy/tailscale/proxyclass.yaml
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
      "svc:work-t3code-0": ["tag:k8s-proxy"]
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
        "svc:work-t3code-0"
      ],
      "ip": ["tcp:443"]
    }
  ]
}
```

`tag:k8s-proxy` tags the replica devices. The Ingress annotation retains `tag:k8s-operator` as the **Service** tag; the named approval rules do not allow replicas to advertise every service with that tag. If you deploy the optional Executor, add `"svc:executor": ["tag:k8s-proxy"]` to `autoApprovers.services` and grant `tcp:443` to that destination for its intended users. No subnet route auto-approvals are needed.

After replacing OAuth credentials, sync the ExternalSecret (`KUBECONFIG=~/kubeconfig-homelab kubectl -n tailscale annotate externalsecret operator-oauth external-secrets.io/force-sync="$(date +%s)" --overwrite`) and restart `deploy/operator` in `tailscale`. Keep the old credential until service checks pass.

## Stage standalone core ingress

Core routes in the checked-in bases select `homelab-core-standalone`, which puts each operator-managed proxy on `agent-1`. The default `homelab` class and backend scheduling and storage are unchanged. Desktop T3 and Work T3 use the unpinned default proxy class; their backends, the GPU model, Photos, and Docker still depend on desktop. A pinned proxy is not HA, nor are two app replicas on one node.

From an operator workstation at the merged revision, check that the API is reachable, `agent-1` is Ready and schedulable, the operator is Ready, and the installed CRD supports the pinned field. Stop on unexpected results.

```sh
k() { KUBECONFIG="$HOME/kubeconfig-homelab" kubectl --request-timeout=195s "$@"; }
k get nodes -L kubernetes.io/hostname
k -n tailscale rollout status deployment/operator --timeout=180s
k explain proxyclass.spec.statefulSet.pod.nodeSelector --api-version=tailscale.com/v1alpha1
k apply --dry-run=server --validate=strict -f deploy/tailscale/proxyclass.yaml
k diff -f deploy/tailscale/proxyclass.yaml
# Review: diff exit status 1 means differences. Stop on any other error.
k apply -f deploy/tailscale/proxyclass.yaml
k wait --for=condition=ProxyClassReady proxyclass/homelab-core-standalone --timeout=180s
```

The deployer does not apply these classes, Ingresses or the Console NetworkPolicy. Do not apply the whole home overlay for this change. Stage one installed route at a time in order:

| Render argument | Namespace | Ingress | Backend Service |
| --- | --- | --- | --- |
| `executor` | `agents` | `executor` | `executor` |
| `console` | `agents` | `console` | `console-http` |
| `t3code` | `agents` | `t3code-0` | `t3code-0` |
| `work-t3code` | `work` | `work-t3code-0` | `work-t3code-0` |
| `email-classifier` | `email-agent` | `email-classifier` | `email-classifier` |
| `knowledge` | `agents` | `knowledge` | `knowledge-retrieval-http` |

Before deleting any Ingress, save the route's prior desired Ingress and matching Console NetworkPolicy (if applicable) together in one local YAML file from its deployment revision. Set `saved_route_file` to that file and keep it separate from the target render. Note the current assigned hostname privately. Verify backend placement and ready Service endpoints before changing anything. Budget an interruption when switching profiles: the Console policy permits only the selected profile's proxy.

```sh
app=executor ns=agents ingress=executor service=executor
profile=standalone
k -n "$ns" get pods -o wide &&
k -n "$ns" get endpointslices -l "kubernetes.io/service-name=$service" -o yaml &&
k -n "$ns" get networkpolicies &&
k -n "$ns" get ingress "$ingress" --ignore-not-found -o yaml &&
route_file=$(mktemp) &&
node scripts/ci/render-manifests.ts --profile "$profile" "$app" > "$route_file"
```

Stop if any command fails. Review the render for the target proxy annotation, unchanged tags, TLS host and backend, and the matching Console NetworkPolicy (if applicable).

### Retire the old Ingress before changing profiles

Do not preview or apply the target profile in place over the other profile's Ingress. A client-side apply can retain the old annotation if the Ingress has no last-applied configuration.

- **HA to standalone:** Follow [Roll back to standalone ingress](#roll-back-to-standalone-ingress) through deletion and Tailscale Service withdrawal, then return here. When resuming after deletion, still confirm withdrawal before proceeding.
- **Standalone to HA:** After meeting the [HA prerequisites](#opt-in-ha-ingress), delete the standalone Ingress and recreate it from the HA render below. This removes the old `tailscale.com/proxy-class` annotation without ever setting both proxy annotations on one Ingress.

  ```sh
  test -s "$saved_route_file" &&
  k -n "$ns" delete ingress "$ingress" --wait=true --timeout=180s
  ```

  Stop if the saved file check or deletion fails, or if the old standalone proxy device has not been removed from the tailnet. Do not strip finalizers.

For Console, keep the old NetworkPolicy in place until its Ingress and tailnet Service or device have been retired. If the route is new or staying in the same profile, no deletion is needed.

### Preview and apply the target profile

Only after the applicable retirement checks pass, run the server dry run:

```sh
k apply --dry-run=server --validate=strict -f "$route_file" -o yaml
```

Stop if the dry run fails. Then review the diff:

```sh
k diff -f "$route_file"
```

Diff exit 1 means differences; stop on any other nonzero exit or an unexpected diff. For a profile switch, expect a new Ingress with only the target proxy annotation. Tags, TLS host and backend must stay the same. If preview fails after starting retirement, see [Recover an interrupted profile switch](#recover-an-interrupted-profile-switch).

After completing the applicable checks, apply the reviewed render:

```sh
k apply --dry-run=server --validate=strict -f "$route_file" &&
k apply -f "$route_file"
```

If apply fails, stop. An apply can change the Console NetworkPolicy before failing to create the Ingress. Use [Recover an interrupted profile switch](#recover-an-interrupted-profile-switch) rather than restoring just the Ingress.

After a successful apply, remove the temporary file:

```sh
rm -f "$route_file"
```

Check the applied NetworkPolicy and backend endpoints again and confirm the standalone proxy is Ready on `agent-1`:

```sh
selector="tailscale.com/parent-resource=$ingress,tailscale.com/parent-resource-type=ingress,tailscale.com/parent-resource-ns=$ns"
k -n tailscale wait --for=condition=Ready pod -l "$selector" --timeout=180s
k -n tailscale get pods -l "$selector" -o wide
k -n "$ns" get endpointslices -l "kubernetes.io/service-name=$service" -o yaml
host=$(k -n "$ns" get ingress "$ingress" -o jsonpath='{.status.loadBalancer.ingress[0].hostname}')
```

From an authorized tailnet client, resolve that hostname privately and verify HTTPS without bypassing DNS or certificate validation. For Executor, require `curl -fsS --max-time 15 -o /dev/null "https://$host/health"` to succeed. For non-desktop T3 and Work T3, run `curl -fsS --max-time 15 "https://$host/.well-known/t3/environment" | jq -e 'type == "object"' >/dev/null` with `pipefail`; HTML with status 200 is not healthy. For Console, sign in and confirm the Services view shows a live, connected API feed, not just the HTML shell. For other routes, exercise an authenticated, read-only app operation. Stop on unexpected DNS, auth, placement, endpoint or readiness results. An unreachable Kubernetes API leaves the desktop-off check inconclusive.

If a proxy pod is stuck Terminating on desktop, stop. An operator should consider recovering the stuck pod only after confirming the old node is fenced (powered off or isolated and unable to run or reconnect); NotReady does not prove fencing. Do not patch generated StatefulSets, automate eviction, strip finalizers, delete secrets, PVCs, operator identities or backend pods, or rotate `executor-auth`.

### Verify standalone routes with desktop offline

From a surviving, authorized tailnet client with Node.js 24, `kubectl` and the repo dependencies installed, run:

```sh
KUBECONFIG=~/kubeconfig-homelab node tools/failover-drill/src/main.ts desktop-off
```

By default this verifies all six core routes; append route names from the table above to sample only those routes (for example, `desktop-off executor` after migrating Executor). The command lists Nodes, Tailscale Pods, route Ingresses, and backend EndpointSlices. It makes bounded HTTPS requests locally to the assigned MagicDNS names with normal TLS verification and does not follow redirects. Console's `GET /api/tools` requires an authorized Tailscale user recognized by Console; a 403 is not a successful check. The command does not stop or fence desktop, evict pods, write to the cluster, or call a hosted probe.

The JSON result is `healthy` (exit 0) only when `gkline-desktop` is absent or NotReady, `agent-1` is Ready, and each selected route has a Ready proxy on `agent-1`, a ready non-terminating backend endpoint on a Ready node other than desktop, and an expected HTTPS response. The report distinguishes a Terminating or offline proxy on desktop from the absence of a Ready replacement. `not-verified` or `api-error` (exit 1) calls for inspection; `api-unreachable` (exit 3) is inconclusive and does not establish that any route is down. Treat the result as a snapshot, not authorization to remove anything.

## Opt-in HA ingress

Keep standalone unless the installed operator and ProxyGroup CRD support HA and the [policy, approvals and OAuth scopes](#tailnet-policy-for-ha-ingress) have been confirmed. Do not reapply HA to the recovered topology just because the manifests exist.

```sh
k get crd proxygroups.tailscale.com &&
k wait --for=condition=ProxyClassReady proxyclass/homelab-ingress --timeout=180s &&
k apply --dry-run=server --validate=strict -f deploy/tailscale/proxygroup.yaml
```

Stop if any prerequisite fails. Review the diff before applying; exit 1 means differences. Stop on any other nonzero exit or an unexpected diff.

```sh
k diff -f deploy/tailscale/proxygroup.yaml
```

Only apply after those checks and review pass:

```sh
k apply -f deploy/tailscale/proxygroup.yaml &&
k wait --for=condition=ProxyGroupAvailable proxygroup/homelab-ingress --timeout=180s &&
k -n tailscale get pods -l 'tailscale.com/parent-resource=homelab-ingress,tailscale.com/parent-resource-type=proxygroup' -o wide
```

Leave standalone routes untouched if any check fails. Use the one-route render, retirement, preview and apply steps above with `profile=ha`; the rendered Ingress selects only `homelab-ingress`, and Console allows only the group's proxy pods. Use the ProxyGroup selector instead of the standalone Ingress selector and do not require placement on `agent-1`:

```sh
selector='tailscale.com/parent-resource=homelab-ingress,tailscale.com/parent-resource-type=proxygroup'
k -n tailscale wait --for=condition=Ready pod -l "$selector" --timeout=180s
k -n tailscale get pods -l "$selector" -o wide
```

For each route confirm Ready replica hosts, service advertisement and approval in [Services](https://console.tailscale.com/admin/services), backend readiness and authorized HTTPS before proceeding. A shared proxy group does not make any backend HA.

### Roll back one route

For a standalone placement change, server-dry-run, diff and restore only the saved standalone Ingress and matching Console policy. Keep its TLS host, tags and backend. Confirm the original hostname and auth and repeat the placement, readiness and HTTPS checks before moving on.

#### Recover an interrupted profile switch

Check the current Ingress and Console NetworkPolicy before restoring anything. Do not assume a failed apply left both unchanged. If the target Ingress exists, do not overwrite it with the prior profile; retire it using the [profile switch procedure](#retire-the-old-ingress-before-changing-profiles) first.

Do not recreate either Ingress while retirement is pending. Confirm that the retired Ingress is gone and its HA Service has withdrawn or its standalone proxy device has been removed, as applicable. If cleanup stalls, stop and diagnose operator health, OAuth permissions or tailnet cleanup. Do not strip finalizers or remove the ProxyGroup to unblock cleanup.

Once retirement is confirmed, set `saved_route_file` to the saved YAML containing the prior Ingress and its matching Console NetworkPolicy (if applicable). Preview those resources together:

```sh
KUBECONFIG=~/kubeconfig-homelab kubectl --request-timeout=195s apply --dry-run=server --validate=strict -f "$saved_route_file" -o yaml
```

Stop if the dry run fails. Review the diff:

```sh
KUBECONFIG=~/kubeconfig-homelab kubectl --request-timeout=195s diff -f "$saved_route_file"
```

Diff exit 1 means differences. Stop on any other nonzero exit or if the diff does not restore the prior proxy annotation and matching policy. Apply the same file, not the Ingress alone:

```sh
KUBECONFIG=~/kubeconfig-homelab kubectl --request-timeout=195s apply -f "$saved_route_file"
```

If restoration fails, stop and inspect both resources again. After it succeeds, verify proxy readiness, backend endpoints, DNS and authorized HTTPS for the restored route before continuing.

#### Roll back to standalone ingress

Keep the operator, OAuth credential, tailnet policy and group for cleanup. Before deleting, save the prior desired HA Ingress and matching Console NetworkPolicy (if applicable) together from their deployment revision, and set `saved_route_file` to that local YAML file. With `ns` and `ingress` set to the route's namespace and Ingress name, delete only that Ingress **with the HA annotation still present**; removing the annotation first prevents HA finalization.

```sh
test -s "$saved_route_file" &&
KUBECONFIG=~/kubeconfig-homelab kubectl --request-timeout=195s -n "$ns" delete ingress "$ingress" --wait=true --timeout=180s
```

Stop if the saved file check fails. After deletion succeeds, confirm in [Services](https://console.tailscale.com/admin/services) that the corresponding Tailscale Service has withdrawn. Stop and diagnose operator health or OAuth permissions if deletion or withdrawal stalls. Do not strip finalizers or remove the group to unblock cleanup.

Only once the Service has withdrawn, continue at [Preview and apply the target profile](#preview-and-apply-the-target-profile) if you already rendered the standalone route. Otherwise, server-dry-run and apply the intended standalone Ingress and matching NetworkPolicy (if applicable), naming the homelab kubeconfig explicitly as above. Until withdrawal is confirmed, leave the HA NetworkPolicy in place. Recheck DNS and auth for that route before proceeding.

## How exposure works

Standalone uses one proxy device per Ingress; optional HA advertises one Tailscale Service per Ingress through the shared group. The two [CLIProxyAPI hubs](../cliproxyapi/README.md) use their own standalone proxies in either profile. The proxy terminates HTTPS and forwards requests (including WebSockets) to the ClusterIP Service. The first label is `spec.tls[0].hosts[0]`; Kubernetes Ingress status reports the full MagicDNS hostname.

```yaml
apiVersion: networking.k8s.io/v1
kind: Ingress
metadata:
  name: my-app
  annotations:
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

Console's NetworkPolicy requires the `tailscale` namespace and the selected proxy parent labels: `console` / `ingress` / `agents` in standalone or `homelab-ingress` / `proxygroup` in HA.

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
