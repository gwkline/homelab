# Runtime secrets inventory

Every runtime credential, where it comes from, and who consumes it. No secret values appear here; `scripts/verify.sh` scans the working tree with gitleaks (`.gitleaks.toml`).

## Contract

- The shared 1Password vault is **`homelab`**. Its ESO service account can read only that vault; its token is hand-entered. The isolated candidates below do not use that account.
- The shared `ClusterSecretStore` is `onepassword` (1Password SDK provider, `deploy/github-tokens/base/secretstore.yaml`). It authenticates with Secret `external-secrets/onepassword-service-account` (key `token`); no other namespace holds that token. Its `spec.conditions` admits ExternalSecrets only from `agents`, `backup`, `database`, `sandbox`, `tailscale` and `work`.
- Name 1Password items in lowercase kebab-case: `[work-]<service>[-<qualifier>]`. Use qualifiers such as `token`, `pat`, `oauth`, `db`, `bot`, `auth`, `admin`, `readonly`, `writer`, `b2` and `hermes`.
- Use `token` for a single secret, `username` and `password` for a login pair, `client_id` and `client_secret` for OAuth clients (provider-prefixed when multiple), `key_id` and `secret_key` for storage keys, and `url` for a secret URL. Use `API_CREDENTIAL` for machine credentials, `LOGIN` for human logins, and `SERVER` for host auth blobs.
- Set `remoteRef.key` to the exact 1Password `item/field` path; do not set `remoteRef.property`. Keep target Secret names and keys stable for consumers.
- Migrated ExternalSecrets refresh every `24h`; the 1Password SDK caches successful reads for `15m` in the shared and Hermes desktop stores. For immediate reconciliation after an approved rotation, run `KUBECONFIG=~/kubeconfig-homelab kubectl -n <namespace> annotate externalsecret <name> force-sync=$(date +%s) --overwrite`. A cached read may still return the prior value; if so, wait for the cache TTL to expire and trigger another sync. Confirm synchronization before restarting env consumers. File-mounted consumers pick up rotations automatically.
- Secrets are created by ESO or by server-side apply, so none carries a `kubectl.kubernetes.io/last-applied-configuration` annotation (which would hold a copy of the data).
- Any new secret reference gets a row here before its manifest lands. Never widen a token's scope as part of an unrelated change.

## #1074 live coverage

The Git diff changes **21 pointers in 15 non-trial definitions**. Gavin's read-only audit matched **9 of those pointers across 7 deployed objects**. **20 of 29 live ExternalSecrets** have matching Git definitions with a `24h` interval. A matching object identity is not permission to apply: see the [object allowlist and drift guard](../deploy/eso/README.md#1074-credential-only-rollout).

Leave the nine live exceptions in place. Absence from Git says nothing about use or ownership and does not authorize adoption or deletion.

| Live exception | Blocker |
| --- | --- |
| `sandbox/factory-opencode-auth` | No matching definition. Confirm ownership and dependencies separately; do not reintroduce Factory. |
| `agents/grafana-ntfy` | Work SSD warnings still reference the target; preserve the templated `url` key. Review the live contract and intended `ntfy-alerts` mapping with the owner before proposing a change. |
| `work/work-cursor-api-key` | Both Work T3 variants reference the optional credential. Confirm the live target and final `token` key before reconciling to `work-cursor/token`; preserve the Work boundary. |
| `database/pg-primary-b2` | Protected backup credential. Confirm the owner, namespaced store and live projected keys. Do not adopt it into `ClusterSecretStore/onepassword` or substitute the distinct `pg-backup-b2` item. |
| `agents/hermes-console-api` | Intentionally omitted until the bearer is provisioned. Preserve the existing ExternalSecret, any materialized Secret and optional consumers in this rollout. |
| `sandbox/knowledge-api-token` | No matching sandbox definition. Do not substitute the agents object; confirm ownership and consumers separately. |
| Three live Photos ExternalSecrets | Separate store; excluded from this rollout. See [Photos credentials](#photos-credentials). |

`agents/knowledge-db` uses `pg-primary-rw` in Git and live. Change it to `pg-primary-pooler-rw` only after the [pooler readiness and connectivity gate](../deploy/postgres/README.md#apply): the poolers are not installed, and the deployer applies this object on merge.

## Photos credentials

The [Photos credential manifests](../deploy/photos/credentials.yaml) are outside the home deployment and the Photos workload base. The live audit found three Photos ExternalSecrets on a separate store; the table below describes the checked-in bundle, not a count of deployed objects or proof that their references resolve. The `onepassword-photos` definition admits only the `photos` namespace and uses a separate read-only service account for the dedicated `photos` vault. Do not widen the shared `homelab` vault or `onepassword` store scope.

| Secret (keys) | Namespace | Planned 1Password item | Consumer |
| --- | --- | --- | --- |
| `onepassword-photos-service-account` (`token`) | external-secrets | Separate bootstrap credential for the `photos` vault only | ESO controller only |
| `photos-db-bootstrap` (`password`) | photos | `photos-db-bootstrap` | PostgreSQL bootstrap only |
| `photos-server` (`database-password`, `cache-password`) | photos | `photos-server` | Immich application role and Valkey login |
| `photos-cache` (`users.acl`) | photos | `photos-cache` | Valkey ACL file with the default user's password hash corresponding to the server credential |
| `photos-backup-b2` (`keyID`, `appKey`, `repository`) | photos | `photos-backup-b2` | Photos backup and restore drill; key scoped to the dedicated B2 bucket |
| `photos-backup-restic` (`password`) | photos | `photos-backup-restic` | Photos backup and restore drill repository password |

## Planned Hermes desktop credentials

The [opt-in desktop credential bundle](../deploy/hermes/trial/desktop/credentials.yaml) is excluded from the home deployment and deployer targets. Its `ClusterSecretStore/onepassword-hermes-desktop` admits only the dedicated `hermes-desktop` namespace. The shared `onepassword` store stays unchanged and cannot serve this namespace. The new store uses a read-only 1Password service account scoped only to the `hermes-desktop` vault, bootstrapped out of band in `external-secrets/onepassword-hermes-desktop-service-account` (key `token`). These are planned references, not evidence that items, a store, or Secrets exist.

| Secret | Namespace | Secret key | 1Password source | Consumer / when to activate |
| --- | --- | --- | --- | --- |
| `onepassword-hermes-desktop-service-account` | `external-secrets` | `token` | Out-of-band read-only service-account token for the `hermes-desktop` vault; not an item/field | ESO controller only; provision before activating `ClusterSecretStore/onepassword-hermes-desktop` |
| `hermes-default-github` | `hermes-desktop` | `token` | `hermes-default-github/token` | Intentionally new; default GitHub skills, only when needed; use minimum repo permissions |
| `hermes-homelab-github` | `hermes-desktop` | `token` | `hermes-homelab-github/token` | Intentionally new; homelab GitHub skills, only when needed; use minimum repo permissions |
| `hermes-webapp` | `hermes-desktop` | `HERMES_DASHBOARD_SESSION_TOKEN` | `hermes-webapp/HERMES_DASHBOARD_SESSION_TOKEN` | Gateway Webapp sign-in; shared endpoint, not a profile provider key |
| `hermes-photon` | `hermes-desktop` | `PHOTON_PROJECT_ID` | `photon-project/project_id` | Photon receiving profile: default only |
| `hermes-photon` | `hermes-desktop` | `PHOTON_PROJECT_SECRET` | `photon-project/token` | Same receiving profile only |
| `hermes-photon` | `hermes-desktop` | `PHOTON_ALLOWED_USERS` | `photon-project/allowed_users` | Private allowlist; required on the receiving profile |
| `hermes-photon` | `hermes-desktop` | `PHOTON_HOME_CHANNEL` | `photon-project/home_channel` | Private home channel; receiving profile only |
| `hermes-backup-nas` | `hermes-desktop` | `password` | `hermes-backup-nas/password` | Phase 3 backup and restore only; dedicated local restic repository |
| `hermes-backup-offsite` | `hermes-desktop` | `keyID` | `hermes-backup-offsite/keyID` | Phase 3 backup and restore only; scoped B2 key and separate restic repository |
| `hermes-backup-offsite` | `hermes-desktop` | `appKey` | `hermes-backup-offsite/appKey` | Phase 3 backup and restore only; scoped B2 key and separate restic repository |
| `hermes-backup-offsite` | `hermes-desktop` | `repository` | `hermes-backup-offsite/repository` | Phase 3 backup and restore only; scoped B2 key and separate restic repository |
| `hermes-backup-offsite` | `hermes-desktop` | `password` | `hermes-backup-offsite/password` | Phase 3 backup and restore only; scoped B2 key and separate restic repository |
| `hermes-discord-default` | `hermes-desktop` | `DISCORD_BOT_TOKEN` | `hermes-discord-default/token` | Required for `default` only |
| `hermes-discord-default` | `hermes-desktop` | `DISCORD_ALLOWED_USERS` | `hermes-discord-default/allowed_users` | Required for `default` only |
| `hermes-discord-default` | `hermes-desktop` | `DISCORD_HOME_CHANNEL` | `hermes-discord-default/home_channel` | Required for `default` only |
| `hermes-discord-homelab` | `hermes-desktop` | `DISCORD_BOT_TOKEN` | `hermes-discord-homelab/token` | Required for `homelab` only |
| `hermes-discord-homelab` | `hermes-desktop` | `DISCORD_ALLOWED_USERS` | `hermes-discord-homelab/allowed_users` | Required for `homelab` only |
| `hermes-opencode-go` | `hermes-desktop` | `OPENCODE_GO_API_KEY` | `hermes-opencode-go/token` | Required for both profiles; OpenCode Go subscription only |
| `hermes-browser-auth` | `hermes-desktop` | `HERMES_DASHBOARD_BASIC_AUTH_USERNAME` | `hermes-browser-auth/username` | Gateway Webapp browser sign-in; required at startup |
| `hermes-browser-auth` | `hermes-desktop` | `HERMES_DASHBOARD_BASIC_AUTH_PASSWORD_HASH` | `hermes-browser-auth/password_hash` | Gateway Webapp browser sign-in; required at startup |
| `hermes-browser-auth` | `hermes-desktop` | `HERMES_DASHBOARD_BASIC_AUTH_SECRET` | `hermes-browser-auth/signing_secret` | Gateway Webapp browser sign-in; required at startup |

Photon requires all four bindings on `default`. Use distinct Discord bots and numeric allowlists for the two profiles. The private API bearer is [a separate opt-in selection](#opt-in-hermes-desktop-protected-api), not the Webapp token. Deliver credentials through the init container, not gateway-wide environment variables. Keep Codex OAuth as the default; only `env:OPENCODE_GO_API_KEY` at `https://opencode.ai/zen/go/v1` is allowed for OpenCode Go. Never provision metered provider keys. See the [operator inventory and verification](hermes-desktop-secrets.md).

**Intentionally excluded:** Do not migrate raw macOS Keychain items or Keychain-bound refresh tokens, macOS app/Apple account credentials, iMessage or BlueBubbles tokens and pairing state, or credentials used only by AppleScript, Shortcuts, or other macOS-only skills. Leave their dependent skills disabled server-side and record them individually during the operator inventory. Do not copy Claude/Codex CLI keychains, browser sessions, or whole auth stores as Secrets. Reauthorize an approved portable integration headlessly, or leave it disabled.

## Opt-in Hermes desktop protected API

The [protected API selection](../deploy/hermes/trial/protected-api) is outside both the desktop trial and the home deployment. These references are not evidence of provisioning or activation.

| Secret (key) | Namespace | Store / vault | 1Password item/field | Consumer after approval |
| --- | --- | --- | --- | --- |
| `hermes-console-api` (`token`) | `hermes-desktop` | `onepassword-hermes-desktop` / `hermes-desktop` | `hermes-console-api/token` | Desktop `prepare-state` via `DEFAULT_API_SERVER_KEY`, for the default profile's private API only |
| `hermes-desktop-console-api` (`token`) | `agents` | `onepassword` / `homelab` | `hermes-desktop-console-api/token` | `console-actions` only via `CONSOLE_HERMES_API_KEY`, after the separately approved client switch |

The two items must hold the same desktop-only bearer, distinct from the legacy `agents/hermes-console-api` and the Webapp session token. Neither store reads the other vault. Follow the [approval and verification steps](hermes-desktop-secrets.md#opt-in-protected-console-api).

## Synced from 1Password (ExternalSecret)

| Secret (keys) | Namespace | 1Password item → fields | Consumers | Notes |
| --- | --- | --- | --- | --- |
| `claude-oauth` (`token`) | agents | `claude-oauth` → `token` | t3code, t3code-desktop (`CLAUDE_CODE_OAUTH_TOKEN`) | From `claude setup-token`; optional; restart both after rotating. Never shared with Work, which has `work-claude-oauth` |
| `github-token` (`token`) | agents, sandbox | `github-readonly` → `token` | hermes, t3code, knowledge-ingest, `tools/new-job/src/main.ts`, `tools/egress-smoke` | Fine-grained PAT. The scope still carries Contents, Issues and Pull requests write on the factory repos from the removed software factory; no remaining consumer writes, so the item is over-scoped and can be narrowed |
| `github-app` (`app-id`, `installation-id`, `private-key`) | sandbox | `factory-github-app` → `app-id`, `installation-id`, `private-key` | none — **orphaned** since the factory collector was removed | **ExternalSecret removed until the vault item exists** (#490): the item was never created, the Secret never existed, and the red sync masked the ESO-overwrite trap. The only consumer was the removed factory collector, so this stays manifest-less unless the factory returns; bootstrap notes in [github-app.md](github-app.md) and #327. Short-lived installation tokens; a one-line key with `\n` escapes is expanded |
| `hermes-openrouter` (`OPENROUTER_API_KEY`) | agents | `openrouter` → `token` | hermes | The legacy `sandbox/factory-opencode-auth` is tracked separately under [live coverage](#1074-live-coverage). |
| `hermes-console-api` (`token`) | agents | `hermes-console-api` → `token` | hermes, console-actions | **ExternalSecret omitted until the vault item exists** (#1074, as with `github-app` #490). Preserve live objects and any materialized Secret pending separate owner review. |
| `cliproxyapi-personal` (`config.yaml`) | agents | `cliproxyapi-personal` → `access-key`, `management-key`; `opencode-go` → `token`; `openrouter` → `token` | cliproxyapi-personal | Independent random keys for clients and management, plus the two API-key providers. |
| `cliproxyapi-work` (`config.yaml`) | agents | `cliproxyapi-work` → `access-key`, `management-key` | cliproxyapi-work | Independent random keys for clients and management. |
| `cliproxyapi-personal-client` (`token`) | agents | `cliproxyapi-personal` → `access-key` | t3code, t3code-desktop | Client access only. |
| `cliproxyapi-work-client` (`token`) | agents | `cliproxyapi-work` → `access-key` | t3code, t3code-desktop | Client access only. |
| `t3code-desktop-opencode` (`api_key`) | agents | `opencode-go` → `token` | t3code-desktop | Preserve the target key `api_key`. |
| `work-cursor-api-key` (`token`) | work | `work-cursor` → `token` | work-t3code, work-t3code-desktop | Optional consumer references only; no ExternalSecret declared. |
| `work-github-token` (`token`, `repos`) | work | `work-github-writer` → `token`, `repos` | work-t3code | PAT limited to the selected work repos (read+write); `repos` = clone URLs, kept out of this public repo. Never synced elsewhere |
| `work-claude-oauth` (`token`) | work | `work-claude-oauth` → `token` | work-t3code (`CLAUDE_CODE_OAUTH_TOKEN`) | From `claude setup-token`; restart work-t3code after rotating |
| `work-depot-token` (`token`) | work | `work-depot-token` → `token` | work-t3code (`DEPOT_TOKEN`) | Optional |
| `knowledge-db` (`username`, `password`, `databaseUrl`) | agents | `knowledge-db` → `username`, `password` | knowledge-ingest, knowledge-retrieval | Same item as `pg-primary-knowledge-owner` |
| `pg-primary-knowledge-owner` (basic-auth) | database | `knowledge-db` → `username`, `password` | CNPG managed role `knowledge_owner`, `pg-backup` CronJob (pg_dump) | CNPG applies a changed password to the role; restart the knowledge Deployments after rotating. The backup CronJob reads it fresh on each run |
| `pg-backup-b2` (`keyID`, `appKey`) | database | `pg-backup-b2` → `keyID`, `appKey` | `pg-primary` CNPG Barman Cloud WAL archiving and base backups | B2 application key scoped to `gwkline-homelab-pg-pitr` |
| `knowledge-api-token` (`token`) | agents, sandbox, backup | `knowledge-api-token` → `token` | knowledge services; Write-like-Gavin in agents; `knowledge-personal-publish` in backup | Admin bearer: every knowledge route, including ingest (`openssl rand -base64 32`) |
| `write-like-gavin-token` (`token`) | agents | `write-like-gavin-token` → `token` | Write-like-Gavin | Dedicated bearer for the internal rewrite endpoint; grants access to cited style excerpts. Do not share with other principals |
| `knowledge-search-token` (`token`) | agents | `knowledge-search-token` → `token` | knowledge-retrieval and Console (optional) | Corpus-scoped bearer for search, source listing, GitHub source sync and job lookup; no raw ingest or version publishing (`openssl rand -base64 32`). Restart knowledge-retrieval and Console after creating or rotating |
| `panel-auth` (`users`, `tokens`) | agents | `panel-auth` → `users`, `tokens` | retired Panel; retained pending manual live cutover | Preserve the existing Secret during source retirement. Do not remove it until operators verify no external caller still depends on it. |
| `console-auth` (`users`) | agents | `console-auth` → `users` | console and console-actions (optional mounts; identity checks deny access without it) | `name=tailscale-login` pairs for Console access. The executor also requires its separate action allowlist for writes; independent of the retained Panel credentials |
| `console-tool-auth` (`tokens`) | agents | `console-tool-auth` → `tokens` | console only (optional projection) | Newline-separated `name=token` pairs for agent tools. Use distinct random tokens, not Console action or retired Panel credentials. File changes are read on each request. |
| `console-training` (`database-url`) | agents | `console-training` → `database-url` (opt-in) | console only | Dedicated aggregate-only login until release is explicitly approved. |
| `console-training-release` (`token`) | agents | `console-training-release` → `token` (opt-in) | console only | Bearer credential for the approved email release controller only. |
| `cloudbeaver-admin` (`username`, `password`) | agents | `cloudbeaver-admin` → `username`, `password` | none — **orphaned**: CloudBeaver was removed; no consumer syncs this Secret | Seeds the admin of an empty workspace only; delete or archive the vault item when convenient |
| `grafana-admin` (`admin-password`) | agents | `grafana-admin` → `password` | none — **orphaned**: Grafana was removed; no consumer syncs this Secret | Delete or archive the vault item when convenient |
| `grafana-ntfy` (`url`) | agents | `ntfy-alerts` → `url` | `work-ssd-headroom` CronJob; opt-in `backup-alerts` receiver | Retained target name; no ExternalSecret is declared. The topic is a credential. Do not print it, change destinations, or recreate the Secret during monitor adoption. |
| `grafana-ntfy` (`url`) | agents → media host (planned) | Retained Secret `grafana-ntfy` → `url` via approved host credential delivery | Optional Photos disk monitor, systemd credential `notify-url` | Inactive until a protected delivery path exists. No API permissions for the monitor. Refresh host credential on rotation. |
| `operator-oauth` (`client_id`, `client_secret`) | tailscale | `tailscale-operator-oauth` → `client_id`, `client_secret` | tailscale-operator | OAuth client created with `tag:k8s-operator`; rotation in `deploy/tailscale/README.md` |
| `executor-pat` (`token`) | agents | `executor-pat` → `token` | Executor MCP consumers: hermes Mac clients, the email-triage CronJob, homelab agent tooling | Org-scoped Executor personal access token (Bearer on `https://executor.<tailnet>/mcp`). Rotate only from the dashboard (Account settings → Tokens) then update the vault item; ESO picks it up on the next sync |
| `email-triage-scope` (`email`, `account-id`, `personal-only`) | agents | Operator-provisioned through the approved private Secret path; no ExternalSecret is declared | email-triage worker CronJob only | Approved personal mailbox binding and explicit personal-only attestation. Required for shadow reads; no default or fallback. Contains no OAuth credentials. |
| `executor-oauth` (`google-client-id`, `google-client-secret`, `github-client-id`, `github-client-secret`) | agents | `executor-oauth` → same-named fields | executor (EXECUTOR_OAUTH_* env) | Operator OAuth clients for app connect flows (one Google client covers Gmail/Calendar/Drive/YouTube; one GitHub client). Rotate in the provider consoles, then update the vault item. The Spotify client is registered per-app in the executor dashboard (stored in its encrypted data), not here |
| `nas-backup-b2` (`keyID`, `appKey`) | backup | `backblaze-b2` → `key_id`, `secret_key` | nas-backup CronJobs (restic B2 backend); other backup consumers use the copies below | Bucket-scoped B2 application key (`gwkline-homelab-nas` only). Account carries a 300 GB/day storage cap with 75%/100% alerts |
| `nas-backup-restic` (`password`) | backup | `restic-nas` → `password` | nas-backup CronJobs (repo encryption key); other backup consumers use the copies below | Random 32+ chars. Loss makes all repositories sharing this item unrecoverable; it exists only in 1Password |
| `executor-backup-b2` (`keyID`, `appKey`) | agents | `backblaze-b2` → `key_id`, `secret_key` | executor-backup CronJob (restic B2 backend) | Agents-ns copy of the `backblaze-b2` item; no new credential minted |
| `executor-backup-restic` (`password`) | agents | `restic-nas` → `password` | executor-backup CronJob (repo encryption key) | Agents-ns copy of the `restic-nas` item; no new credential minted |
| `pg-offsite-b2` (`keyID`, `appKey`) | database | `backblaze-b2` → `key_id`, `secret_key` | PostgreSQL backup and restore drill | Reuses the existing bucket key; PostgreSQL uses its own restic repository prefix |
| `pg-offsite-restic` (`password`) | database | `restic-nas` → `password` | PostgreSQL backup and restore drill | Reuses the existing restic password |
| `pvc-backup-b2` (`keyID`, `appKey`) | agents | `backblaze-b2` → `key_id`, `secret_key` | PVC backups and repository verification | Reuses the existing bucket key with a separate repository prefix |
| `pvc-backup-restic` (`password`) | agents | `restic-nas` → `password` | PVC backups and repository verification | Reuses the existing restic password |
| `work-backup-b2` (`keyID`, `appKey`, `repository`) | work | `work-backup-b2` → same fields | Work PVC backups and Work VM disk restore drill | Provision only after destination approval. Use a separate bucket-scoped key and full restic B2 repository URL; never use the personal NAS bucket. Provision matching host-only values separately |
| `work-backup-restic` (`password`) | work | `work-backup-restic` → `password` | Work PVC backups and Work VM disk restore drill | Separate random restic password; never reuse the personal key. Provision the same password in the host-only file |
| `loki-backup-b2` (`keyID`, `appKey`) | agents | `backblaze-b2` → `key_id`, `secret_key` | loki-backup CronJob (restic B2 backend) | Same bucket-scoped key as `nas-backup-b2` |
| `loki-backup-restic` (`password`) | agents | `restic-nas` → `password` | loki-backup CronJob (repo encryption key) | Same password as `nas-backup-restic` |
| `victoriametrics-backup-b2` (`keyID`, `appKey`) | agents | `backblaze-b2` → `key_id`, `secret_key` | victoriametrics-backup CronJob (restic B2 backend) | Same bucket-scoped key as `nas-backup-b2` |
| `victoriametrics-backup-restic` (`password`) | agents | `restic-nas` → `password` | victoriametrics-backup CronJob (repo encryption key) | Same password as `nas-backup-restic` |
| `gmail-oauth` (`client_id`, `client_secret`, `refresh_token`) | email-agent | `gmail-oauth` → `client_id`, `client_secret`, `refresh_token` | email-triage CronJob (planned; apps/email-triage) | Gmail OAuth client for the in-cluster `oauth` transport: refresh-token grant against `oauth2.googleapis.com`, `gmail.modify` only. The Mac-side runs use the executor transport and never read this secret. No manifest references it yet — this row lands first per the inventory contract; the deploy PR adds the ExternalSecret and the CronJob together |
| `longhorn-backup-b2` (`AWS_ACCESS_KEY_ID`, `AWS_SECRET_ACCESS_KEY`, `AWS_ENDPOINTS`) | longhorn-system | `longhorn-backup-b2` → `AWS_ACCESS_KEY_ID`, `AWS_SECRET_ACCESS_KEY`, `AWS_ENDPOINTS` | Longhorn `defaultBackupStore` (planned; `deploy/longhorn/README.md`) | Bucket-scoped Backblaze B2 S3 key (`gwkline-homelab-longhorn`). No manifest references it yet — enabling offsite backups adds `longhorn-system` to `ClusterSecretStore/onepassword`'s `spec.conditions` and adds an `ExternalSecret` in `deploy/longhorn/manifests.ts` |

## Created by hand

| Secret (keys) | Namespace | How | Notes |
| --- | --- | --- | --- |
| `github-runner-token` (`github_token`) | arc-runners | Operator-created; see [ARC setup](../deploy/github-runners/README.md) | Opt-in ARC scale set only. Fine-grained PAT scoped to `gwkline/homelab` with repository Administration read/write. Not mounted in runner pods |
| `pvc-backup-b2` (`keyID`, `appKey`) | email-agent | Deliver from `backblaze-b2` or a bucket-scoped key restricted to the classifier repository prefix | Refresh the Secret after rotating the key. The shared External Secrets store does not serve this namespace |
| `pvc-backup-restic` (`password`) | email-agent | Deliver from `restic-nas` or store a separate repository password in 1Password and deliver it through the same protected path | Must match the initialized classifier repository. Do not put values in command arguments or Git |
| `onepassword-service-account` (`token`) | external-secrets | `node tools/host-ops/src/onepassword-sa-main.ts` (env, stdin, or hidden prompt; server-side apply) | The bootstrap secret. Rotation: `deploy/eso/README.md` |
| `work-docker-client` (`ca.pem`, `cert.pem`, `key.pem`, `ports.json`) | work | Generated work-only Docker service CA; private files to server-side apply | Guest-root Docker/API and authenticated fixed guest-service ports only. Read-only desktop work mount; no agent-1 or personal consumer. CA signing key stays in a root-only host authority directory outside guest/pod. This generated service authority is manually managed, not an ESO placeholder |
| `executor-auth` (`api-key`, `encryption-key`) | agents | `npm exec -- executor-auth-secret` (one-time, idempotent-guarded; plain `kubectl create`, no last-applied annotation) | Headless key material supplied at boot, never saved by the app: EXECUTOR_ENCRYPTION_KEY encrypts stored OAuth credentials on the /app/data PVC — never rotate in place, a new key makes stored credentials undecryptable. MCP consumer auth is separate (browser OAuth or a dashboard-minted personal access token). If migrated to 1Password, item values must match exactly (ESO's first sync would overwrite the Secret) |

## Host-only k3s snapshot credentials

| File | Source | Consumer |
| --- | --- | --- |
| `/etc/rancher/k3s/config.yaml.d/20-etcd-s3.yaml` (root-owned, `0600`) | `pg-backup-b2` → `keyID` as `etcd-s3-access-key` and `appKey` as `etcd-s3-secret-key`; also set `etcd-s3: true` | k3s server etcd snapshot upload; provision and rotate [on each control-plane node](runbook-server-cluster.md#off-site-etcd-snapshots), outside Git and Kubernetes |

## Host-only Work VM backup files

Provision these files separately on the designated backup host, root-owned with mode `0600`. Do not put them in Git, Kubernetes, or the disk backup. See [Work VM backup setup](../deploy/work-docker-vm/README.md#offsite-disk-backup-and-restore).

| File | Source | Consumer |
| --- | --- | --- |
| `/etc/work-docker-vm/backup.env` | `work-backup-b2` → `B2_ACCOUNT_ID` (from `keyID`), `B2_ACCOUNT_KEY` (from `appKey`), `RESTIC_REPOSITORY` (from `repository`) | `work-docker-backup.service`; approved Work repository only, never the personal NAS bucket |
| `/etc/work-docker-vm/restic-password` | `work-backup-restic` → `password` | Host restic via `RESTIC_PASSWORD_FILE`; must match the password used by the cluster drill |

## Referenced but not provided

Consumers read these optionally; nothing creates them, so the feature is off.

| Secret (keys) | Namespace | Consumer | To enable |
| --- | --- | --- | --- |
| `hermes-telegram` (`TELEGRAM_BOT_TOKEN`), `hermes-discord` (`DISCORD_BOT_TOKEN`) | agents | hermes chat gateways | 1Password item `telegram-bot` / `discord-bot`, then an ExternalSecret in `deploy/hermes/base/credentials.yaml` |
| `executor-admin` (`email`, `password`), `executor-client` (`token`) | agents | `deploy/executor`, hermes, t3code | Optional v1-era bootstrap/client tokens. v2 auth uses the hand-created `executor-auth` instead; hermes reads `EXECUTOR_CLIENT_TOKEN` optionally, so this stays a dormant feature |
| `console-executor-token` (`token`) | agents | Console Ask | Optional Executor personal access token for Console's agent loop. Without it, Ask keeps `search_knowledge` and does not list Executor tools |
| `ghcr-pull` (`.dockerconfigjson`) | per namespace | none today | Only if GHCR packages go private |

## Generated in-cluster

Not credentials anyone holds; each controller recreates its own on a rebuild.

| Secret | Namespace | Owner |
| --- | --- | --- |
| `pg-primary-app`, `pg-primary-ca`, `pg-primary-server`, `pg-primary-replication` | database | CNPG |
| `cnpg-ca-secret`, `cnpg-webhook-cert` | cnpg-system | CNPG operator |
| `external-secrets-webhook` | external-secrets | ESO cert-controller |
| `webhook-certs` | cosign-system | policy-controller |
| `operator`, `ts-*` | tailscale | Tailscale operator (node state per proxy) |
| `sh.helm.release.v1.*` | cosign-system, tailscale | Helm release records |

## Not Kubernetes Secrets

| Credential | Where | Notes |
| --- | --- | --- |
| k3s node token | `/var/lib/rancher/k3s/server/node-token` on the server | Needed to join agent nodes |
| CloudBeaver read-only role `cloudbeaver_ro` | 1Password `cloudbeaver-db` (`username`, `password`) | **Orphaned**: CloudBeaver and its PVC were removed; no consumer remains. Role grants were documented in the removed `deploy/cloudbeaver/README.md` (git history) |
| t3code opencode `auth.json` | t3code PVC, entered in a session | User-held; never synced |
| CLI logins (Claude, Codex) | hermes and t3code PVC homes | Survive rollouts, lost with the PVC |

Out of scope: CI's per-run `GITHUB_TOKEN`, ordinary projected Kubernetes ServiceAccount tokens, and the short-lived [host-only Docker watcher tokens](../deploy/work-docker-vm/README.md#watcher-token-rotation).

## Re-verify

```sh
grep -rnE "secretKeyRef|secretRef|secretName|imagePullSecrets" deploy/ apps/ scripts/
grep -rn "kind: ExternalSecret" deploy/
kubectl get externalsecret -A && kubectl get clustersecretstore
kubectl get secrets -A -o jsonpath='{range .items[?(@.metadata.annotations.kubectl\.kubernetes\.io/last-applied-configuration)]}{.metadata.namespace}/{.metadata.name}{"\n"}{end}'   # expect nothing
```
