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
const egress = () =>
  policy.spec["egress"] as readonly NetworkPolicyEgressRule[];
const matchesLabels = (
  labels: Readonly<Record<string, string>>,
  selector: Readonly<Record<string, string>> = {}
) => Object.entries(selector).every(([key, value]) => labels[key] === value);

const allowsPod = (
  namespace: string,
  app: string,
  port: number,
  protocol: string
) => {
  return egress().some(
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
              : !peer.podSelector || namespace === policy.metadata.namespace) &&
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
  expect(egress()).toContainEqual({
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
  expect(allowsPod("hermes-desktop", "hermes-desktop", 8642, "TCP")).toBe(true);
  expect(allowsPod("agents", "hermes", 8642, "TCP")).toBe(true);
});

it.each([
  ["agents", "hermes-desktop", 8642, "TCP"],
  ["default", "hermes-desktop", 8642, "TCP"],
  ["hermes-desktop", "hermes", 8642, "TCP"],
  ["hermes-desktop", "hermes-desktop", 8080, "TCP"],
  ["hermes-desktop", "hermes-desktop", 8789, "TCP"],
  ["hermes-desktop", "hermes-desktop", 8642, "UDP"],
] as const)(
  "does not allow %s/%s on %s/%s",
  (namespace, app, port, protocol) => {
    expect(allowsPod(namespace, app, port, protocol)).toBe(false);
  }
);

it("leaves Console Actions on the legacy Hermes endpoint and bearer reference", () => {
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
  expect(actions?.env.map(({ name }) => name)).not.toContain(
    "CONSOLE_HERMES_URL"
  );
  expect(actions?.envFrom ?? []).toStrictEqual([]);
  expect(
    actions?.env.find(({ name }) => name === "CONSOLE_HERMES_API_KEY")
  ).toStrictEqual({
    name: "CONSOLE_HERMES_API_KEY",
    valueFrom: {
      secretKeyRef: {
        key: "token",
        name: "hermes-console-api",
        optional: true,
      },
    },
  });
});
