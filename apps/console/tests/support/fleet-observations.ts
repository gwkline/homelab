import type { FleetInventory } from "@homelab/domain/fleet";

import type { FleetObservations } from "../../server/src/fleet-observations.ts";

const ready = { status: "True", type: "Ready" } as const;
const metadata = (name: string) => ({ name, namespace: "demo", uid: name });
const owner = (kind: string, name: string) => ({
  controller: true,
  kind,
  name,
  uid: name,
});
const pod = (
  name: string,
  nodeName: string,
  replicaSet: string
): FleetObservations["pods"][number] => ({
  metadata: {
    ...metadata(name),
    ownerReferences: [owner("ReplicaSet", replicaSet)],
  },
  spec: {
    containers: [{ resources: { requests: { cpu: "250m", memory: "128Mi" } } }],
    nodeName,
  },
  status: { conditions: [ready], phase: "Running" },
});

export const syntheticFleet = (now: number): FleetObservations => {
  const seen = new Date(now - 15_000).toISOString();
  const nodes = ["agent-1", "agent-2"].map((name) => ({
    metadata: {
      labels: {
        "kubernetes.io/hostname": name,
        ...(name === "agent-1"
          ? { "node-role.kubernetes.io/control-plane": "" }
          : {}),
      },
      name,
    },
    spec: {},
    status: {
      allocatable: {
        cpu: name === "agent-1" ? "3500m" : "500m",
        memory: "8Gi",
      },
      conditions: [ready],
    },
  }));
  const archive = pod("archive-one", "agent-1", "archive-set");
  return {
    claims: [
      {
        metadata: metadata("archive-data"),
        spec: { volumeName: "archive-disk" },
        status: { capacity: { storage: "8Gi" }, phase: "Bound" },
      },
    ],
    deployments: ["mirror", "archive", "replica"].map((name) => ({
      metadata: metadata(name),
    })),
    endpointSlices: [
      {
        endpoints: [
          {
            conditions: { ready: true },
            nodeName: "agent-1",
            targetRef: { kind: "Pod", uid: "archive-one" },
          },
        ],
        metadata: {
          ...metadata("archive-endpoints"),
          labels: { "kubernetes.io/service-name": "archive" },
        },
      },
      {
        endpoints: [
          {
            conditions: { ready: true },
            nodeName: "agent-1",
            targetRef: { kind: "Pod", uid: "mirror-one" },
          },
          {
            conditions: { ready: true },
            nodeName: "agent-2",
            targetRef: { kind: "Pod", uid: "mirror-two" },
          },
        ],
        metadata: {
          ...metadata("mirror-endpoints"),
          labels: { "kubernetes.io/service-name": "mirror" },
        },
      },
    ],
    ingresses: [
      {
        metadata: metadata("archive-route"),
        spec: { defaultBackend: { service: { name: "archive" } } },
      },
    ],
    leases: nodes.map(({ metadata: { name } }) => ({
      metadata: { name },
      spec: { renewTime: seen },
    })),
    nodes,
    pods: [
      pod("replica-one", "agent-1", "replica-set"),
      pod("replica-two", "agent-1", "replica-set"),
      pod("mirror-one", "agent-1", "mirror-set"),
      pod("mirror-two", "agent-2", "mirror-set"),
      {
        ...archive,
        spec: {
          ...archive.spec,
          initContainers: [
            {
              resources: { requests: { cpu: "50m", memory: "32Mi" } },
              restartPolicy: "Always",
            },
            { resources: { requests: { cpu: "400m", memory: "256Mi" } } },
          ],
          overhead: { cpu: "25m", memory: "32Mi" },
          volumes: [{ persistentVolumeClaim: { claimName: "archive-data" } }],
        },
      },
      {
        ...pod("done", "agent-1", "archive-set"),
        status: { phase: "Succeeded" },
      },
    ],
    replicaSets: ["mirror", "archive", "replica"].map((name) => ({
      metadata: {
        ...metadata(`${name}-set`),
        ownerReferences: [owner("Deployment", name)],
      },
    })),
    services: ["mirror", "archive"].map((name) => ({
      metadata: metadata(name),
    })),
    statefulSets: [],
    volumes: [
      {
        metadata: { name: "archive-disk" },
        spec: {
          capacity: { storage: "10Gi" },
          local: { path: "/mnt/synthetic/hidden-volume" },
          nodeAffinity: {
            required: {
              nodeSelectorTerms: [
                {
                  matchExpressions: [
                    {
                      key: "kubernetes.io/hostname",
                      operator: "In",
                      values: ["agent-1"],
                    },
                  ],
                },
              ],
            },
          },
        },
      },
    ],
  };
};

export const syntheticInventory = {
  hosts: ["wifi-one", "wifi-two"].map((id) => ({
    approvedRoles: ["worker"],
    availability: "intermittent",
    expectedK3sRole: "worker",
    filesystems: [],
    hardwareId: "synthetic-hidden-hardware",
    id,
    membership: "candidate",
    pinnedExceptions: [],
    privateAddress: "192.0.2.42",
    state: "pending",
    workloadTrustBoundaries: [],
  })),
  schemaVersion: "1",
} satisfies FleetInventory;
