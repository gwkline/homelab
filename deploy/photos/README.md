# Photos pilot boundary

This base is an offline staging target for [the family pilot](../../docs/family-cloud-plan.md). It stays out of the home cluster and deployer targets. Rendering the base creates no accounts, traffic, storage or credentials. There are no workloads or public or tailnet entry points.

Run the policy contract from the repository root with kubectl, jq and Python 3.9+.

```sh
deploy/photos/tests/boundary.test.sh
```

## Intended traffic

The photos namespace enforces restricted pod security and opts into image verification. The default account disables automatic API token mounting. Keep automatic mounting off in the workload specs too. Restrict who can create pods, services and endpoints here, since a label alone does not authenticate a caller.

- Default deny selects every pod for ingress and egress.
- Only the server may initiate connections to the database and cache pods in this namespace, on TCP 5432 and 6379 respectively. These match the [Immich connection settings](https://docs.immich.app/install/environment-variables/). Only the server gets CoreDNS access, over UDP and TCP 53.
- The server Service on TCP 2283 has no ingress grant. Keep the first administrator registration private. No remote processing endpoint is configured.

[Kubernetes policies](https://kubernetes.io/docs/concepts/services-networking/network-policies/) combine grants. The test checks the entire rendered policy set and the absence of Photos from the home deployment. This does not establish runtime enforcement. DNS queries can leave the cluster through the resolver. Node traffic and privileged administrator access require separate controls.

## Before activation

1. Verify dedicated media mounts and independent recovery storage using the [host checks](../../apps/photos/README.md). Keep the database on a separate local SSD. Test missing mounts and low space on disposable data.
2. Select compatible pinned images, review their admission policy, and stage resource limits and dedicated credentials. The shared 1Password store excludes this namespace. Design a scoped secret source before adding any references and document them in the [inventory](../../docs/secrets-inventory.md).
3. Verify policy enforcement in isolation with disposable workloads. Test both directions of each intended flow. Check that an unrelated pod using the same labels in another namespace cannot reach either backend, that the server cannot contact unrelated workloads or internet services directly, and that no proxy can reach registration.
4. Only after owner setup, test a separate grant for the [dedicated Photos proxy](../tailscale/README.md#reserve-a-private-destination-for-photos). Verify denials, account isolation and restoration before inviting family. Update the offline-only assertion as part of the reviewed activation change.
