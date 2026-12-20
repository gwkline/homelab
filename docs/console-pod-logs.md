# Console Pod logs

Console opens a Pod log stream only after a user opens the Logs section. Its authenticated same-origin WebSocket endpoint `/rpc/pod-logs` is separate from the eager collection RPC group and is loaded with the lazy Pod route. The request is limited to the Pod's observed namespace and name, Pod UID, container name, restart count, current or previous mode, follow flag, and a fixed tail size. The server checks the identity against the shared Pod watch before opening `pods/log` and stops when the Pod UID or selected container restart count changes. The stream is scoped to its RPC subscriber, limited to three concurrent requests, 200 lines, 512 KiB, and five minutes.

The Kubernetes response is decoded and redacted in the server before the RPC projection can reach the browser. Lines containing credential markers, authorization values, bearer tokens, URLs, JWT-shaped values, common cloud access keys, or private-key headers are replaced as a whole. HTTP chunks are joined before line redaction, so a marker split across transport chunks is still checked. Rendered text uses ordinary text nodes. Search and selected options stay in the ephemeral page model; Console does not put log text in the URL, browser storage, errors, telemetry, or screenshots. Closing the page scope cancels its stream.

This is a conservative filter, not a complete secret detector. Application logs can contain credentials in formats the marker list does not recognize, and a previously safe line may become sensitive when combined with other context. Treat access to `pods/log` as access to potentially sensitive application data. Review the redaction rules and the applications' logging practices before enabling the permission. No live logs or cluster permissions were inspected for this change.

The Console reader has cluster-wide list and watch access to infrastructure metadata. Separate RoleBindings grant `get` on `pods/log` only in `agents` and `sandbox`. New namespaces have no log grant by default. The server also rejects `photos` before pod lookup, even during rollout.

Apply the reviewed [Console RBAC](../deploy/console/base/rbac.yaml) separately. Verify the effective grant with the owner kubeconfig. Expect yes for agents and sandbox, then no for photos and cluster-wide access.

```sh
for ns in agents sandbox photos; do
  KUBECONFIG=~/kubeconfig-homelab kubectl auth can-i get pods --subresource=log -n "$ns" --as=system:serviceaccount:agents:console
done
KUBECONFIG=~/kubeconfig-homelab kubectl auth can-i get pods --subresource=log --all-namespaces --as=system:serviceaccount:agents:console
```

A denial prints `no` and exits 1. Treat errors or missing output as inconclusive.
