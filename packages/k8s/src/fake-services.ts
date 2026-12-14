import type { Ingress } from "@homelab/domain/ingress";
import { podSummaryOf } from "@homelab/domain/pod";
import type { Service } from "@homelab/domain/service";

import { podFixture } from "./fake-pod.ts";

export const serviceFixture: readonly Service[] = [
  {
    clusterIp: "10.96.0.21",
    clusterIps: ["10.96.0.21"],
    created: "2026-11-02T09:00:00Z",
    externalIps: [],
    externalName: null,
    externalTrafficPolicy: null,
    internalTrafficPolicy: "Cluster",
    ipFamilies: ["IPv4"],
    ipFamilyPolicy: "SingleStack",
    loadBalancer: [],
    name: "panel",
    namespace: "sandbox",
    ports: [
      {
        name: "web",
        nodePort: null,
        port: 8081,
        protocol: "TCP",
        targetPort: 8081,
      },
    ],
    selector: { "app.kubernetes.io/name": "sandbox-panel" },
    sessionAffinity: "None",
    type: "ClusterIP",
  },
  {
    clusterIp: "10.96.0.20",
    clusterIps: ["10.96.0.20"],
    created: "2026-11-02T09:00:00Z",
    externalIps: [],
    externalName: null,
    externalTrafficPolicy: null,
    internalTrafficPolicy: "Cluster",
    ipFamilies: ["IPv4"],
    ipFamilyPolicy: "SingleStack",
    loadBalancer: [],
    name: "panel",
    namespace: "agents",
    ports: [
      {
        name: "web",
        nodePort: null,
        port: 80,
        protocol: "TCP",
        targetPort: 8080,
      },
      {
        name: "metrics",
        nodePort: null,
        port: 9090,
        protocol: "TCP",
        targetPort: 9090,
      },
    ],
    selector: { "app.kubernetes.io/name": "panel" },
    sessionAffinity: "None",
    type: "ClusterIP",
  },
  {
    clusterIp: "None",
    clusterIps: ["None"],
    created: "2026-11-02T09:00:00Z",
    externalIps: [],
    externalName: null,
    externalTrafficPolicy: null,
    internalTrafficPolicy: "Cluster",
    ipFamilies: ["IPv4"],
    ipFamilyPolicy: "SingleStack",
    loadBalancer: [],
    name: "panel-headless",
    namespace: "agents",
    ports: [],
    selector: { "app.kubernetes.io/name": "no-match" },
    sessionAffinity: "None",
    type: "ClusterIP",
  },
  {
    clusterIp: null,
    clusterIps: [],
    created: "2026-11-02T09:00:00Z",
    externalIps: [],
    externalName: "fixture.internal",
    externalTrafficPolicy: null,
    internalTrafficPolicy: null,
    ipFamilies: [],
    ipFamilyPolicy: null,
    loadBalancer: [],
    name: "external-alias",
    namespace: "sandbox",
    ports: [],
    selector: {},
    sessionAffinity: "None",
    type: "ExternalName",
  },
];
export const selectorPod = {
  ...podSummaryOf(
    podFixture(
      "panel",
      "agents",
      "server",
      "Running",
      null,
      0,
      "2026-11-02T09:00:00Z"
    )
  ),
  labels: { "app.kubernetes.io/name": "panel" },
};
const sandboxSelectorPod = {
  ...selectorPod,
  labels: { "app.kubernetes.io/name": "sandbox-panel" },
  name: "panel",
  namespace: "sandbox",
};
export const serviceSelectorPods = [selectorPod, sandboxSelectorPod] as const;

export const ingressFixture: readonly Ingress[] = [
  {
    backends: [
      {
        host: "panel.example.test",
        path: "/api",
        pathType: "Prefix",
        portName: "web",
        portNumber: null,
        service: "panel",
      },
      {
        host: "panel.example.test",
        path: "/metrics",
        pathType: "Exact",
        portName: null,
        portNumber: 9090,
        service: "panel",
      },
      {
        host: "panel.example.test",
        path: "/bad-port",
        pathType: "Exact",
        portName: null,
        portNumber: 8080,
        service: "panel",
      },
    ],
    created: "2026-11-02T09:00:00Z",
    hostname: null,
    hosts: ["panel.example.test"],
    ingressClass: "tailscale",
    name: "panel-front-door",
    namespace: "agents",
    tags: [],
  },
  {
    backends: [
      {
        host: "sandbox.example.test",
        path: "/",
        pathType: "Prefix",
        portName: null,
        portNumber: 8081,
        service: "panel",
      },
    ],
    created: "2026-11-02T09:00:00Z",
    hostname: null,
    hosts: ["sandbox.example.test"],
    ingressClass: "tailscale",
    name: "sandbox-panel-front-door",
    namespace: "sandbox",
    tags: [],
  },
  {
    backends: [
      {
        host: "unmapped.example.test",
        path: "/",
        pathType: "Prefix",
        portName: null,
        portNumber: 80,
        service: "missing-backend",
      },
    ],
    created: "2026-11-02T09:00:00Z",
    hostname: null,
    hosts: ["unmapped.example.test"],
    ingressClass: "tailscale",
    name: "unmapped-front-door",
    namespace: "agents",
    tags: [],
  },
];
