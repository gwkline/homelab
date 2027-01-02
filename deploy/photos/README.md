# Photos pilot boundary

This base is an offline staging target for [the family pilot](../../docs/family-cloud-plan.md). It stays out of the home cluster and deployer targets. Rendering the base creates no accounts, traffic, storage or credentials. The three Deployments have zero replicas and both backup CronJobs are suspended. No public or tailnet entry points exist.

Run the base, home, Console report trial and Tailnet boundary fixtures from the repository root with kubectl and Node.js 24.

```sh
bun install --frozen-lockfile
node_modules/.bin/vitest run --root deploy/photos --exclude '**/link-policy.test.ts'
```

## Intended traffic

The photos namespace enforces restricted pod security and opts into image verification. The default account disables automatic API token mounting. Keep automatic mounting off in the workload specs too. Restrict who can create pods, services and endpoints here, since a label alone does not authenticate a caller.

- Default deny selects every pod for ingress and egress.
- The server may initiate connections to the database and cache pods in this namespace, on TCP 5432 and 6379 respectively. These match the [Immich connection settings](https://docs.immich.app/install/environment-variables/). It also gets CoreDNS access over UDP and TCP 53.
- The backup pod can reach the database on TCP 5432. Both backup and restore drill pods may reach CoreDNS and public HTTPS for B2. The drill has no access to the live workloads.
- The server Service on TCP 2283 has no ingress grant. Keep the first administrator registration private. No remote processing endpoint is configured.

[Kubernetes policies](https://kubernetes.io/docs/concepts/services-networking/network-policies/) combine grants. The test checks the entire rendered policy set and the absence of Photos from the home deployment. This does not establish runtime enforcement. DNS queries can leave the cluster through the resolver. Node traffic and privileged administrator access require separate controls.

## Recover the server's database path

Without `server-to-db`, default deny blocks the server from PostgreSQL while the database still reports Ready, because readiness probes do not come from the server pod. The [preflight](../../apps/photos/src/network-preflight.ts) tells a missing policy from a wrong one. It compares two saved files and never contacts the cluster. These steps are for an operator. Never apply the whole base to recover: it sets every Deployment to zero replicas.

Run each block from the repository root, in one shell, after `bun install --frozen-lockfile` with Node.js 24.

### 1. Compare the live objects with the rendered base

```sh
umask 077
work=$(mktemp -d)
kubectl kustomize deploy/photos/base >"$work/photos.yaml"
KUBECONFIG=~/kubeconfig-homelab kubectl -n photos get networkpolicy,deployment -o json >"$work/live.json"
node apps/photos/src/network-preflight.ts check "$work/photos.yaml" "$work/live.json"
```

`server_to_db` is `ok`, `missing` or `incorrect`. `dependency_policies` reports the same for the four policies on the server's path, and `workloads` compares desired and Ready replicas. `connectivity` is always `not_checked`. Exit 0 means those policies match and all three workloads are Ready, exit 1 needs review and exit 2 means a file could not be used. A failed `kubectl` command is not a missing policy.

Record everything under `other_gaps` separately. This procedure does not apply those policies.

### 2. Rule out a deliberate hold

Look for an intentional isolation or maintenance hold in the owner's notes and on the objects, and ask the owner if unsure:

```sh
KUBECONFIG=~/kubeconfig-homelab kubectl get namespace photos -o yaml
KUBECONFIG=~/kubeconfig-homelab kubectl -n photos get deployment,networkpolicy -o yaml
```

Stop if there is a hold, any Deployment is set to zero replicas, or `default-deny` is not `ok`. Stop if an `unexpected` policy grants wider access to the database. A missing or wrong `server-dependencies` or `server-to-cache` is a separate gap: this procedure does not repair it, and the server may stay unready until it is resolved.

### 3. Diff and server-dry-run one policy

```sh
node apps/photos/src/network-preflight.ts server-to-db "$work/photos.yaml" >"$work/server-to-db.json"
KUBECONFIG=~/kubeconfig-homelab kubectl diff -f "$work/server-to-db.json"
KUBECONFIG=~/kubeconfig-homelab kubectl apply --dry-run=server -f "$work/server-to-db.json"
```

`kubectl diff` exits 1 when there is a difference. The only object must be `photos/server-to-db`, and its result must select `app: immich-db` and allow only `app: immich-server` pods from the same namespace on TCP 5432. Stop if the result would keep any other selector, peer or port.

`apply` keeps fields it never set, such as a selector label added by hand to an `incorrect` policy. In that case `kubectl replace --dry-run=server -f` with the same file previews an exact replacement, and step 4 uses `replace` instead of `apply`.

### 4. Reconcile after authorization

Only once the owner authorizes this change:

```sh
KUBECONFIG=~/kubeconfig-homelab kubectl apply -f "$work/server-to-db.json"
```

Do not restart or scale anything. The server's own retries pick up the path.

### 5. Verify the server and the boundary

```sh
KUBECONFIG=~/kubeconfig-homelab kubectl -n photos wait --for=condition=Available deployment/immich-server --timeout=10m
KUBECONFIG=~/kubeconfig-homelab kubectl -n photos exec deployment/immich-server -c immich-server -- node -e 'require("node:net").connect({ host: "immich-db", port: 5432, timeout: 5000 }).on("connect", () => { console.log("connected"); process.exit(0); }).on("timeout", () => process.exit(1)).on("error", () => process.exit(1))'
KUBECONFIG=~/kubeconfig-homelab kubectl -n photos exec deployment/immich-server -c immich-server -- curl -fsS --max-time 5 http://127.0.0.1:2283/api/server/ping
KUBECONFIG=~/kubeconfig-homelab kubectl -n photos get networkpolicy,deployment -o json >"$work/live.json"
node apps/photos/src/network-preflight.ts check "$work/photos.yaml" "$work/live.json"
```

Then confirm that an unrelated client is still denied. This starts a temporary pod outside `photos` that carries the server's label. It must resolve the database name and reach the Kubernetes API, so that a refused database connection means something:

```sh
image=$(KUBECONFIG=~/kubeconfig-homelab kubectl -n photos get deployment immich-cache -o 'jsonpath={.spec.template.spec.containers[0].image}')
KUBECONFIG=~/kubeconfig-homelab kubectl -n default run photos-denial-probe --rm -i --restart=Never --labels=app=immich-server --image="$image" \
  --override-type=strategic --overrides='{"spec":{"automountServiceAccountToken":false,"securityContext":{"runAsNonRoot":true,"runAsUser":1000,"runAsGroup":1000,"seccompProfile":{"type":"RuntimeDefault"}},"containers":[{"name":"photos-denial-probe","securityContext":{"allowPrivilegeEscalation":false,"capabilities":{"drop":["ALL"]}}}]}}' \
  --command -- bash -c 'getent hosts immich-db.photos.svc.cluster.local && timeout 5 bash -c "</dev/tcp/kubernetes.default.svc/443" || exit 2; if timeout 5 bash -c "</dev/tcp/immich-db.photos.svc.cluster.local/5432"; then echo reached; exit 1; fi; echo denied'
```

Only `denied` with exit 0 passes. On `reached`, close access to Photos and review every policy that selects the database. Exit 2 proves nothing. A stopped PostgreSQL also refuses connections, so `denied` counts only if the `connected` command above still succeeds after the probe. Afterwards run `rm -r "$work"`.

## Test invitation-only sharing

The [Immich sharing guide](https://docs.immich.app/features/sharing/) distinguishes local album invitations from public links. In the pinned v4.0.0 source, [link creation](https://github.com/immich-app/immich/blob/v4.0.0/server/src/repositories/shared-link.repository.ts) inserts into `shared_link`. [Album membership](https://github.com/immich-app/immich/blob/v4.0.0/server/src/schema/tables/album-user.table.ts) uses `album_user`. The [authentication service](https://github.com/immich-app/immich/blob/v4.0.0/server/src/services/auth.service.ts) looks up existing links. Blocking new inserts alone leaves previously issued links in place.

On pull requests that change `deploy/photos`, the Photos TypeScript sources or their dependency inputs, CI runs `node deploy/photos/tests/runtime.ts` on a disposable Docker host with Node.js 24, the pinned Bun (to bundle the sharing check) and only the Photos workspace's production dependencies. It uses the pinned images, an internal network, generated accounts and four synthetic cards from the pilot tool. A tiny geodata fixture replaces the bundled world data only in the smoke containers, so Immich still initializes the real metadata worker and generates previews. It creates and deletes a control link, stops the server, applies the SQL and retries after restart. Two non-admin accounts contribute same-named originals. CI compares downloaded bytes, checks private card denials in both directions, verifies the removed member loses access to the other member’s shared original and checks that an individual link request also fails. The link table must stay empty.

CI stops the server with the album shared, saves a PostgreSQL archive and the media volume, then removes all three containers and their volumes. A fresh stack uses the same pinned images, configuration and ephemeral credentials, with an empty queue. The test checks the restored link restriction before startup, signs in again, checks the original asset and album IDs, compares downloads and verifies revocation. It checks the restored state before any new upload and never reapplies the SQL. Before and after recovery, both accounts search for the same private filename. Each must find only its own card. The owner must be able to fetch a generated preview before the other account’s denial counts. The test also compares shared previews and checks that the removed member loses preview access.

CI retries an identical upload before the snapshot and after the recovery checks. Each retry must return the original photo ID. After revocation, the former guest imports a saved copy of a previously shared picture. That copy must have its own ID, even though its bytes match the other account’s photo and its filename matches a different picture in the guest’s library. Renaming and retrying must return the guest’s copy. Both accounts must still be denied access to each other’s copies.

The [lost-device drill](../../docs/photos-pilot.md#3-rehearse-loss-before-inviting-a-relative) uses two independent logins after restore. Both must retrieve the same private original and preview. After signing out other sessions, the earlier login must receive HTTP 401 for both requests while the replacement still works. No pre-backup device token is saved or replayed. Independent backup storage, credential recovery, device uploads, cached copies and network revocation still need the isolated pilot.

The SQL in this directory is an **optional pilot experiment** for a disposable, isolated database after migrations. It changes a [PostgreSQL table privilege](https://www.postgresql.org/docs/current/ddl-priv.html). It is outside the deployment and does not hide sharing controls in Immich. Creating a public link may return an application error. The database owner can grant itself permission again. A migration or restore may also undo the change.

1. Keep the proxy disconnected. On the isolated instance, confirm normal invited album sharing. Use only synthetic cards. Remove any test links through Immich and stop all writers. Keep a private recovery point.
2. From a trusted operator session already configured for the disposable `immich` database and non-superuser `immich_app` role, run the following from the repository root. Do not pass credentials on the command line. The first script requires an empty link table and revokes only the application role's insert privilege. A remaining effective grant causes rollback. The second script is a read-only check.

```sh
psql -X -f deploy/photos/sql/disable-links.sql
psql -X -f deploy/photos/sql/check-links.sql
```

3. Restart the isolated instance and rerun the read-only check. Confirm attempts to create both album and individual public links fail. Confirm a previously revoked link cannot return a preview or original from a fresh session. Use the [two-account drill](../../docs/photos-pilot.md) to test private assets and invited contributions. Check application and database logging for accidental disclosure using only synthetic inputs. Stop on any discrepancy.
4. Repeat after every upgrade, restart and restore before allowing traffic. If the schema or behavior changes, keep access closed and reassess the control. To abandon the experiment, discard the disposable database or restore its isolated pre-test snapshot. Do not expose a restored copy until the checks pass.

After `bun install --frozen-lockfile`, run `node --test deploy/photos/tests/link-policy.test.ts` as a non-root user with PostgreSQL server tools to exercise the SQL against disposable tables. The test skips when the tools are unavailable. It tests permission behavior only; it does not run Immich or verify the deployed schema.

## Private proxy trial

The [Photos ingress](tailnet.yaml) and [backend access rule](proxy-access.yaml) are separate, inactive manifests. Neither is part of the base or home deployment. Never apply this directory as a group. The ingress routes directly to Immich. It does not disable Immich public links or restrict registration.

1. Complete owner registration in isolation. Confirm that new administrator registration, public link creation and redemption are unavailable. Keep all family grants off during bootstrap. Use disposable accounts and media throughout the trial.
2. Review [the operator upgrade issue](https://github.com/gwkline/homelab/issues/492) before relying on tag reconciliation. Record the installed version, active proxy tags, effective grants and rollback plan privately. The repository cannot establish the current operator state. Verify only the owner can reach the reserved destination and no legacy wildcard grants include it.
3. In a reviewed trial, stage the ingress alone with default deny still in place. Confirm the proxy has exactly `tag:photos`, the expected hostname and the three parent labels in the backend rule. Confirm the backend is still unreachable from that proxy. Stop if a grant already allows traffic or the operator assigns a shared tag. Do not loosen the selector to compensate.
4. Only after these checks, stage the backend rule for the dedicated proxy. Verify owner HTTPS and denial from unrelated proxies. Test [the family matrix](../../docs/family-cloud-plan.md#3-establish-the-family-boundary) with a disposable identity over cellular, including a repeat after revocation. Confirm the absence of public access and Funnel. Enable the Console link only after the HTTPS destination is verified.
5. To withdraw access, revoke application sessions and network grants, remove the backend rule and retire the ingress through the reviewed deployment process. Confirm both the previously signed-in client and a new connection fail. Check for other grants and remaining proxy devices. Keep originals and recovery copies intact.

## Console access

The Console refuses current, previous and streaming container logs for the entire `photos` namespace before looking up a pod. Infrastructure metadata, including pod names and event reasons, remains visible to operators. Before starting even a disposable pilot, apply and [verify the Console log permissions](../../docs/console-pod-logs.md). Keep family accounts out of the Console.

Apply the reviewed Loki base separately and confirm Alloy has rolled out with the Photos exclusion. Alloy retains cluster-wide log credentials but drops Photos targets before collection. Use a synthetic marker from a disposable Photos pod and a control in an ordinary namespace to confirm only the control reaches Loki. Review other privileged log readers separately before importing family data.

## Staged runtime

Use the [Immich v4.0.0 release](https://github.com/immich-app/immich/releases/tag/v4.0.0) for a new disposable pilot only. The [rootless example](https://github.com/immich-app/immich/releases/download/v4.0.0/docker-compose.rootless.yml) supplies the user ID, PostgreSQL 19 with VectorChord 1.5.0 and Valkey 9 pairing. Image references pin registry index digests. The homelab signature policy covers first-party images only. Recheck upstream provenance, supported architectures and advisories before activation. Review major upgrades separately from any data migration.

The PostgreSQL image declares PGDATA under `/var/lib/postgresql/19/docker`. Mount its parent `/var/lib/postgresql` on the dedicated SSD claim so the actual database is persistent. Do not use a network share. Reserve at least [the documented database memory](https://docs.immich.app/install/requirements/). Use an independent persistent queue and a bounded server cache. Keep media on the verified dedicated filesystem. No PVCs are created by this base, so no claim can fall back to the default local-path provisioner.

The server has no database bootstrap credential. Before its first start, provision the application role as database owner and prepare required extensions with the separate database administrator. Verify migrations with this role on the disposable instance. Configure the Valkey ACL for its default user with the matching password hash and no unauthenticated access. Verify that unauthenticated connections fail. Secrets and claims are intentionally absent.

The server settings enable smart search, face recognition, OCR and duplicate detection through a separate `immich-machine-learning` workload, plus maps and reverse geocoding. Version checks stay off. The machine learning API has no authentication, so only the server may reach it. It receives photo previews, has no storage claim or credentials, and runs on the `gkline-desktop` GPU, which it shares with [chat-model](../chat-model/README.md). llama.cpp takes most of the free GPU memory at startup, so start machine learning and load its models first. It can reach public HTTPS because it downloads models from Hugging Face into a bounded scratch volume after each pod start. Place names come from data bundled in the server image. Map tiles load in the viewer's browser from `tiles.immich.cloud`, which can reveal the areas being viewed. Verify the effective settings on first boot. No ingress is configured. This alone cannot prevent users from creating bearer links within a reachable instance. Block creation and redemption and test both before granting family access. TCP readiness only checks for an open port. Test sign-in, uploads and database persistence across a restart separately.

## Prevent startup on a substitute media directory

The server starts only after a read-only check of the `photos-media` claim. Keep this claim dedicated to one verified filesystem. The application gets only its `library` directory at `/data`. A separate root-level marker prevents a blank directory from passing the check. This is an accidental mount check. A copied marker cannot authenticate hardware or detect a lost mount after startup.

1. On a disposable host, keep the filesystem unmounted and verify the underlying mount point is empty. Never put a marker or library there. Require the dedicated mount at boot and keep the underlying directory inaccessible to the application. Use a statically bound local volume with node affinity and retention. Do not use automatic directory creation or a default storage class.
2. Mount the disk and run the [host check](../../apps/photos/README.md) against its independently recorded filesystem UUID. Only after that passes, prepare the volume root as administrator. Keep the root and marker owned by root and unwritable by the server. Create a real `library` directory writable by UID and GID 1000. Verify the cache is writable separately. The server pod deliberately omits automatic volume group changes.
3. Put the lowercase filesystem UUID followed by one newline in a regular, readable file named `.photos-volume` beside `library`. Use the independently recorded lowercase UUID without a newline for key `id` in the required `photos-volume` ConfigMap in namespace `photos`. Keep host identifiers out of Git. The base omits this environment-specific input and cannot start as rendered.
4. Before admitting uploads, verify the pinned image runs the Node check as the configured user. Stop the disposable pod, remove the mount and recreate the pod. Confirm the server never starts and the underlying root directory stays empty. Repeat with the wrong disk. Restore the correct mount, verify the host UUID and check that only the library is writable by Immich. Repeat after replacement or recovery, provisioning a fresh marker for the verified destination outside restored media.

The offline test runs the rendered check against disposable directories. It does not exercise the storage driver, container image or boot order.

## Stage credentials separately

[Credential manifests](credentials.yaml) stay outside both the workload base and the home deployment. Zero replicas do not stop External Secrets from syncing credentials. Keep these manifests unapplied until storage isolation and the access review pass.

1. Create a dedicated `photos` vault containing only the items and exact fields in the [inventory](../../docs/secrets-inventory.md#planned-photos-credentials). Use independent bootstrap and application passwords. Store the Valkey ACL file as a single field with the matching password hash. Preserve its line breaks. Do not copy the shared vault token or add Photos to the shared store.
2. Give a new 1Password service account read access only to this vault. Provision its bootstrap token separately in `external-secrets` through the approved owner credential path. The shared store bootstrap script targets the existing homelab credential and must not be reused unchanged. Review who can change stores, create ExternalSecrets or launch pods in Photos before enabling sync.
3. In an isolated trial with the namespace present, check the separate store and its ExternalSecrets against the installed controller. Confirm the store accepts only Photos and the shared store still rejects Photos. Inspect readiness and synchronization conditions without printing secret data. Confirm the application role cannot perform administrator operations and the cache rejects unauthenticated access.
4. Test rotation on disposable data. Coordinate password changes at the database and cache with the dependent application settings. Confirm the new credentials work after restart and the previous credentials fail. A successful sync alone does not update an initialized database role. Keep the server stopped on any mismatch.

The offline contract checks the store, field mapping and workload references. It cannot verify actual vault permissions, controller behavior or credentials.

## Offsite backup and restore drill

Before enabling either CronJob, create `photos-backup-b2` (fields `keyID`, `appKey`, `repository`) and `photos-backup-restic` (field `password`) in the dedicated Photos vault. Use a B2 key scoped to the dedicated Photos bucket and set `repository` to its `b2:<bucket>:/<prefix>` URL. Initialize the repository once with `restic init` from a trusted operator session using the same repository, key and password. Pass credentials through the restic environment and a protected password file, not command-line arguments. Apply the separate credential manifests only after the access review.

After provisioning the pilot, verify a backup and drill on disposable data before unsuspending the schedules in the reviewed activation manifests. `photos-backup` takes a logical database dump and reads the media library daily at 02:15 UTC; it keeps 14 daily and eight weekly snapshots. It does not quiesce Immich, so a live dump and media walk are not an atomic recovery point. Valkey AOF is not included: drain the queue deliberately or preserve it separately for a consistent recovery point. Keep the independent local copy and follow the [pilot recovery procedure](../../docs/photos-pilot.md) before admitting uploads.

At 04:30 UTC Sunday, `photos-restore-drill` restores the dump and a bounded media sample from the same completed B2 snapshot. Retention also covers untagged partial snapshots without letting them replace complete snapshots in the retention schedule. The drill imports the dump into scratch PostgreSQL over a local socket and checks the restored database. It needs no live Photos credentials or source volumes. It may run on another node but does not prove that the full media library, queue or application can be recovered.

## Before activation

1. Verify dedicated media mounts and independent recovery storage using the [host checks](../../apps/photos/README.md). Keep the database on a separate local SSD. Test missing mounts and low space on disposable data.
2. Verify the pinned release and measured resource limits, then provision dedicated credentials. The shared 1Password store excludes this namespace. Complete the [separate credential checks](#stage-credentials-separately).
3. Verify policy enforcement in isolation with disposable workloads. Test both directions of each intended flow. Check that an unrelated pod using the same labels in another namespace cannot reach either backend, that the server cannot contact unrelated workloads or internet services directly, and that no proxy can reach registration.
4. Only after owner setup, test a separate grant for the [dedicated Photos proxy](../tailscale/README.md#reserve-a-private-destination-for-photos). Verify denials, account isolation and restoration before inviting family. Update the offline-only assertion as part of the reviewed activation change.
