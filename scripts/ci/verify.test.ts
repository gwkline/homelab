import { expect, it } from "@effect/vitest";

import {
  checkDeployerCadence,
  checkFactoryProfiles,
  checkKustomizeLayout,
  checkSandboxEgressOverlap,
  checkServiceAccounts,
  checkTailnetExposure,
  checkThirdPartyImageDigests,
  cronScheduleKey,
  expandCronField,
  findCronJobScheduleCollisions,
  findForeignHomelabImages,
  findHardCodedTailnetLines,
  findVendorIpCidrs,
  isAllowedEgressCidr,
  parseGitOwner,
} from "./verify-checks.ts";
import {
  hasLocalRenderInputs,
  renderTreeIndex,
} from "./verify-kustomize-scope.ts";

it("parseGitOwner extracts owner from HTTPS and SSH remote URLs", () => {
  expect(parseGitOwner("https://github.com/gwkline/homelab.git")).toBe(
    "gwkline"
  );
  expect(parseGitOwner("https://github.com/gwkline/homelab")).toBe("gwkline");
  expect(parseGitOwner("git@github.com:gwkline/homelab.git")).toBe("gwkline");
});

it("checkKustomizeLayout validates bases, components, and approved trials", () => {
  const files = new Map<string, string>([
    [
      "deploy/console/base/kustomization.yaml",
      "components:\n  - ../../components/labels\n",
    ],
    ["deploy/broken/base/kustomization.yaml", "resources:\n  - app.yaml\n"],
    ["deploy/components/labels/kustomization.yaml", "kind: Component\n"],
    ["deploy/console/trial/kustomization.yaml", "resources: []\n"],
    ["deploy/console/trial/photos/kustomization.yaml", "resources: []\n"],
    ["deploy/hermes/trial/desktop/kustomization.yaml", "resources: []\n"],
    ["deploy/hermes/trial/protected-api/kustomization.yaml", "resources: []\n"],
    [
      "deploy/hermes/trial/desktop-activated/kustomization.yaml",
      "resources: [../desktop]\n",
    ],
    [
      "deploy/hermes/trial/desktop-backup-b2/kustomization.yaml",
      "resources: [backup-b2.yaml, restore-drill-b2.yaml]\n",
    ],
    [
      "deploy/hermes/trial/desktop-standalone-ingress/kustomization.yaml",
      "resources: [../desktop]\n",
    ],
    ["deploy/victoriametrics/notify/kustomization.yaml", "resources: []\n"],
    ["deploy/hermes/trial/other/kustomization.yaml", "resources: []\n"],
    ["deploy/other/overlay/kustomization.yaml", "resources: []\n"],
  ]);

  const problems = checkKustomizeLayout(
    [...files.keys()],
    (file) => files.get(file) ?? ""
  );
  expect(problems).toStrictEqual([
    "deploy/broken/base/kustomization.yaml does not include deploy/components/labels",
    "kustomization outside deploy/<component>/base or an approved trial: deploy/hermes/trial/other/kustomization.yaml",
    "kustomization outside deploy/<component>/base or an approved trial: deploy/other/overlay/kustomization.yaml",
  ]);
});

it("verify only skips rendering for tracked local Kustomize inputs", () => {
  const config = "clusters/home/base/kustomization.yaml";
  const entry = (file: string) => `100644 ${"a".repeat(40)} 0\t${file}`;
  const index = renderTreeIndex(
    [
      config,
      "deploy/console/base/kustomization.yaml",
      "deploy/app.yaml",
      "apps/knowledge/kustomization.yaml",
    ].map(entry)
  );
  if (index === null) {
    throw new Error("expected a tracked manifest index");
  }
  expect(
    hasLocalRenderInputs(
      config,
      "resources: [../../../deploy/console/base, ../../../deploy/app.yaml]",
      index
    )
  ).toBe(true);
  for (const yaml of [
    "resources: [../../../apps/knowledge]",
    "components: [../../../deploy/unknown]",
    "bases: [https://example.com/repo]",
    "resources: [/deploy/console/base]",
    "resources: [nested/../app.yaml]",
    "resources: not-a-list",
    "generators: [plugin.yaml]",
  ]) {
    expect(hasLocalRenderInputs(config, yaml, index), yaml).toBe(false);
  }
  expect(() => hasLocalRenderInputs(config, "resources: [", index)).toThrow();
  expect(renderTreeIndex([])).toBeNull();
  expect(
    renderTreeIndex([entry(config), `120000 ${"a".repeat(40)} 0\tdeploy/link`])
  ).toBeNull();
  expect(
    renderTreeIndex([
      entry(config),
      `160000 ${"a".repeat(40)} 0\tdeploy/module`,
    ])
  ).toBeNull();
});

it("expandCronField and findCronJobScheduleCollisions detect equivalent schedules", () => {
  expect(expandCronField("*/15", 0, 59)).toBe("0 15 30 45");
  expect(expandCronField("0,15,30,45", 0, 59)).toBe("0 15 30 45");
  expect(expandCronField("5-7", 0, 23)).toBe("5 6 7");
  expect(expandCronField("*/0", 0, 59)).toBe(null);
  expect(expandCronField("60", 0, 59)).toBe(null);
  expect(cronScheduleKey("*/15 * * * *")).toBe(
    cronScheduleKey("0,15,30,45 * * * *")
  );

  const collisions = findCronJobScheduleCollisions([
    {
      content: `
kind: CronJob
metadata:
  name: job-a
spec:
  schedule: "*/15 * * * *"
---
kind: CronJob
metadata:
  name: job-b
spec:
  schedule: "0,15,30,45 * * * *"
`,
      file: "deploy/factory/base/jobs.yaml",
    },
  ]);
  expect(collisions.length).toBe(1);
  expect(collisions[0]?.first ?? "").toMatch(/job-a/u);
  expect(collisions[0]?.second ?? "").toMatch(/job-b/u);
});

it("findHardCodedTailnetLines flags real suffixes and allows placeholders/examples", () => {
  const tsNet = ["ts", "net"].join(".");
  const realLine = `https://my-tailnet.${tsNet}/app`;
  const hits = findHardCodedTailnetLines(
    "docs/test.md",
    [
      realLine,
      `https://<tailnet>.${tsNet}/app`,
      `e.g. demo.${tsNet}`,
      `for example sample.${tsNet}`,
      `never hard-coded foo.${tsNet}`,
    ].join("\n")
  );
  expect(hits).toStrictEqual([`docs/test.md:1:${realLine}`]);
});

it("isAllowedEgressCidr and findVendorIpCidrs reject public vendor CIDRs", () => {
  expect(isAllowedEgressCidr("0.0.0.0/0")).toBe(true);
  expect(isAllowedEgressCidr("10.0.0.0/8")).toBe(true);
  expect(isAllowedEgressCidr("172.16.0.0/12")).toBe(true);
  expect(isAllowedEgressCidr("192.168.1.0/24")).toBe(true);
  expect(isAllowedEgressCidr("100.64.0.0/10")).toBe(true);
  expect(isAllowedEgressCidr("140.82.112.0/20")).toBe(false);

  const hits = findVendorIpCidrs(
    "deploy/net.yaml",
    [
      "apiVersion: networking.k8s.io/v1",
      "kind: NetworkPolicy",
      "spec:",
      "  egress:",
      "    - to:",
      "        - ipBlock:",
      "            cidr: 0.0.0.0/0",
      "        - ipBlock:",
      "            cidr: 140.82.112.0/20 # github",
      '    - to: [{ podSelector: { matchLabels: { note: "a#b" } } }, { ipBlock: { cidr: 140.82.112.0/20 } }]',
      "    - to: [{ ipBlock: { cidr: 10.0.0.0/8 } }, { podSelector: { matchLabels: { cidr: internal } } }]",
    ].join("\n")
  );
  expect(hits.length).toBe(2);
  expect(hits[0] ?? "").toMatch(/140\.82\.112\.0\/20/u);
  expect(hits[1] ?? "").toMatch(/140\.82\.112\.0\/20/u);
});

it("findForeignHomelabImages catches mismatched registry owners", () => {
  const expectedLine = ["image: ghcr.io", "gwkline", "homelab/console:v1"].join(
    "/"
  );
  const foreignLine = ["image: ghcr.io", "someone", "homelab/console:v1"].join(
    "/"
  );
  const hits = findForeignHomelabImages(
    "deploy/app.yaml",
    `${expectedLine}\n${foreignLine}\n`,
    "gwkline"
  );
  expect(hits.length).toBe(1);
  expect(hits[0] ?? "").toMatch(/someone/u);
});

it("rendered manifest checks catch missing ServiceAccount, profile, overlap, digest, cadence, and tailnet issues", () => {
  const docs = [
    {
      kind: "ServiceAccount",
      metadata: { name: "existing", namespace: "sandbox" },
    },
    {
      kind: "Deployment",
      metadata: { name: "worker", namespace: "sandbox" },
      spec: {
        template: {
          metadata: {
            labels: { "factory.gwkline.io/profile": "code" },
          },
          spec: {
            containers: [{ image: "nginx:1.27" }],
            serviceAccountName: "missing-sa",
          },
        },
      },
    },
    {
      kind: "NetworkPolicy",
      metadata: { name: "sandbox-egress-public-only", namespace: "sandbox" },
      spec: {
        podSelector: {},
        policyTypes: ["Egress"],
      },
    },
    {
      kind: "NetworkPolicy",
      metadata: { name: "factory-code-egress", namespace: "sandbox" },
      spec: {
        podSelector: {
          matchLabels: { "factory.gwkline.io/profile": "code" },
        },
        policyTypes: ["Egress"],
      },
    },
    {
      kind: "CronJob",
      metadata: { name: "deployer", namespace: "agents" },
      spec: {
        concurrencyPolicy: "Forbid",
        jobTemplate: { spec: { activeDeadlineSeconds: 210 } },
        schedule: "* * * * *",
        startingDeadlineSeconds: 20,
      },
    },
    {
      kind: "Ingress",
      metadata: {
        annotations: {
          "tailscale.com/funnel": "true",
          "tailscale.com/tags": "tag:k8s-operator",
        },
        name: "bad-funnel",
        namespace: "console",
      },
      spec: {
        ingressClassName: "tailscale",
        tls: [{ hosts: ["console"] }],
      },
    },
  ];

  expect(checkServiceAccounts(docs).length).toBe(1);
  expect(checkFactoryProfiles(docs).length).toBe(0);
  expect(checkSandboxEgressOverlap(docs).length).toBe(1);
  expect(
    checkThirdPartyImageDigests(docs, "ghcr.io/gwkline/homelab/").length
  ).toBe(1);
  expect(checkDeployerCadence(docs)).toBe(true);
  expect(checkTailnetExposure(docs)).toStrictEqual([
    "Ingress/console/bad-funnel",
  ]);
});
