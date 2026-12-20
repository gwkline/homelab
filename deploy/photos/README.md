# Photos pilot boundary

This base is an offline staging target for [the family pilot](../../docs/family-cloud-plan.md). It stays out of the home cluster and deployer targets. Rendering the base creates no accounts, traffic, storage or credentials. The three Deployments have zero replicas. No public or tailnet entry points exist.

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

## Console access

The Console refuses current, previous and streaming container logs for the entire `photos` namespace before looking up a pod. Infrastructure metadata, including pod names and event reasons, remains visible to operators. Before starting even a disposable pilot, apply and [verify the Console log permissions](../../docs/console-pod-logs.md). Keep family accounts out of the Console.

Apply the reviewed Loki base separately and confirm Alloy has rolled out with the Photos exclusion. Alloy retains cluster-wide log credentials but drops Photos targets before collection. Use a synthetic marker from a disposable Photos pod and a control in an ordinary namespace to confirm only the control reaches Loki. Review other privileged log readers separately before importing family data.

## Staged runtime

Use the [Immich v4.0.0 release](https://github.com/immich-app/immich/releases/tag/v4.0.0) for a new disposable pilot only. The [rootless example](https://github.com/immich-app/immich/releases/download/v4.0.0/docker-compose.rootless.yml) supplies the user ID, PostgreSQL 19 with VectorChord 1.5.0 and Valkey 9 pairing. Image references pin registry index digests. The homelab signature policy covers first-party images only. Recheck upstream provenance, supported architectures and advisories before activation. Review major upgrades separately from any data migration.

The PostgreSQL image declares PGDATA under `/var/lib/postgresql/19/docker`. Mount its parent `/var/lib/postgresql` on the dedicated SSD claim so the actual database is persistent. Do not use a network share. Reserve at least [the documented database memory](https://docs.immich.app/install/requirements/). Use an independent persistent queue and a bounded server cache. Keep media on the verified dedicated filesystem. No PVCs are created by this base, so no claim can fall back to the default local-path provisioner.

The server has no database bootstrap credential. Before its first start, provision the application role as database owner and prepare required extensions with the separate database administrator. Verify migrations with this role on the disposable instance. Configure the Valkey ACL for its default user with the matching password hash and no unauthenticated access. Verify that unauthenticated connections fail. Secrets and claims are intentionally absent.

The server settings disable machine learning, maps, reverse geocoding and version checks during isolation. Verify the effective settings on first boot. No ingress is configured. This alone cannot prevent users from creating bearer links within a reachable instance. Block creation and redemption and test both before granting family access. TCP readiness only checks for an open port. Test sign-in, uploads and database persistence across a restart separately.

## Before activation

1. Verify dedicated media mounts and independent recovery storage using the [host checks](../../apps/photos/README.md). Keep the database on a separate local SSD. Test missing mounts and low space on disposable data.
2. Verify the pinned release and measured resource limits, then provision dedicated credentials. The shared 1Password store excludes this namespace. Use a scoped secret source for the planned references in the [inventory](../../docs/secrets-inventory.md).
3. Verify policy enforcement in isolation with disposable workloads. Test both directions of each intended flow. Check that an unrelated pod using the same labels in another namespace cannot reach either backend, that the server cannot contact unrelated workloads or internet services directly, and that no proxy can reach registration.
4. Only after owner setup, test a separate grant for the [dedicated Photos proxy](../tailscale/README.md#reserve-a-private-destination-for-photos). Verify denials, account isolation and restoration before inviting family. Update the offline-only assertion as part of the reviewed activation change.
