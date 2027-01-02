import { execFileSync } from "node:child_process";
import path from "node:path";

import type { NetworkPolicyEgressRule } from "@homelab/domain/networkpolicy";
import { beforeAll, expect, it } from "vitest";
import { parseAllDocuments } from "yaml";

interface Resource {
  readonly kind: string;
  readonly metadata: { readonly name: string; readonly namespace?: string };
  readonly spec: Record<string, unknown>;
}

let policy: Resource;
let deployment: Resource;

beforeAll(() => {
  const yaml = execFileSync("kubectl", ["kustomize", "deploy/console/base"], {
    cwd: path.join(import.meta.dirname, "../.."),
    encoding: "utf-8",
    env: { ...process.env, KUBECONFIG: "/dev/null" },
  });
  const resources = parseAllDocuments(yaml).map((document) => {
    expect(document.errors).toStrictEqual([]);
    return document.toJS() as Resource;
  });
  const actions = (kind: string) => {
    const resource = resources.find(
      (entry) =>
        entry.kind === kind && entry.metadata.name === "console-actions"
    );
    if (!resource) {
      throw new Error(`Missing ${kind}/console-actions`);
    }
    return resource;
  };
  policy = actions("NetworkPolicy");
  deployment = actions("Deployment");
});

const namespaceLabel = "kubernetes.io/metadata.name";
const egress = (networkPolicy: Resource) =>
  networkPolicy.spec["egress"] as readonly NetworkPolicyEgressRule[];
const matchesLabels = (
  labels: Readonly<Record<string, string>>,
  selector: Readonly<Record<string, string>> = {}
) => Object.entries(selector).every(([key, value]) => labels[key] === value);

const assertSupported = (rules: readonly NetworkPolicyEgressRule[]) => {
  for (const rule of rules) {
    if (rule.ports?.some(({ port }) => typeof port === "string")) {
      throw new Error("Named ports are not supported by the policy test");
    }
    if (
      rule.to?.some(
        ({ namespaceSelector, podSelector }) =>
          namespaceSelector?.matchExpressions !== undefined ||
          podSelector?.matchExpressions !== undefined
      )
    ) {
      throw new Error("matchExpressions are not supported by the policy test");
    }
  }
};

const allowsPod = (
  networkPolicy: Resource,
  namespace: string,
  app: string,
  port: number,
  protocol: string
) => {
  const rules = egress(networkPolicy);
  assertSupported(rules);
  return rules.some(
    ({ ports, to }) =>
      (!ports?.length ||
        ports.some(
          (entry) =>
            (entry.protocol ?? "TCP") === protocol &&
            (entry.port === undefined ||
              (typeof entry.port === "number" &&
                entry.port <= port &&
                port <= (entry.endPort ?? entry.port)))
        )) &&
      (!to?.length ||
        to.some(
          (peer) =>
            !peer.ipBlock &&
            (peer.namespaceSelector
              ? matchesLabels(
                  { [namespaceLabel]: namespace },
                  peer.namespaceSelector.matchLabels
                )
              : !peer.podSelector ||
                namespace === networkPolicy.metadata.namespace) &&
            matchesLabels({ app }, peer.podSelector?.matchLabels)
        ))
  );
};

it("selects Console Actions and retains both TCP 8642 routes", () => {
  expect(policy).toMatchObject({
    metadata: { namespace: "agents" },
    spec: {
      podSelector: { matchLabels: { app: "console-actions" } },
      policyTypes: expect.arrayContaining(["Egress"]),
    },
  });
  expect(egress(policy)).toContainEqual({
    ports: [{ port: 8642, protocol: "TCP" }],
    to: [
      { podSelector: { matchLabels: { app: "hermes" } } },
      {
        namespaceSelector: {
          matchLabels: { [namespaceLabel]: "hermes-desktop" },
        },
        podSelector: { matchLabels: { app: "hermes-desktop" } },
      },
    ],
  });
  expect(
    allowsPod(policy, "hermes-desktop", "hermes-desktop", 8642, "TCP")
  ).toBe(true);
  expect(allowsPod(policy, "agents", "hermes", 8642, "TCP")).toBe(true);
});

it.each([
  ["agents", "hermes-desktop", 8642, "TCP"],
  ["default", "hermes-desktop", 8642, "TCP"],
  ["hermes-desktop", "hermes", 8642, "TCP"],
  ["hermes-desktop", "hermes-desktop", 8080, "TCP"],
  ["hermes-desktop", "hermes-desktop", 8789, "TCP"],
  ["hermes-desktop", "hermes-desktop", 9120, "TCP"],
  ["hermes-desktop", "hermes-desktop", 8642, "UDP"],
] as const)(
  "does not allow %s/%s on %s/%s",
  (namespace, app, port, protocol) => {
    expect(allowsPod(policy, namespace, app, port, protocol)).toBe(false);
  }
);

const unsupportedRules = [
  {
    expectedError: "Named ports",
    name: "named webapp port",
    rule: { ports: [{ port: "webapp", protocol: "TCP" }] },
  },
  {
    expectedError: "matchExpressions",
    name: "namespaceSelector NotIn",
    rule: {
      to: [
        {
          namespaceSelector: {
            matchExpressions: [
              {
                key: namespaceLabel,
                operator: "NotIn",
                values: ["hermes-desktop"],
              },
            ],
          },
        },
      ],
    },
  },
  {
    expectedError: "matchExpressions",
    name: "podSelector NotIn",
    rule: {
      to: [
        {
          podSelector: {
            matchExpressions: [
              { key: "app", operator: "NotIn", values: ["hermes-desktop"] },
            ],
          },
        },
      ],
    },
  },
] satisfies readonly {
  readonly expectedError: string;
  readonly name: string;
  readonly rule: NetworkPolicyEgressRule;
}[];

it.each(unsupportedRules)(
  "rejects unsupported $name",
  ({ expectedError, rule }) => {
    const fixture = {
      ...policy,
      spec: { ...policy.spec, egress: [...egress(policy), rule] },
    };
    expect(() =>
      allowsPod(fixture, "hermes-desktop", "hermes-desktop", 8642, "TCP")
    ).toThrow(expectedError);
  }
);

it("pairs the desktop endpoint with its required bearer for Console Actions", () => {
  const template = deployment.spec["template"] as {
    readonly spec: {
      readonly containers: readonly {
        readonly name: string;
        readonly env: readonly { readonly name: string }[];
        readonly envFrom?: readonly unknown[];
      }[];
    };
  };
  const actions = template.spec.containers.find(
    ({ name }) => name === "console-actions"
  );
  expect(
    actions?.env.filter(({ name }) => name === "CONSOLE_HERMES_URL")
  ).toStrictEqual([
    {
      name: "CONSOLE_HERMES_URL",
      value: "http://hermes-desktop-api.hermes-desktop.svc.cluster.local:8642",
    },
  ]);
  expect(actions?.envFrom ?? []).toStrictEqual([]);
  expect(
    actions?.env.find(({ name }) => name === "CONSOLE_HERMES_API_KEY")
  ).toStrictEqual({
    name: "CONSOLE_HERMES_API_KEY",
    valueFrom: {
      secretKeyRef: {
        key: "token",
        name: "hermes-desktop-console-api",
        optional: false,
      },
    },
  });
});
