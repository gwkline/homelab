interface Service {
  readonly category: "app" | "infrastructure";
  readonly displayName: string;
  readonly description?: string;
}

const catalog = (
  category: Service["category"],
  entries: readonly (readonly [string, string, string])[]
) =>
  new Map(
    entries.map(([name, displayName, description]) => [
      name,
      { category, description, displayName },
    ])
  );

const apps = catalog("app", [
  [
    "chat-model",
    "Chat Model",
    "Answer Console's Ask questions with a locally hosted model.",
  ],
  ["cloudbeaver", "CloudBeaver", "Browse and query databases in your browser."],
  [
    "console",
    "Console",
    "See what is running in the homelab and investigate issues.",
  ],
  ["email-classifier", "Email Classifier", "Sort incoming email by category."],
  ["executor", "Executor", "Run isolated commands for homelab agents."],
  ["factory", "Factory", "Run automated software development jobs."],
  [
    "factory-collector",
    "Factory Collector",
    "Collect results from automated development jobs.",
  ],
  [
    "factory-medic",
    "Factory Medic",
    "Check for stalled development jobs and report problems.",
  ],
  [
    "factory-orchestrator",
    "Factory Orchestrator",
    "Schedule and manage automated development jobs.",
  ],
  [
    "factory-reclaimer",
    "Factory Reclaimer",
    "Reclaim resources left by finished development jobs.",
  ],
  [
    "factory-reviewer",
    "Factory Reviewer",
    "Review the changes produced by automated development jobs.",
  ],
  [
    "factory-security",
    "Factory Security",
    "Run scheduled security maintenance for the lab.",
  ],
  ["factory-sweeper", "Factory Sweeper", "Clean up old development jobs."],
  ["grafana", "Grafana", "Explore dashboards for homelab metrics and logs."],
  ["headlamp", "Headlamp", "Browse Kubernetes resources in a web interface."],
  ["hermes", "Hermes", "Run the homelab's personal AI assistant."],
  [
    "immich-server",
    "Photos (Immich)",
    "Browse and manage the homelab photo archive.",
  ],
  [
    "knowledge-embedder",
    "Knowledge Embedder",
    "Prepare documents for search by meaning.",
  ],
  [
    "knowledge-ingest",
    "Knowledge Ingest",
    "Collect and index documents for the knowledge library.",
  ],
  [
    "knowledge-retrieval",
    "Knowledge Retrieval",
    "Find relevant passages in the homelab knowledge library.",
  ],
  ["t3code", "T3 Code", "Work with coding agents in a browser."],
  [
    "t3code-desktop",
    "T3 Code Desktop",
    "Run the desktop workspace for personal coding agents.",
  ],
  [
    "work-t3code",
    "Work T3 Code",
    "Work with coding agents in a separate work environment.",
  ],
  [
    "work-t3code-desktop",
    "Work T3 Code Desktop",
    "Run the desktop workspace for work coding agents.",
  ],
]);

const plumbing = catalog("infrastructure", [
  ["alloy", "Grafana Alloy", "Collect cluster logs and send them to Loki."],
  ["backup-alerts", "Backup Alerts", "Warn when a backup is late or failed."],
  ["cert-manager", "cert-manager", "Issue and renew cluster certificates."],
  [
    "cnpg-controller-manager",
    "CloudNativePG Operator",
    "Manage PostgreSQL databases in Kubernetes.",
  ],
  ["coredns", "CoreDNS", "Resolve names for services inside the cluster."],
  [
    "console-actions",
    "Console Actions",
    "Run authorized maintenance actions from Console.",
  ],
  ["deployer", "Deployer", "Apply approved software updates to the cluster."],
  [
    "deployer-rollback",
    "Deployer Rollback",
    "Restore a previous deployment when requested.",
  ],
  [
    "egress-canary",
    "Egress Canary",
    "Check that outbound network restrictions work as intended.",
  ],
  [
    "external-secrets",
    "External Secrets Operator",
    "Sync credentials from 1Password into the cluster.",
  ],
  [
    "external-secrets-cert-controller",
    "External Secrets Certificate Controller",
    "Maintain certificates for the secrets operator.",
  ],
  [
    "external-secrets-webhook",
    "External Secrets Webhook",
    "Validate secret synchronization settings.",
  ],
  [
    "image-policy",
    "Image Policy",
    "Check that workloads use approved container images.",
  ],
  [
    "immich-cache",
    "Immich Cache",
    "Store temporary data for the photo archive.",
  ],
  [
    "immich-db",
    "Immich Database",
    "Store photo metadata and other archive records.",
  ],
  [
    "kube-state-metrics",
    "Kube State Metrics",
    "Report the state of Kubernetes resources as metrics.",
  ],
  [
    "kube-proxy",
    "Kube Proxy",
    "Direct network traffic to Kubernetes services.",
  ],
  [
    "local-path-provisioner",
    "Local Path Provisioner",
    "Allocate local disk storage for workloads.",
  ],
  ["loki", "Loki", "Store and search logs collected from the cluster."],
  [
    "metrics-server",
    "Metrics Server",
    "Report CPU and memory usage to Kubernetes.",
  ],
  [
    "node-exporter",
    "Node Exporter",
    "Report CPU, memory, disk, and network metrics from each machine.",
  ],
  [
    "pg-primary",
    "Homelab PostgreSQL",
    "Store persistent data for homelab services.",
  ],
  [
    "policy-controller-webhook",
    "Image Policy Controller",
    "Enforce container image policy when workloads are admitted.",
  ],
  ["postgres", "PostgreSQL", "Store persistent data for cluster services."],
  ["redis", "Redis", "Provide an internal cache and data store."],
  [
    "tailscale-operator",
    "Tailscale Operator",
    "Manage private Tailscale access to cluster services.",
  ],
  ["traefik", "Traefik", "Route incoming traffic to cluster services."],
  ["valkey", "Valkey", "Provide an internal cache and data store."],
  [
    "victoriametrics",
    "VictoriaMetrics",
    "Store historical metrics such as machine usage and service readiness.",
  ],
  [
    "vmagent",
    "VictoriaMetrics Agent",
    "Collect metrics and send them to VictoriaMetrics.",
  ],
]);

const infrastructureNamespaces = new Set([
  "cert-manager",
  "cnpg-system",
  "cosign-system",
  "database",
  "eso",
  "external-secrets",
  "image-policy",
  "kube-system",
  "tailscale",
]);

export const serviceOf = (
  {
    kind,
    name,
    namespace,
  }: {
    readonly kind?: string;
    readonly name: string;
    readonly namespace: string;
  },
  revisionOwner?: string
): Service => {
  const key =
    revisionOwner ?? (kind === "Job" ? name.replace(/-\d{8,}$/u, "") : name);
  if (name.startsWith("ts-") || key.startsWith("ts-")) {
    return {
      category: "infrastructure",
      description: "Routes private Tailscale traffic to a cluster service.",
      displayName: "Tailscale Proxy",
    };
  }
  const known = plumbing.get(
    namespace === "tailscale" && key === "operator" ? "tailscale-operator" : key
  );
  if (known) {
    return known;
  }
  if (infrastructureNamespaces.has(namespace)) {
    return { category: "infrastructure", displayName: name };
  }
  return apps.get(key) ?? { category: "app", displayName: name };
};
