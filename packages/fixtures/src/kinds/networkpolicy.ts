import type { NetworkPolicy } from "@homelab/domain/networkpolicy";

// The NetworkPolicies the fixture world enforces, projected exactly as the
// console's decoder projects a live object: the default-deny baselines, the
// workloads' narrower egress allowlists and the one front door that admits a
// tailnet proxy. A policy with no rule of a declared direction carries an
// empty list there, and a selector the API omits stays absent.

// The workloads whose own egress policy replaces the agents baseline, so the
// baseline's selector leaves them out; policies are additive and this list is
// the exclusion, not a separate rule.
const narrower = [
  "cloudbeaver",
  "executor",
  "grafana",
  "headlamp",
  "hermes",
  "knowledge-embedder",
  "knowledge-ingest",
  "knowledge-retrieval",
  "t3code",
];

// Everything public egress must not reach: the node LAN, link-local metadata
// and the tailnet.
const notPublic = [
  "10.0.0.0/8",
  "172.16.0.0/12",
  "192.168.0.0/16",
  "169.254.0.0/16",
  "100.64.0.0/10",
];

export const NETWORK_POLICIES: readonly NetworkPolicy[] = [
  {
    created: "2026-11-19T18:24:07Z",
    egress: [],
    ingress: [],
    name: "default-deny-ingress",
    namespace: "agents",
    podSelector: {},
    policyTypes: ["Ingress"],
  },
  {
    created: "2026-12-01T10:04:00Z",
    egress: [],
    ingress: [
      {
        from: [
          {
            namespaceSelector: {
              matchLabels: { "kubernetes.io/metadata.name": "tailscale" },
            },
            podSelector: {
              matchLabels: {
                "tailscale.com/parent-resource": "panel",
                "tailscale.com/parent-resource-ns": "agents",
                "tailscale.com/parent-resource-type": "ingress",
              },
            },
          },
        ],
        ports: [{ port: 3001, protocol: "TCP" }],
      },
      {
        from: [
          { podSelector: { matchLabels: { app: "factory-stats-snapshot" } } },
        ],
        ports: [{ port: 3000, protocol: "TCP" }],
      },
      {
        from: [{ podSelector: { matchLabels: { app: "executor" } } }],
        ports: [{ port: 3000, protocol: "TCP" }],
      },
    ],
    name: "allow-tailscale-to-panel",
    namespace: "agents",
    podSelector: { matchLabels: { app: "panel" } },
    policyTypes: ["Ingress"],
  },
  {
    created: "2026-11-19T18:24:07Z",
    egress: [
      {
        ports: [
          { port: 53, protocol: "UDP" },
          { port: 53, protocol: "TCP" },
        ],
        to: [
          {
            namespaceSelector: {
              matchLabels: { "kubernetes.io/metadata.name": "kube-system" },
            },
            podSelector: { matchLabels: { "k8s-app": "kube-dns" } },
          },
        ],
      },
      {
        to: [
          { ipBlock: { cidr: "10.42.0.0/16" } },
          { ipBlock: { cidr: "10.43.0.0/16" } },
        ],
      },
      { to: [{ ipBlock: { cidr: "0.0.0.0/0", except: notPublic } }] },
    ],
    ingress: [],
    name: "agents-egress-default",
    namespace: "agents",
    podSelector: {
      matchExpressions: [{ key: "app", operator: "NotIn", values: narrower }],
    },
    policyTypes: ["Egress"],
  },
  {
    created: "2026-11-19T18:24:07Z",
    egress: [
      {
        ports: [
          { port: 53, protocol: "UDP" },
          { port: 53, protocol: "TCP" },
        ],
        to: [
          {
            namespaceSelector: {
              matchLabels: { "kubernetes.io/metadata.name": "kube-system" },
            },
            podSelector: { matchLabels: { "k8s-app": "kube-dns" } },
          },
        ],
      },
      {
        ports: [{ port: 4788, protocol: "TCP" }],
        to: [{ podSelector: { matchLabels: { app: "executor" } } }],
      },
      {
        ports: [{ port: 3000, protocol: "TCP" }],
        to: [{ podSelector: { matchLabels: { app: "knowledge-retrieval" } } }],
      },
      { to: [{ ipBlock: { cidr: "0.0.0.0/0", except: notPublic } }] },
    ],
    ingress: [],
    name: "hermes-egress",
    namespace: "agents",
    podSelector: { matchLabels: { app: "hermes" } },
    policyTypes: ["Egress"],
  },
  {
    created: "2026-11-19T18:24:07Z",
    egress: [
      {
        ports: [
          { port: 53, protocol: "UDP" },
          { port: 53, protocol: "TCP" },
        ],
        to: [
          {
            namespaceSelector: {
              matchLabels: { "kubernetes.io/metadata.name": "kube-system" },
            },
            podSelector: { matchLabels: { "k8s-app": "kube-dns" } },
          },
        ],
      },
      { to: [{ ipBlock: { cidr: "0.0.0.0/0", except: notPublic } }] },
    ],
    ingress: [],
    name: "sandbox-egress-public-only",
    namespace: "sandbox",
    podSelector: {
      matchExpressions: [
        { key: "factory.gwkline.io/profile", operator: "DoesNotExist" },
        {
          key: "factory.gwkline.io/component",
          operator: "NotIn",
          values: ["orchestrator"],
        },
        {
          key: "app.kubernetes.io/name",
          operator: "NotIn",
          values: ["egress-canary"],
        },
      ],
    },
    policyTypes: ["Egress"],
  },
];
