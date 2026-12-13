import type { Machine } from "@homelab/domain/machine";
import type { Namespace } from "@homelab/domain/namespace";

const fullCapacity = { cores: 32, memoryGiB: 64 };

export const machineFixture = (
  name: string,
  ready: boolean,
  capacities: { cores: number; memoryGiB: number } = fullCapacity
): Machine => ({
  arch: "amd64",
  conditions: [
    {
      lastTransitionTime: ready
        ? "2026-11-01T09:02:00Z"
        : "2026-12-08T22:41:00Z",
      status: ready ? "True" : "Unknown",
      type: "Ready",
    },
    {
      lastTransitionTime: "2026-11-01T09:02:00Z",
      status: "False",
      type: "MemoryPressure",
    },
    {
      lastTransitionTime: "2026-11-01T09:02:00Z",
      status: "False",
      type: "DiskPressure",
    },
    {
      lastTransitionTime: "2026-11-01T09:02:00Z",
      status: "False",
      type: "PIDPressure",
    },
    {
      lastTransitionTime: "2026-11-01T09:02:00Z",
      status: "False",
      type: "NetworkUnavailable",
    },
  ],
  cordoned: false,
  cpuCores: capacities.cores,
  created: "2026-11-01T09:00:00Z",
  internalIp: `10.0.0.${
    { "agent-1": 11, "agent-2": 12, "agent-3": 13, "build-1": 14, server: 10 }[
      name
    ] ?? 15
  }`,
  kernelVersion: "6.8.0-49-generic",
  kubeletVersion: "v1.36.4+k3s1",
  memoryBytes: capacities.memoryGiB * 1_073_741_824,
  name,
  os: "Ubuntu 24.04.1 LTS",
  podCapacity: 110,
  ready,
  roles: name === "server" ? ["control-plane"] : ["agent"],
});

export const initialNamespaces: readonly Namespace[] = [
  {
    created: "2026-11-19T18:24:07Z",
    labels: {
      "pod-security.kubernetes.io/audit": "restricted",
      "pod-security.kubernetes.io/enforce": "restricted",
      "pod-security.kubernetes.io/warn": "restricted",
    },
    name: "agents",
    phase: "Active",
    podSecurity: {
      audit: "restricted",
      enforce: "restricted",
      warn: "restricted",
    },
  },
  {
    created: "2026-10-07T18:18:41Z",
    labels: { "pod-security.kubernetes.io/enforce": "privileged" },
    name: "kube-system",
    phase: "Active",
    podSecurity: { audit: null, enforce: "privileged", warn: null },
  },
  {
    created: "2026-11-06T09:12:55Z",
    labels: {
      "pod-security.kubernetes.io/audit": "restricted",
      "pod-security.kubernetes.io/enforce": "baseline",
      "pod-security.kubernetes.io/warn": "restricted",
    },
    name: "cosign-system",
    phase: "Active",
    podSecurity: {
      audit: "restricted",
      enforce: "baseline",
      warn: "restricted",
    },
  },
  {
    created: "2026-11-24T07:03:20Z",
    labels: {
      "pod-security.kubernetes.io/audit": "restricted",
      "pod-security.kubernetes.io/enforce": "restricted",
      "pod-security.kubernetes.io/warn": "restricted",
    },
    name: "sandbox",
    phase: "Active",
    podSecurity: {
      audit: "restricted",
      enforce: "restricted",
      warn: "restricted",
    },
  },
  {
    created: "2026-12-01T00:00:00Z",
    labels: {},
    name: "empty-fixture",
    phase: "Active",
    podSecurity: { audit: null, enforce: null, warn: null },
  },
];
