import { it } from "@effect/vitest";
import { Result, Schema } from "effect";
import { assert } from "vitest";

import {
  NetworkPolicy,
  NetworkPolicyJson,
  networkPolicyFromJson,
} from "../src/networkpolicy.ts";

const decode = Schema.decodeUnknownResult(NetworkPolicyJson);
const encode = Schema.encodeSync(NetworkPolicy);

const project = (sample: unknown) =>
  networkPolicyFromJson(Result.getOrThrow(decode(sample)));

// The workloads that opt out of the baseline egress policy by carrying their
// own narrower one, and the private ranges excluded from public egress.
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
const notLan = [
  "10.0.0.0/8",
  "172.16.0.0/12",
  "192.168.0.0/16",
  "169.254.0.0/16",
  "100.64.0.0/10",
];

// The NetworkPolicies this cluster applies, shaped as the API returns them.
// The live API is unreachable from this host (the SP-25 refusal), so the
// committed manifests under deploy/ are the ground truth and the timestamps
// stand in for the API's creationTimestamp on those objects.
const defaultDeny = {
  apiVersion: "networking.k8s.io/v1",
  kind: "NetworkPolicy",
  metadata: {
    creationTimestamp: "2026-11-19T18:24:07Z",
    name: "default-deny-ingress",
    namespace: "agents",
    uid: "0a1b2c3d-4e5f-6a7b-8c9d-0e1f2a3b4c5d",
  },
  spec: { podSelector: {}, policyTypes: ["Ingress"] },
} as const;

const agentsEgressDefault = {
  apiVersion: "networking.k8s.io/v1",
  kind: "NetworkPolicy",
  metadata: {
    creationTimestamp: "2026-11-19T18:24:07Z",
    name: "agents-egress-default",
    namespace: "agents",
  },
  spec: {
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
      { to: [{ ipBlock: { cidr: "0.0.0.0/0", except: notLan } }] },
    ],
    podSelector: {
      matchExpressions: [{ key: "app", operator: "NotIn", values: narrower }],
    },
    policyTypes: ["Egress"],
  },
} as const;

const panelIngress = {
  apiVersion: "networking.k8s.io/v1",
  kind: "NetworkPolicy",
  metadata: {
    creationTimestamp: "2026-12-01T10:04:00Z",
    name: "allow-tailscale-to-panel",
    namespace: "agents",
  },
  spec: {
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
    podSelector: { matchLabels: { app: "panel" } },
    policyTypes: ["Ingress"],
  },
} as const;

// An admission webhook is called by the API server, which is not a pod, so
// its rule names no source and admits every one on the port.
const webhook = {
  apiVersion: "networking.k8s.io/v1",
  kind: "NetworkPolicy",
  metadata: {
    creationTimestamp: "2026-10-07T18:18:41Z",
    name: "allow-webhook",
    namespace: "external-secrets",
  },
  spec: {
    ingress: [{ ports: [{ port: 10_250, protocol: "TCP" }] }],
    podSelector: {
      matchLabels: { "app.kubernetes.io/name": "external-secrets-webhook" },
    },
    policyTypes: ["Ingress"],
  },
} as const;

const samples = [defaultDeny, agentsEgressDefault, panelIngress, webhook];

it("decodes the NetworkPolicies this cluster applies", () => {
  for (const sample of samples) {
    assert.isTrue(Result.isSuccess(decode(sample)), sample.metadata.name);
  }
});

it("an empty pod selector and no rules decode to a default-deny policy", () => {
  assert.deepEqual(project(defaultDeny), {
    created: "2026-11-19T18:24:07Z",
    egress: [],
    ingress: [],
    name: "default-deny-ingress",
    namespace: "agents",
    podSelector: {},
    policyTypes: ["Ingress"],
  });
});

it("an egress policy keeps its selector expression and CIDR exceptions", () => {
  const decoded = project(agentsEgressDefault);
  assert.deepEqual(decoded.podSelector.matchExpressions, [
    { key: "app", operator: "NotIn", values: narrower },
  ]);
  assert.deepEqual(decoded.egress[2]?.to?.[0]?.ipBlock, {
    cidr: "0.0.0.0/0",
    except: notLan,
  });
  assert.deepEqual(decoded.egress[1]?.to, [
    { ipBlock: { cidr: "10.42.0.0/16" } },
    { ipBlock: { cidr: "10.43.0.0/16" } },
  ]);
});

it("one peer can select a namespace and pods inside it at once", () => {
  const decoded = project(panelIngress);
  assert.deepEqual(decoded.ingress[0]?.from?.[0], {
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
  });
  assert.equal(decoded.ingress.length, 3);
});

it("a rule with no sources admits every source, and absence stays absent", () => {
  const [rule] = project(webhook).ingress;
  assert.deepEqual(rule, { ports: [{ port: 10_250, protocol: "TCP" }] });
  assert.isDefined(rule);
  assert.isFalse("from" in rule);
  const port = rule?.ports?.[0];
  assert.isDefined(port);
  assert.isFalse("endPort" in port);
  const peer = project(panelIngress).ingress[1]?.from?.[0];
  assert.isDefined(peer);
  assert.isFalse("ipBlock" in peer);
  assert.isFalse("namespaceSelector" in peer);
});

it("a policy type or selector operator outside the API's sets is rejected", () => {
  for (const sample of [
    {
      ...defaultDeny,
      spec: { ...defaultDeny.spec, policyTypes: ["Ingress", "Both"] },
    },
    {
      ...agentsEgressDefault,
      spec: {
        ...agentsEgressDefault.spec,
        podSelector: {
          matchExpressions: [{ key: "app", operator: "Equals", values: [] }],
        },
      },
    },
  ]) {
    assert.isTrue(Result.isFailure(decode(sample)));
  }
});

it("a port protocol outside the API's set is rejected", () => {
  for (const protocol of ["ICMP", "tcp", "Tcp"]) {
    const sample = {
      ...webhook,
      spec: {
        ...webhook.spec,
        ingress: [{ ports: [{ port: 10_250, protocol }] }],
      },
    };
    assert.isTrue(Result.isFailure(decode(sample)), protocol);
  }
});

it("an impossible port is an issue, never clamped into range", () => {
  for (const port of [0, 65_536, -1, 1.5]) {
    const sample = {
      ...webhook,
      spec: {
        ...webhook.spec,
        ingress: [{ ports: [{ port, protocol: "TCP" }] }],
      },
    };
    assert.isTrue(Result.isFailure(decode(sample)), String(port));
  }
});

it("a missing required field is rejected", () => {
  for (const sample of [
    { ...defaultDeny, metadata: { ...defaultDeny.metadata, name: undefined } },
    {
      ...defaultDeny,
      metadata: { ...defaultDeny.metadata, namespace: undefined },
    },
    {
      ...defaultDeny,
      metadata: { ...defaultDeny.metadata, creationTimestamp: undefined },
    },
    { ...defaultDeny, spec: { ...defaultDeny.spec, podSelector: undefined } },
    { ...defaultDeny, spec: { ...defaultDeny.spec, policyTypes: undefined } },
    { ...defaultDeny, spec: undefined },
  ]) {
    assert.isTrue(Result.isFailure(decode(sample)));
  }
});

it("NetworkPolicies round-trip through decode and encode", () => {
  for (const sample of samples) {
    const projected = project(sample);
    assert.deepEqual(encode(projected), projected);
  }
});
