import { execFileSync } from "node:child_process";
import path from "node:path";

import { beforeAll, expect, it } from "vitest";

import { deployerTargets } from "../../tools/apps-iac/src/deployer-boundary.ts";
import type { K8sObject } from "./verify-checks.ts";
import { checkTailnetExposure, parseRenderedYaml } from "./verify-checks.ts";

const root = path.join(import.meta.dirname, "../..");
const trial = "deploy/hermes/trial/desktop";
const standalone = "deploy/hermes/trial/desktop-standalone-ingress";
const name = "hermes-desktop";
const gateway = "hermes-desktop-gateway";

const render = (directory: string) =>
  parseRenderedYaml(
    execFileSync("kubectl", ["kustomize", directory], {
      cwd: root,
      encoding: "utf-8",
      env: { ...process.env, KUBECONFIG: "/dev/null" },
    })
  );

const findResource = (docs: readonly K8sObject[], kind: string, id: string) => {
  const matches = docs.filter(
    (doc) =>
      doc.kind === kind &&
      doc.metadata?.name === id &&
      doc.metadata.namespace === name
  );
  const [match] = matches;
  if (!match || matches.length !== 1) {
    throw new Error(`Expected one ${kind}/${name}, found ${matches.length}`);
  }
  return match;
};

const isPatched = ({ kind, metadata }: K8sObject) =>
  metadata?.namespace === name &&
  ((kind === "Ingress" && metadata.name === name) ||
    (kind === "NetworkPolicy" && metadata.name === gateway));

let base: K8sObject[];
let overlay: K8sObject[];

beforeAll(() => {
  base = render(trial);
  overlay = render(standalone);
});

it("renders only private standalone Tailscale HTTPS for the webapp", () => {
  expect(checkTailnetExposure(overlay)).toStrictEqual([]);
  const ingress = findResource(overlay, "Ingress", name);
  expect(ingress.metadata?.annotations).toStrictEqual({
    "tailscale.com/tags": "tag:k8s-operator",
  });
  expect(ingress.spec).toStrictEqual({
    defaultBackend: {
      service: { name: "hermes-desktop-webapp", port: { number: 9120 } },
    },
    ingressClassName: "tailscale",
    tls: [{ hosts: [name] }],
  });
  expect(JSON.stringify(ingress)).not.toMatch(/\.ts\.net|funnel/u);
  expect(JSON.stringify(overlay)).not.toMatch(
    /tailscale\.com\/proxy-group|homelab-ingress|proxygroup/iu
  );
});

it("admits only the named standalone proxy for web traffic and preserves the other policies", () => {
  const namespaceSelector = (namespace: string) => ({
    matchLabels: { "kubernetes.io/metadata.name": namespace },
  });
  const baseGateway = findResource(base, "NetworkPolicy", gateway);
  expect(findResource(overlay, "NetworkPolicy", gateway)).toStrictEqual({
    ...baseGateway,
    spec: {
      ...baseGateway.spec,
      ingress: [
        {
          from: [
            {
              namespaceSelector: namespaceSelector("tailscale"),
              podSelector: {
                matchLabels: {
                  "tailscale.com/parent-resource": name,
                  "tailscale.com/parent-resource-ns": name,
                  "tailscale.com/parent-resource-type": "ingress",
                },
              },
            },
          ],
          ports: [{ port: 9120, protocol: "TCP" }],
        },
        {
          from: [
            {
              namespaceSelector: namespaceSelector("agents"),
              podSelector: { matchLabels: { app: "console-actions" } },
            },
          ],
          ports: [{ port: 8642, protocol: "TCP" }],
        },
      ],
    },
  });
  expect(
    findResource(overlay, "NetworkPolicy", "default-deny").spec
  ).toStrictEqual({ podSelector: {}, policyTypes: ["Ingress", "Egress"] });
  expect(overlay.filter((doc) => !isPatched(doc))).toStrictEqual(
    base.filter((doc) => !isPatched(doc))
  );
  for (const { kind, spec } of overlay) {
    if (
      ["Deployment", "Service", "Ingress", "NetworkPolicy"].includes(kind ?? "")
    ) {
      expect(JSON.stringify(spec)).not.toMatch(/\b8789\b/u);
    }
  }
});

it("leaves the ProxyGroup trial as the default and keeps both trials out of home and the deployer", () => {
  expect(
    findResource(base, "Ingress", name).metadata?.annotations
  ).toStrictEqual({
    "tailscale.com/proxy-group": "homelab-ingress",
    "tailscale.com/tags": "tag:k8s-operator",
  });
  expect(
    render("clusters/home").filter(
      ({ metadata }) => metadata?.name === name || metadata?.namespace === name
    )
  ).toStrictEqual([]);
  expect(Object.keys(deployerTargets)).not.toContain(trial);
  expect(Object.keys(deployerTargets)).not.toContain(standalone);
  const kinds = overlay.map(({ kind }) => kind);
  for (const kind of [
    "ProxyGroup",
    "Role",
    "RoleBinding",
    "ClusterRole",
    "ClusterRoleBinding",
  ]) {
    expect(kinds).not.toContain(kind);
  }
});
