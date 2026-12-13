import type { DevTool } from "@homelab/domain/devtool";

// The console's own catalogue: adding a tool is one row, and the tests in
// tests/catalogue.test.ts hold every row to the same policy. URLs carry the
// {tailnet} placeholder because the suffix is discovered at runtime and no
// personal domain may be committed here.
export const DEV_TOOLS: readonly DevTool[] = [
  {
    category: "observability",
    dependsOn: "deploy/grafana/base",
    description: "Cluster metrics, logs, and alerting dashboards.",
    enabled: true,
    icon: "Gauge",
    name: "Grafana",
    noEmbed: true,
    probe: {
      namespace: "agents",
      path: "/api/health",
      port: 80,
      service: "grafana",
    },
    urlTemplate: "https://grafana.{tailnet}",
  },
  {
    category: "kubernetes",
    dependsOn: "deploy/headlamp/base",
    description: "Generic Kubernetes management — workloads, logs, edits.",
    enabled: true,
    icon: "Boxes",
    name: "Headlamp",
    noEmbed: true,
    probe: { namespace: "agents", path: "/", port: 80, service: "headlamp" },
    urlTemplate: "https://headlamp.{tailnet}",
  },
  {
    category: "data",
    dependsOn: "deploy/cloudbeaver/base",
    description: "Web database client for cluster data stores.",
    enabled: true,
    icon: "Database",
    name: "CloudBeaver",
    noEmbed: true,
    probe: {
      namespace: "agents",
      path: "/",
      port: 80,
      service: "cloudbeaver",
    },
    urlTemplate: "https://cloudbeaver.{tailnet}",
  },
  {
    category: "agents",
    dependsOn: "deploy/executor/base",
    description: "Agentic task executor — generic runs stay upstream.",
    enabled: true,
    icon: "Bot",
    name: "Executor",
    noEmbed: true,
    probe: { namespace: "agents", path: "/", port: 8080, service: "executor" },
    urlTemplate: "https://executor.{tailnet}",
  },
  {
    category: "agents",
    dependsOn: "deploy/t3code/base",
    description: "Interactive agent servers — one per replica.",
    enabled: true,
    icon: "SquareTerminal",
    name: "T3 Code",
    noEmbed: true,
    probe: {
      namespace: "agents",
      path: "/",
      port: 3773,
      service: "t3code-0",
    },
    urlTemplate: "https://t3code-0.{tailnet}",
  },
  {
    category: "knowledge",
    dependsOn: "deploy/knowledge/base",
    description:
      "Knowledge base — cited hybrid search over the homelab corpus.",
    enabled: true,
    icon: "BookOpen",
    name: "Knowledge",
    noEmbed: true,
    probe: {
      namespace: "agents",
      path: "/healthz",
      port: 3000,
      service: "knowledge-retrieval-http",
    },
    urlTemplate: "https://knowledge.{tailnet}",
  },
];
