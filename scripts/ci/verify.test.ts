import assert from "node:assert/strict";
import { test } from "node:test";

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

test("parseGitOwner extracts owner from HTTPS and SSH remote URLs", () => {
  assert.equal(
    parseGitOwner("https://github.com/gwkline/homelab.git"),
    "gwkline"
  );
  assert.equal(parseGitOwner("https://github.com/gwkline/homelab"), "gwkline");
  assert.equal(parseGitOwner("git@github.com:gwkline/homelab.git"), "gwkline");
});

test("checkKustomizeLayout validates bases, components, and Console trials", () => {
  const files = new Map<string, string>([
    [
      "deploy/console/base/kustomization.yaml",
      "components:\n  - ../../components/labels\n",
    ],
    ["deploy/broken/base/kustomization.yaml", "resources:\n  - app.yaml\n"],
    ["deploy/components/labels/kustomization.yaml", "kind: Component\n"],
    ["deploy/console/trial/kustomization.yaml", "resources: []\n"],
    ["deploy/console/trial/photos/kustomization.yaml", "resources: []\n"],
    ["deploy/other/overlay/kustomization.yaml", "resources: []\n"],
  ]);

  const problems = checkKustomizeLayout(
    [...files.keys()],
    (file) => files.get(file) ?? ""
  );
  assert.deepEqual(problems, [
    "deploy/broken/base/kustomization.yaml does not include deploy/components/labels",
    "kustomization outside deploy/<component>/base or Console trial: deploy/other/overlay/kustomization.yaml",
  ]);
});

test("expandCronField and findCronJobScheduleCollisions detect equivalent schedules", () => {
  assert.equal(expandCronField("*/15", 0, 59), "0 15 30 45");
  assert.equal(expandCronField("0,15,30,45", 0, 59), "0 15 30 45");
  assert.equal(expandCronField("5-7", 0, 23), "5 6 7");
  assert.equal(expandCronField("*/0", 0, 59), null);
  assert.equal(expandCronField("60", 0, 59), null);
  assert.equal(
    cronScheduleKey("*/15 * * * *"),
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
  assert.equal(collisions.length, 1);
  assert.match(collisions[0]?.first ?? "", /job-a/u);
  assert.match(collisions[0]?.second ?? "", /job-b/u);
});

test("findHardCodedTailnetLines flags real suffixes and allows placeholders/examples", () => {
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
  assert.deepEqual(hits, [`docs/test.md:1:${realLine}`]);
});

test("isAllowedEgressCidr and findVendorIpCidrs reject public vendor CIDRs", () => {
  assert.equal(isAllowedEgressCidr("0.0.0.0/0"), true);
  assert.equal(isAllowedEgressCidr("10.0.0.0/8"), true);
  assert.equal(isAllowedEgressCidr("172.16.0.0/12"), true);
  assert.equal(isAllowedEgressCidr("192.168.1.0/24"), true);
  assert.equal(isAllowedEgressCidr("100.64.0.0/10"), true);
  assert.equal(isAllowedEgressCidr("140.82.112.0/20"), false);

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
  assert.equal(hits.length, 2);
  assert.match(hits[0] ?? "", /140\.82\.112\.0\/20/u);
  assert.match(hits[1] ?? "", /140\.82\.112\.0\/20/u);
});

test("findForeignHomelabImages catches mismatched registry owners", () => {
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
  assert.equal(hits.length, 1);
  assert.match(hits[0] ?? "", /someone/u);
});

test("rendered manifest checks catch missing ServiceAccount, profile, overlap, digest, cadence, and tailnet issues", () => {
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
        schedule: "*/3 * * * *",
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

  assert.equal(checkServiceAccounts(docs).length, 1);
  assert.equal(checkFactoryProfiles(docs).length, 0);
  assert.equal(checkSandboxEgressOverlap(docs).length, 1);
  assert.equal(
    checkThirdPartyImageDigests(docs, "ghcr.io/gwkline/homelab/").length,
    1
  );
  assert.equal(checkDeployerCadence(docs), true);
  assert.deepEqual(checkTailnetExposure(docs), ["Ingress/console/bad-funnel"]);
});
