import { podSummaryOf } from "@homelab/domain/pod";
import type { Service } from "@homelab/domain/service";

import { podFixture } from "./fake-pod.ts";

export const serviceFixture: readonly Service[] = [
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
