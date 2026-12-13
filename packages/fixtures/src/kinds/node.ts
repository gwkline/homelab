// The fixture world's nodes as the API server returns them: one object per
// catalog machine, built from the world's own names, capacities, addresses,
// roles and readiness, so the node kind decodes fixture data exactly as it
// decodes a live cluster.
import type {
  NodeAddressType,
  NodeArchitecture,
  NodeConditionStatus,
  NodeConditionType,
  NodeOperatingSystem,
  NodeTaintEffect,
} from "@homelab/domain/node";

import { MACHINES } from "../catalog.ts";
import type { FixtureMachine } from "../types.ts";

export interface FixtureNodeObject {
  readonly metadata: {
    readonly creationTimestamp: string;
    readonly labels: Readonly<Record<string, string>>;
    readonly name: string;
  };
  readonly spec: {
    readonly taints: readonly {
      readonly effect: NodeTaintEffect;
      readonly key: string;
      readonly timeAdded: string | null;
      readonly value: string | null;
    }[];
    readonly unschedulable: boolean;
  };
  readonly status: {
    readonly addresses: readonly {
      readonly address: string;
      readonly type: NodeAddressType;
    }[];
    readonly allocatable: Readonly<Record<string, string>>;
    readonly capacity: Readonly<Record<string, string>>;
    readonly conditions: readonly {
      readonly lastHeartbeatTime: string | null;
      readonly lastTransitionTime: string | null;
      readonly message: string | null;
      readonly reason: string | null;
      readonly status: NodeConditionStatus;
      readonly type: NodeConditionType;
    }[];
    readonly nodeInfo: {
      readonly architecture: NodeArchitecture;
      readonly containerRuntimeVersion: string;
      readonly kernelVersion: string;
      readonly kubeProxyVersion: string;
      readonly kubeletVersion: string;
      readonly operatingSystem: NodeOperatingSystem;
      readonly osImage: string;
    };
  };
}

type FixtureNodeCondition = FixtureNodeObject["status"]["conditions"][number];

// The fleet's k3s versions and kubelet cadence: constants of the world, not
// clock reads, so two calls produce the same objects byte for byte.
const NODE_INFO: FixtureNodeObject["status"]["nodeInfo"] = {
  architecture: "amd64",
  containerRuntimeVersion: "containerd://2.1.5-k3s1",
  kernelVersion: "6.8.0-49-generic",
  kubeProxyVersion: "v1.36.4+k3s1",
  kubeletVersion: "v1.36.4+k3s1",
  operatingSystem: "linux",
  osImage: "Ubuntu 24.04.1 LTS",
};

const HEARTBEAT = "2026-12-08T23:58:41Z";

const readyCondition = (machine: FixtureMachine): FixtureNodeCondition => ({
  lastHeartbeatTime: HEARTBEAT,
  lastTransitionTime: machine.created,
  message: machine.ready
    ? "kubelet is posting ready status"
    : "kubelet stopped posting node status",
  reason: machine.ready ? "KubeletReady" : "NodeStatusUnknown",
  // A lost node stops reporting; Unknown is the API's own state for that.
  status: machine.ready ? "True" : "Unknown",
  type: "Ready",
});

const pressureCondition = (machine: FixtureMachine): FixtureNodeCondition => ({
  lastHeartbeatTime: HEARTBEAT,
  lastTransitionTime: machine.created,
  message: "kubelet has sufficient memory available",
  reason: "KubeletHasSufficientMemory",
  status: "False",
  type: "MemoryPressure",
});

// One catalog machine as the API would serve it: roles ride labels, a lost
// node carries the not-ready taint, and allocatable sits just under
// capacity the way a kubelet reservation does.
export const nodeObject = (machine: FixtureMachine): FixtureNodeObject => {
  const labels: Record<string, string> = { "kubernetes.io/arch": "amd64" };
  for (const role of machine.roles) {
    labels[`node-role.kubernetes.io/${role}`] = "";
  }
  return {
    metadata: {
      creationTimestamp: machine.created,
      labels,
      name: machine.name,
    },
    spec: {
      taints: machine.ready
        ? []
        : [
            {
              effect: "NoSchedule",
              key: "node.kubernetes.io/not-ready",
              timeAdded: null,
              value: null,
            },
          ],
      unschedulable: false,
    },
    status: {
      addresses: [
        { address: machine.internalIp, type: "InternalIP" },
        { address: machine.name, type: "Hostname" },
      ],
      allocatable: {
        cpu: String(Math.max(machine.cpuCores - 2, 0)),
        memory: `${Math.max(machine.memoryGiB - 4, 0) * 1024}Mi`,
        pods: "110",
      },
      capacity: {
        cpu: String(machine.cpuCores),
        memory: `${machine.memoryGiB * 1024}Mi`,
        pods: "110",
      },
      conditions: [
        readyCondition(machine),
        pressureCondition(machine),
        standardFalseCondition(
          machine,
          "DiskPressure",
          "KubeletHasNoDiskPressure"
        ),
        standardFalseCondition(
          machine,
          "PIDPressure",
          "KubeletHasSufficientPID"
        ),
        standardFalseCondition(machine, "NetworkUnavailable", "RouteCreated"),
      ],
      nodeInfo: NODE_INFO,
    },
  };
};

const standardFalseCondition = (
  machine: FixtureMachine,
  type: "DiskPressure" | "PIDPressure" | "NetworkUnavailable",
  reason: string
): FixtureNodeCondition => ({
  lastHeartbeatTime: HEARTBEAT,
  lastTransitionTime: machine.created,
  message: "node reports the condition is not present",
  reason,
  status: "False",
  type,
});

export const NODE_OBJECTS: readonly FixtureNodeObject[] =
  MACHINES.map(nodeObject);
