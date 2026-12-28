import { Schema } from "effect";

export const GOLDEN_SET_VERSION = "homelab-operator-golden-v1";

const Commit = Schema.String.check(Schema.isPattern(/^[a-f0-9]{40}$/u));
export const GoldenDocSchema = Schema.Struct({
  commitSha: Commit,
  content: Schema.NonEmptyString,
  externalId: Schema.String.check(Schema.isPattern(/^[\w.-]+(?:\/[\w.-]+)+$/u)),
  repo: Schema.String.check(Schema.isPattern(/^[\w.-]+\/[\w.-]+$/u)),
  superseded: Schema.optionalKey(
    Schema.Struct({ commitSha: Commit, content: Schema.NonEmptyString })
  ),
  title: Schema.NonEmptyString,
});
export type GoldenDoc = typeof GoldenDocSchema.Type;

export const GOLDEN_CATEGORIES = [
  "exact-id",
  "paraphrase",
  "stale-conflict",
  "unanswerable",
  "multi-doc-incident",
] as const;
export const GoldenQueryCategorySchema = Schema.Literals(GOLDEN_CATEGORIES);
export type GoldenQueryCategory = typeof GoldenQueryCategorySchema.Type;
export const GoldenQuerySchema = Schema.Struct({
  category: GoldenQueryCategorySchema,
  id: Schema.NonEmptyString,
  question: Schema.NonEmptyString,
  relevantExternalIds: Schema.Array(Schema.NonEmptyString),
});
export type GoldenQuery = typeof GoldenQuerySchema.Type;

const paths = {
  cluster: "docs/runbook-server-cluster.md",
  deployer: "deploy/deployer/README.md",
  factory: "docs/adr/adr-001-factory-run-contract.md",
  hermes: "deploy/hermes/README.md",
  knowledge: "deploy/knowledge/README.md",
  network: "deploy/knowledge/base/netpol-knowledge.yaml",
  photos: "deploy/photos/README.md",
  pitr: "docs/runbook-postgres-pitr.md",
  postgres: "deploy/postgres/README.md",
  secrets: "docs/secrets-inventory.md",
  tailscale: "deploy/tailscale/README.md",
} as const;
type DocKey = keyof typeof paths;

// Curated summaries of these blobs, not a live crawl of the repository.
const doc = (
  key: DocKey,
  title: string,
  content: string,
  superseded?: GoldenDoc["superseded"]
): GoldenDoc => ({
  commitSha: "b072cbd8d3efbe58d643605a8630337d6689c42f",
  content,
  externalId: paths[key],
  repo: "gwkline/homelab",
  ...(superseded === undefined ? {} : { superseded }),
  title,
});
export const GOLDEN_DOCS: readonly GoldenDoc[] = [
  doc(
    "tailscale",
    "Shared Tailscale ingress",
    "App Ingresses such as Console share the two-replica homelab-ingress ProxyGroup via tailscale.com/proxy-group. Each Ingress defines a distinct Tailscale Service. ProxyGroupAvailable is the readiness condition; check approved replica hosts in the Tailscale Services admin page if HTTPS fails. A single connected replica can still serve traffic. Hostname spreading is preferred, not required. The tailscale namespace admits privileged kernel-mode proxy containers.",
    {
      commitSha: "ced10ac5dd825bdc5a04f47bbbe762c0779fbc8c",
      content:
        "Each exposed UI uses a standalone Tailscale proxy. A shared ingress ProxyGroup is only proposed and is not deployed.",
    }
  ),
  doc(
    "cluster",
    "k3s server bootstrap and recovery",
    "The Ubuntu 24.04 k3s bootstrap installs Tailscale SSH, open-iscsi with iscsid, and nfs-common for Longhorn replicated storage. For a cluster operation use KUBECONFIG=~/kubeconfig-homelab instead of the current context. After the DNS rollout check deploy/coredns in kube-system. Replicated volumes and node-local local-path PVCs have different failure domains: a local-path claim's data does not follow a replacement pod off a dead node.",
    {
      commitSha: "11f14561b108181bf12c7576310e8baefe940068",
      content:
        "The k3s bootstrap installs k3s and Tailscale. For node-local workloads whose node dies, local-path PVC data is lost.",
    }
  ),
  doc(
    "postgres",
    "CNPG services and logical backups",
    "Knowledge writes through pg-primary-pooler-rw.database.svc:5432. The pg-primary-pooler-ro endpoint requires a healthy replica and may read stale data, so Knowledge does not use it. PgBouncer runs in transaction mode. The pg-backup CronJob makes daily logical dumps. The verifier restores to a scratch database and compares table row counts; quiet ingest for deterministic parity. The current base defines B2-backed PITR but must not be applied while the pinned operand lacks Barman Cloud commands.",
    {
      commitSha: "f6d5b282257ecb15531a5ec4cfa15d88eedbccb7",
      content:
        "The knowledge logical dump is stored on the local pg-backup PVC. Off-node base backups and WAL archival are not enabled or configured in the home base; adding an object store requires a follow-up.",
    }
  ),
  doc(
    "pitr",
    "CNPG point-in-time restore activation",
    "The PITR-enabled Postgres base defines Barman Cloud base backups and continuous WAL archives in Backblaze B2 with a fourteen-day recovery window. Do not apply this base on the pinned minimal-trixie operand: it lacks barman-cloud-wal-archive, barman-cloud-backup, and barman-cloud-restore. Verify those commands on the replacement operand before enabling. A local pg_dump is not point-in-time recovery. Practice recovery in an isolated target, never over the running primary."
  ),
  doc(
    "knowledge",
    "Knowledge retrieval and embeddings",
    "Knowledge /v1/search fuses lexical BM25 from pg_textsearch with cosine pgvector ranks. knowledge-embedder serves BAAI/bge-small-en-v1.5, a 384-dimensional model. Embedding failures persist NULL vectors, so BM25 can still serve during a model outage. knowledge_embedding_model_mismatch_chunks counts stored vectors tagged with another model. knowledge-ingest migrates the database under an advisory lock; retrieval waits without issuing DDL. Git sync tombstones live documents for paths no longer present even when the git_source_manifest has been cleared.",
    {
      commitSha: "1ce2d239a4d2c5080e05d38cb9803f8ad64c0a07",
      content:
        "A model change can be replayed by removing git_source_manifest and triggering source sync. Unchanged content upserts onto existing chunk rows and replaces their vectors.",
    }
  ),
  doc(
    "secrets",
    "External Secrets and 1Password rotation",
    "External Secrets Operator reads the homelab vault through ClusterSecretStore onepassword. Its credential is the Secret external-secrets/onepassword-service-account. The remoteRef.key contains the exact item/field path. ExternalSecrets refresh every 24 hours; the 1Password SDK caches successful reads for 15 minutes. For a rotation, request a sync with the force-sync annotation and check that the Secret has refreshed before restarting environment-variable consumers. File-mounted consumers can pick up rotations."
  ),
  doc(
    "photos",
    "Immich Photos isolation and restore drill",
    "Immich listens on service port 2283 with no ingress grant by default. The server may reach its own database on 5432 and cache on 6379. Keep the first admin registration private. Album invitations to local users differ from public bearer links. Backup and restore drill pods may reach CoreDNS and public HTTPS for B2; the restore drill cannot reach live workloads. Restore into the drill target before declaring the offsite media backup usable."
  ),
  doc(
    "deployer",
    "Deployer selection, rollouts, and rollback",
    "The deployer runs every three minutes. It selects a first-parent main commit with green ci and e2e, resolves signed image digests, then does a server-side diff and applies owned kinds with field manager alchemy. Health waits for Deployments and StatefulSets. A Deployment already marked ProgressDeadlineExceeded is skipped only if matching pods are Pending and Unschedulable on a dead node with local-path affinity conflict or all matching nodes NotReady. A manual kubectl rollout undo is overwritten on the next pass unless the deployer is suspended."
  ),
  doc(
    "network",
    "Knowledge NetworkPolicy boundaries",
    "allow-to-knowledge-ingest allows knowledge-retrieval to reach ingest on TCP 3100. allow-to-knowledge-embedder allows the ingest and retrieval pods to connect to the embedding service on TCP 8080. knowledge-embedder-egress allows TCP and UDP 53 to kube-dns in kube-system, and nothing else: the model is baked into the image. Knowledge ingress to retrieval is separate from the internal ingest endpoint."
  ),
  doc(
    "hermes",
    "Hermes gateway credentials and tools",
    "The Hermes gateway reads github-token in agents. GH_TOKEN and GITHUB_TOKEN are injected into its environment; /secrets/token is a read-only mount. If GitHub authentication fails, check identity with gh api user -q .login without printing credentials. The optional executor-client Secret is for the Hermes client id; without it the gateway boots but has no Factory tools. The entrypoint scrubs token references from shell startup files."
  ),
  doc(
    "factory",
    "ADR-001 Factory worker contract",
    "ADR-001 D5-D7 remain binding; ADR-003 supersedes storage and service boundaries. A worker is a Kubernetes Job. Exit zero plus valid /out/report.json is success; /out/patch.diff carries the patch. The orchestrator opens a draft PR. The reviewer promotes and squash-merges it when ci is green. A worker need not have GitHub credentials and must not alter its own CI or merge gates."
  ),
];

const query = (
  category: GoldenQueryCategory,
  id: string,
  question: string,
  ...keys: DocKey[]
): GoldenQuery => ({
  category,
  id,
  question,
  relevantExternalIds: keys.map((key) => paths[key]),
});

export const GOLDEN_QUERIES: readonly GoldenQuery[] = [
  query(
    "exact-id",
    "id-01",
    "What is the readiness condition for homelab-ingress?",
    "tailscale"
  ),
  query(
    "exact-id",
    "id-02",
    "Which namespace contains deploy/coredns?",
    "cluster"
  ),
  query(
    "exact-id",
    "id-03",
    "Which Postgres endpoint should Knowledge use: pg-primary-pooler-rw or pg-primary-pooler-ro?",
    "postgres"
  ),
  query(
    "exact-id",
    "id-04",
    "What is knowledge_embedding_model_mismatch_chunks counting?",
    "knowledge"
  ),
  query(
    "exact-id",
    "id-05",
    "Which ClusterSecretStore is backed by the homelab vault?",
    "secrets"
  ),
  query(
    "exact-id",
    "id-06",
    "What is listening on Immich service port 2283 by default?",
    "photos"
  ),
  query(
    "exact-id",
    "id-07",
    "Which field manager applies the deployer's changes: alchemy or deployer?",
    "deployer"
  ),
  query(
    "exact-id",
    "id-08",
    "What is the TCP port for allow-to-knowledge-embedder?",
    "network"
  ),
  query(
    "exact-id",
    "id-09",
    "What does the Hermes executor-client Secret enable?",
    "hermes"
  ),
  query(
    "exact-id",
    "id-10",
    "What is the role of /out/report.json in ADR-001 D5?",
    "factory"
  ),
  query(
    "exact-id",
    "id-11",
    "What needs to be verified about barman-cloud-wal-archive before enabling point-in-time recovery?",
    "pitr"
  ),
  query(
    "exact-id",
    "id-12",
    "What does pg-backup dump and how can I check that restore works?",
    "postgres"
  ),
  query(
    "paraphrase",
    "para-01",
    "One of our two VPN-facing HTTPS replicas fell off the mesh. Can the other still handle requests?",
    "tailscale"
  ),
  query(
    "paraphrase",
    "para-02",
    "Do disk claims tied to a dead machine automatically follow workloads to a replacement host?",
    "cluster"
  ),
  query(
    "paraphrase",
    "para-03",
    "Why might a connection to the reader endpoint fail when only the database leader is healthy?",
    "postgres"
  ),
  query(
    "paraphrase",
    "para-04",
    "If the semantic model crashes, can operators still look up a runbook by words?",
    "knowledge"
  ),
  query(
    "paraphrase",
    "para-05",
    "I rotated a credential but a pod reads it via environment variables. How does the process get the new value?",
    "secrets"
  ),
  query(
    "paraphrase",
    "para-06",
    "Does inviting album viewers create the same kind of link as sharing it publicly?",
    "photos"
  ),
  query(
    "paraphrase",
    "para-07",
    "Why did my emergency rollout reversal get undone just a few minutes later?",
    "deployer"
  ),
  query(
    "paraphrase",
    "para-08",
    "Why is the embedding pod allowed to look up hostnames but not download anything?",
    "network"
  ),
  query(
    "paraphrase",
    "para-09",
    "The chat gateway started but it cannot hand work to the Factory. Which optional credential should exist?",
    "hermes"
  ),
  query(
    "paraphrase",
    "para-10",
    "Is a successful process exit enough for a patch-producing agent to be counted as done?",
    "factory"
  ),
  query(
    "paraphrase",
    "para-11",
    "Can a logical dump give me database state immediately before an accidental write?",
    "pitr"
  ),
  query(
    "paraphrase",
    "para-12",
    "How do I check the gateway's GitHub identity without printing authentication material?",
    "hermes"
  ),
  query(
    "stale-conflict",
    "stale-01",
    "Should app Ingresses still each run a standalone proxy, or use homelab-ingress?",
    "tailscale"
  ),
  query(
    "stale-conflict",
    "stale-02",
    "How many proxies are in the shared Tailscale ingress design after the HA change?",
    "tailscale"
  ),
  query(
    "stale-conflict",
    "stale-03",
    "Do the current k3s bootstrap prerequisites include open-iscsi and nfs-common for Longhorn?",
    "cluster"
  ),
  query(
    "stale-conflict",
    "stale-04",
    "Which k3s bootstrap service is enabled to support replicated storage, beyond Tailscale SSH?",
    "cluster"
  ),
  query(
    "stale-conflict",
    "stale-05",
    "Does the current Postgres README describe a B2-backed PITR configuration, or only a future proposal?",
    "postgres"
  ),
  query(
    "stale-conflict",
    "stale-06",
    "Why shouldn't I apply the new PITR-enabled Postgres base on the currently pinned operand?",
    "postgres"
  ),
  query(
    "stale-conflict",
    "stale-07",
    "After adding the PITR config, are logical dumps still part of PostgreSQL backup verification?",
    "postgres"
  ),
  query(
    "stale-conflict",
    "stale-08",
    "After I clear git_source_manifest and sync, are Git paths no longer on the branch tombstoned?",
    "knowledge"
  ),
  query(
    "stale-conflict",
    "stale-09",
    "Can a fresh-manifest Git sync remove orphaned Knowledge documents instead of only updating embeddings?",
    "knowledge"
  ),
  query(
    "stale-conflict",
    "stale-10",
    "Can a single connected replica of the current Tailscale ProxyGroup still serve traffic?",
    "tailscale"
  ),
  query(
    "unanswerable",
    "none-01",
    "What is the current electricity price per kilowatt-hour at the server's location?"
  ),
  query(
    "unanswerable",
    "none-02",
    "Which dentist is taking new patients downtown this week?"
  ),
  query(
    "unanswerable",
    "none-03",
    "What is the serial number printed on the second rack's UPS label?"
  ),
  query(
    "unanswerable",
    "none-04",
    "How many free USB ports are on the technician's laptop right now?"
  ),
  query(
    "unanswerable",
    "none-05",
    "What time is the building fire alarm inspection next Tuesday?"
  ),
  query(
    "unanswerable",
    "none-06",
    "Which contractor fitted the office air conditioning thermostat?"
  ),
  query(
    "unanswerable",
    "none-07",
    "Can I get today's rail timetable between Chicago and Milwaukee?"
  ),
  query(
    "unanswerable",
    "none-08",
    "How many spare fiber transceivers are physically in the supply cabinet?"
  ),
  query(
    "unanswerable",
    "none-09",
    "When does the hardware vendor's warranty for the core switch expire?"
  ),
  query(
    "unanswerable",
    "none-10",
    "What firmware version is installed on the power distribution unit display?"
  ),
  query(
    "multi-doc-incident",
    "incident-01",
    "Console HTTPS failed after a node reboot: how do I check Tailscale proxy readiness and the k3s DNS rollout?",
    "tailscale",
    "cluster"
  ),
  query(
    "multi-doc-incident",
    "incident-02",
    "Knowledge /v1/search only gives lexical hits: can the embedder be down, and what NetworkPolicy should allow TCP 8080?",
    "knowledge",
    "network"
  ),
  query(
    "multi-doc-incident",
    "incident-03",
    "After CNPG failover, which PgBouncer endpoint should Knowledge use, and which service migrates its schema?",
    "postgres",
    "knowledge"
  ),
  query(
    "multi-doc-incident",
    "incident-04",
    "The Hermes gateway has no Factory tools after secret rotation. Which executor-client Secret is expected, and when do environment variables pick up refreshed External Secrets?",
    "hermes",
    "secrets"
  ),
  query(
    "multi-doc-incident",
    "incident-05",
    "A Factory worker exited zero but the draft hasn't shipped. What report is required, and which green checks must the deployer see on main?",
    "factory",
    "deployer"
  ),
  query(
    "multi-doc-incident",
    "incident-06",
    "After a node dies, will local-path PVCs move and under what conditions will the deployer skip a stalled rollout?",
    "cluster",
    "deployer"
  ),
  query(
    "multi-doc-incident",
    "incident-07",
    "For a bad CNPG write, which command capabilities gate Barman PITR and how does pg-backup verify the logical fallback?",
    "pitr",
    "postgres"
  ),
  query(
    "multi-doc-incident",
    "incident-08",
    "How do I tell whether the Immich offsite restore drill and CNPG Barman PITR are safe to run without affecting either live workload?",
    "photos",
    "pitr"
  ),
  query(
    "multi-doc-incident",
    "incident-09",
    "Tailscale HTTPS works but Knowledge ingestion is unreachable from my client. How does the shared ProxyGroup expose traffic and why is TCP 3100 internal?",
    "tailscale",
    "network"
  ),
  query(
    "multi-doc-incident",
    "incident-10",
    "An embedder rollout passed deployer checks but query vectors disappeared. How are images promoted and which Knowledge metric detects an embedding model mismatch?",
    "deployer",
    "knowledge"
  ),
  query(
    "multi-doc-incident",
    "incident-11",
    "An Immich backup still fails after rotating its 1Password credentials. What should ESO refresh and which network destinations must the Photos backup reach?",
    "secrets",
    "photos"
  ),
];
