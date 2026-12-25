import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { expect, it } from "vitest";
import { parse, parseAllDocuments } from "yaml";

const valuesFile = fileURLToPath(new URL("../values.yaml", import.meta.url));
const values = parse(readFileSync(valuesFile, "utf-8"));
const patch = parse(
  readFileSync(new URL("../webhook-spread.yaml", import.meta.url), "utf-8")
);
const spread = patch.spec.template.spec.topologySpreadConstraints;
const selector = {
  matchLabels: {
    "app.kubernetes.io/instance": "policy-controller",
    "app.kubernetes.io/name": "policy-controller",
    "control-plane": "policy-controller-webhook",
  },
};
const tolerations = [
  {
    effect: "NoSchedule",
    key: "node.kubernetes.io/disk-pressure",
    operator: "Exists",
  },
  ...["not-ready", "unreachable"].map((taint) => ({
    effect: "NoExecute",
    key: `node.kubernetes.io/${taint}`,
    operator: "Exists",
    tolerationSeconds: 30,
  })),
];

it("configures fail-closed admission and soft hostname spread", () => {
  expect(values.webhook).toMatchObject({
    failurePolicy: "Fail",
    podDisruptionBudget: {
      enabled: true,
      maxUnavailable: 1,
      minAvailable: 0,
    },
    replicaCount: 2,
  });
  expect(values.commonTolerations).toEqual(tolerations);
  expect(spread).toEqual([
    {
      labelSelector: selector,
      matchLabelKeys: ["pod-template-hash"],
      maxSkew: 1,
      topologyKey: "kubernetes.io/hostname",
      whenUnsatisfiable: "ScheduleAnyway",
    },
  ]);
});

const archive = process.env["POLICY_CONTROLLER_CHART_ARCHIVE"];

it.skipIf(!archive)("renders HA settings from the pinned chart", () => {
  const rendered = execFileSync(
    "helm",
    [
      "template",
      "policy-controller",
      archive ?? "",
      "--namespace",
      "cosign-system",
      "--values",
      valuesFile,
    ],
    { encoding: "utf-8" }
  );
  const documents = parseAllDocuments(rendered).map((doc) => doc.toJS());
  const deployment = documents.find(
    (doc) =>
      doc?.kind === "Deployment" &&
      doc.metadata.name === "policy-controller-webhook"
  );
  expect(deployment.spec.replicas).toBe(2);
  expect(deployment.spec.selector).toEqual(selector);
  expect(deployment.spec.template.spec.tolerations).toEqual(tolerations);
  const budget = documents.find(
    (doc) =>
      doc?.kind === "PodDisruptionBudget" &&
      doc.metadata.name === "policy-controller-webhook"
  );
  expect(budget.spec).toEqual({ maxUnavailable: 1, selector });
});
