// Every cluster, storage and networking kind through the shared
// list-and-watch over a real socket, with each case pinning a field the
// pages read. The watch path is the same for all of them, so a kind that
// forgets its decoder or path fails here.
import { assert } from "vitest";

import { eventSpec } from "../../src/kinds/event.ts";
import { ingressSpec } from "../../src/kinds/ingress.ts";
import { namespaceSpec } from "../../src/kinds/namespace.ts";
import { networkPolicySpec } from "../../src/kinds/networkpolicy.ts";
import { nodeKind } from "../../src/kinds/node.ts";
import { persistentVolumeSpec } from "../../src/kinds/pv.ts";
import { pvcSpec } from "../../src/kinds/pvc.ts";
import { serviceSpec } from "../../src/kinds/service.ts";
import {
  EVENT,
  INGRESS,
  NAMESPACE,
  NETWORKPOLICY,
  NODE,
  PV,
  PVC,
  SERVICE,
} from "./fixtures.ts";
import { itKind } from "./harness.ts";

itKind(
  "events: the reason and severity survive the watch",
  eventSpec,
  EVENT,
  (event) => {
    assert.equal(event.name, "worker-x.1823a1b2");
    assert.equal(event.reason, "Started");
    assert.equal(event.type, "Normal");
    assert.equal(event.firstSeen, null);
  }
);

itKind(
  "ingresses: the tailnet identity and backends survive the watch",
  ingressSpec,
  INGRESS,
  (ingress) => {
    assert.equal(ingress.name, "console");
    assert.equal(ingress.hostname, "console.tailnet.example");
    assert.deepEqual(ingress.hosts, ["console"]);
    assert.deepEqual(ingress.tags, ["tag:k8s-operator"]);
    assert.deepEqual(ingress.backends, [
      {
        host: "console",
        path: "/",
        pathType: "Prefix",
        portName: null,
        portNumber: 8788,
        service: "console-http",
      },
    ]);
  }
);

itKind(
  "namespaces: an unset Pod Security level stays absent",
  namespaceSpec,
  NAMESPACE,
  (namespace) => {
    assert.equal(namespace.name, "sandbox");
    assert.equal(namespace.phase, "Active");
    assert.deepEqual(namespace.podSecurity, {
      audit: null,
      enforce: null,
      warn: null,
    });
  }
);

itKind(
  "networkpolicies: the declared directions survive the watch",
  networkPolicySpec,
  NETWORKPOLICY,
  (policy) => {
    assert.equal(policy.name, "default-deny-ingress");
    assert.deepEqual(policy.policyTypes, ["Ingress"]);
    assert.deepEqual(policy.ingress, []);
    assert.deepEqual(policy.podSelector, {});
  }
);

itKind(
  "nodes: the reported versions survive the watch",
  nodeKind,
  NODE,
  (node) => {
    assert.equal(node.name, "agent-1");
    assert.equal(node.versions.architecture, "amd64");
    assert.isFalse(node.unschedulable);
    assert.deepEqual(node.addresses, []);
  }
);

itKind(
  "persistentvolumes: capacity and the default reclaim policy survive the watch",
  persistentVolumeSpec,
  PV,
  (volume) => {
    assert.equal(volume.name, "pvc-hermes-data");
    assert.equal(volume.capacityBytes, 1_073_741_824);
    assert.equal(volume.reclaimPolicy, "Retain");
    assert.equal(volume.storageClass, null);
    assert.equal(volume.claim, null);
  }
);

itKind(
  "persistentvolumeclaims: the requested bytes survive the watch",
  pvcSpec,
  PVC,
  (claim) => {
    assert.equal(claim.name, "hermes-data");
    assert.equal(claim.requestedBytes, 1_073_741_824);
    assert.isUndefined(claim.phase);
    assert.isUndefined(claim.capacityBytes);
  }
);

itKind(
  "services: the API's protocol and target port defaults survive the watch",
  serviceSpec,
  SERVICE,
  (service) => {
    assert.equal(service.name, "console-http");
    assert.equal(service.type, "ClusterIP");
    assert.equal(service.clusterIp, null);
    assert.deepEqual(service.ports, [
      {
        name: "http",
        nodePort: null,
        port: 3000,
        protocol: "TCP",
        targetPort: "http",
      },
    ]);
  }
);
