# Verified remote Kubernetes API access

Use the floating LAN VIP when the off-LAN laptop has an approved, reliable private route to that VIP that does not disappear with the VIP holder. Check that the VIP is in the serving certificate SAN on every eligible server. If the LAN route is absent or can disappear with a single server, approve multiple direct tailnet endpoints on different voting servers. A single tailnet name, even with a matching SAN, still points to one box. Neither option restores lost etcd quorum.

## Private prerequisites

- From the operator's device, confirm private DNS or literal IP reachability to each intended server and TCP 6443 through approved tailnet or LAN routing and access policy. Don't expose or forward public 6443. The tool requires direct connections, not an HTTP proxy.
- Confirm the exact name or IP for each URL is in that server's API certificate SANs. Compare the certificate with the intended entries in `/etc/rancher/k3s/config.yaml.d/10-tailnet.yaml` on each server. An IP SAN and a DNS SAN are not interchangeable.
- Prepare a protected, dedicated kubeconfig with an explicitly named homelab context (not `default`), the homelab-specific CA, and its static client certificate/key or bearer token. Scope permissions to `GET /readyz` and `get` on the `kube-system` namespace for smoke checks. Relative CA, certificate and key paths are relative to the selected kubeconfig. Don't use plugins, proxies, TLS name overrides, or insecure settings.
- Through an independently trusted homelab connection, record the `kube-system` namespace's `metadata.uid` and SHA-256 of the exact CA PEM bytes (base64-decoded for embedded CA data, or the raw referenced file). Use a CA dedicated to this cluster: the CA pin identifies the trusted cluster for TLS before the authenticated HTTP reads; checking the namespace UID confirms the API identity after authentication. Don't derive pins from the candidate you're trying to verify.

Keep the allowlist outside git, readable only by the operator. The entries below are placeholders; use only explicitly approved private destinations, in preference order. Use YAML or JSON:

```yaml
context: homelab
clusterIdentity: "<trusted kube-system namespace UID>"
caSha256: "<64 hexadecimal digits>"
endpoints:
  - url: "https://<routed-vip>:6443"
    kind: lan-vip
  - url: "https://<voting-server-tailnet-name>:6443"
    kind: tailnet-peer
    label: "<optional operator label>"
```

Remove entries you cannot privately reach by design, and add independently reachable server peers where you need redundancy. More than one healthy URL is not proof that they reach different servers.

## Opt in

From a checkout with workspace dependencies and Node 24 installed:

```sh
node tools/host-ops/src/api-endpoint-main.ts smoke \
  --kubeconfig "$HOME/kubeconfig-homelab" --context homelab \
  --allowlist "$HOME/homelab-api-endpoints.yaml" --timeout-ms 3000
```

The `api-endpoint` bin runs the same command. `smoke` is the default mode. It first checks `GET /api/v1/namespaces/kube-system` over verified TLS, then checks `GET /readyz` only after the UID matches. The checks share one time budget per endpoint. Add `--json` for machine-readable probe results; input errors still go to stderr. Raw response bodies and credential material are not reported.

- `ok`: at least two endpoints passed, or the only configured endpoint passed. One configured endpoint passing says nothing about redundancy.
- `single-server-degraded`: exactly one of multiple endpoints passed; only that address is verified. This is not a count of live etcd members.
- `all-down`: no address passed. Check the reported stale DNS, timeouts, reachability, or readiness.
- `auth-error`, `trust-error`, `wrong-cluster`: stop and investigate. A permission, TLS/SAN, redirect, invalid identity response, or UID mismatch prevents selection even if an earlier address passed.

On success the tool prints an optional read-only `kubectl --kubeconfig … --context … --server=… get --raw=/readyz` command. Run it only for that invocation and ensure the address bypasses any environment proxy. The tool doesn't run kubectl, rewrite the config, or install anything in the cluster. To roll back, stop using the command and discard the optional local allowlist. **Never automatically replay a mutation after a timeout.** Verify its outcome through a trusted endpoint before deciding whether any manual action is needed.

## Break glass and prove failover

1. Use a known-good private path to a server: pre-tested tailnet SSH to a separately approved peer, a trusted LAN path, or the host's physical console. Keep this path and protected recovery materials available independently of Console, cluster DNS, and the operator pod.
2. Check host identity, API readiness and etcd quorum locally using the [server runbook](runbook-server-cluster.md#verify-ha). If no verified API endpoint is available, stop remote API attempts rather than substituting another context or weakening TLS.
3. For missing SANs, confirm the intended host and its drop-in, then schedule the approved certificate/bootstrap repair per the [server runbook](runbook-server-cluster.md#4-kubectl-from-the-laptop). For an expected CA or identity change (for example, after a rebuild), obtain the new kubeconfig and both pins through that independent trusted path and review the changes before replacing any local files. An unexpected trust or identity change is not a recovery signal.
4. Before claiming remote HA, baseline the read-only smoke and selected kubectl command from an off-LAN laptop, then repeat with one eligible server unavailable in a separately approved drill and the surviving quorum intact. Verify that the VIP remains usable or another verified peer is selected; record which path worked and the outage interval privately. Restore the server and verify baseline health again before another disruption. A repository test or merge does not establish live HA.
