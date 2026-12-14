import type { Ingress } from "@homelab/domain/ingress";

// The Ingresses the fixture world fronts its agent Services with: the real
// Tailscale front doors the deploy manifests declare, projected exactly as
// the console's decoder projects a live object. The operator has provisioned
// every proxy, so each carries the hostname it assigned and the MagicDNS host
// from spec.tls; the tags come from the shared operator annotation.
export const INGRESSES: readonly Ingress[] = [
  {
    backends: [
      {
        host: null,
        path: null,
        pathType: null,
        portName: null,
        portNumber: 8788,
        service: "console-http",
      },
    ],
    created: "2026-11-19T10:04:00Z",
    hostname: "console.tailtest.example",
    hosts: ["console"],
    ingressClass: "tailscale",
    name: "console",
    namespace: "agents",
    tags: ["tag:k8s-operator"],
  },
  {
    backends: [
      {
        host: null,
        path: null,
        pathType: null,
        portName: null,
        portNumber: 3000,
        service: "knowledge-retrieval-http",
      },
    ],
    created: "2026-11-05T09:05:00Z",
    hostname: "knowledge.tailtest.example",
    hosts: ["knowledge"],
    ingressClass: "tailscale",
    name: "knowledge",
    namespace: "agents",
    tags: ["tag:k8s-operator"],
  },
  {
    backends: [
      {
        host: null,
        path: null,
        pathType: null,
        portName: null,
        portNumber: 80,
        service: "grafana",
      },
    ],
    created: "2026-11-23T06:38:19Z",
    hostname: "grafana.tailtest.example",
    hosts: ["grafana"],
    ingressClass: "tailscale",
    name: "grafana",
    namespace: "agents",
    tags: ["tag:k8s-operator"],
  },
  {
    backends: [
      {
        host: null,
        path: null,
        pathType: null,
        portName: null,
        portNumber: 80,
        service: "headlamp",
      },
    ],
    created: "2026-11-24T07:03:20Z",
    hostname: "headlamp.tailtest.example",
    hosts: ["headlamp"],
    ingressClass: "tailscale",
    name: "headlamp",
    namespace: "agents",
    tags: ["tag:k8s-operator"],
  },
  {
    backends: [
      {
        host: null,
        path: null,
        pathType: null,
        portName: null,
        portNumber: 80,
        service: "cloudbeaver",
      },
    ],
    created: "2026-11-22T10:07:44Z",
    hostname: "cloudbeaver.tailtest.example",
    hosts: ["cloudbeaver"],
    ingressClass: "tailscale",
    name: "cloudbeaver",
    namespace: "agents",
    tags: ["tag:k8s-operator"],
  },
  {
    // The per-pod front door a StatefulSet replica gets: one Ingress per
    // ordinal, named after the pod it targets, so the console sees it as its
    // own tailnet host rather than a shared Service.
    backends: [
      {
        host: null,
        path: null,
        pathType: null,
        portName: null,
        portNumber: 3773,
        service: "t3code-0",
      },
    ],
    created: "2026-11-20T19:41:08Z",
    hostname: "t3code-0.tailtest.example",
    hosts: ["t3code-0"],
    ingressClass: "tailscale",
    name: "t3code-0",
    namespace: "agents",
    tags: ["tag:k8s-operator"],
  },
  {
    backends: [
      {
        host: null,
        path: null,
        pathType: null,
        portName: null,
        portNumber: 3773,
        service: "t3code-desktop-0",
      },
    ],
    created: "2026-11-25T18:02:44Z",
    hostname: "t3code-desktop-0.tailtest.example",
    hosts: ["t3code-desktop-0"],
    ingressClass: "tailscale",
    name: "t3code-desktop-0",
    namespace: "agents",
    tags: ["tag:k8s-operator"],
  },
];
