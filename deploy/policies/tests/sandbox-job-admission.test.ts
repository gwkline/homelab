import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";

import { expect, it } from "vitest";
import { parseAllDocuments } from "yaml";

import { manifests } from "../manifests.ts";

it("renders the sandbox Job admission policy and its enforcing binding in the home cluster", () => {
  const root = fileURLToPath(new URL("../../..", import.meta.url));
  const rendered = execFileSync(
    "kubectl",
    ["kustomize", "clusters/home/base"],
    {
      cwd: root,
      encoding: "utf-8",
    }
  );
  const resources = parseAllDocuments(rendered).map(
    (doc) => doc.toJS() as { kind: string; metadata: { name: string } }
  );
  const policyResources = resources.filter(
    ({ kind, metadata }) =>
      kind.startsWith("ValidatingAdmissionPolicy") &&
      metadata.name === "sandbox-job-admission"
  );
  const [policy, binding] = manifests["sandbox-job-admission.yaml"];
  expect(policyResources).toHaveLength(2);
  expect(policyResources).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        kind: policy.kind,
        apiVersion: policy.apiVersion,
        spec: expect.objectContaining({
          failurePolicy: "Fail",
          matchConditions: expect.arrayContaining([
            ...policy.spec.matchConditions,
            {
              expression:
                "request.operation != 'UPDATE' || object.spec.template != oldObject.spec.template",
              name: "new-or-changed-template",
            },
          ]),
          matchConstraints: policy.spec.matchConstraints,
        }),
      }),
      expect.objectContaining({
        kind: binding.kind,
        apiVersion: binding.apiVersion,
        spec: { policyName: policy.metadata.name, validationActions: ["Deny"] },
      }),
    ])
  );
});
