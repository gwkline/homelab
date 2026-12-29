import { execFileSync } from "node:child_process";

import { expect, it, vi } from "vitest";
import { parse, parseAllDocuments } from "yaml";

import { renderTriageMetrics } from "../../deploy/email-triage/health-exporter.ts";
import { legacyTriageImage } from "../../deploy/email-triage/manifests.ts";
import { stageEmailTriage } from "../../deploy/email-triage/stage.ts";
import { emailTriageAlerts } from "../../deploy/victoriametrics/email-triage-alerts.ts";
import { manifests as metrics } from "../../deploy/victoriametrics/manifests.ts";

const image =
  "ghcr.io/gwkline/homelab/email-triage@sha256:1172ff09b48a872622afd8176f1447466bdcd9e33d3922f74856aaef956912d7";
const revision = "a332f242418a9a0ec2a03b95453d624db764d9f6";

const parseObjects = (source: string) =>
  parseAllDocuments(source).map((document) => document.toJSON());

const render = (path: string) =>
  parseObjects(
    execFileSync("kubectl", ["kustomize", path], { encoding: "utf-8" })
  );

it("renders only one worker with private storage, no new credentials or RBAC, and bounded suspended dry runs", () => {
  const objects = render("deploy/email-triage/base");
  const cronJobs = objects.filter(({ kind }) => kind === "CronJob");
  expect(cronJobs).toHaveLength(1);
  expect(cronJobs[0]).toMatchObject({
    metadata: { name: "email-triage", namespace: "agents" },
    spec: {
      concurrencyPolicy: "Forbid",
      failedJobsHistoryLimit: 5,
      jobTemplate: {
        spec: {
          activeDeadlineSeconds: 1200,
          backoffLimit: 0,
          template: {
            spec: {
              automountServiceAccountToken: false,
              containers: [
                expect.objectContaining({
                  args: ["--dry-run"],
                  env: expect.arrayContaining([
                    { name: "TRIAGE_MODE", value: "dry-run" },
                    { name: "TRIAGE_STATE_DIR", value: "/var/lib/triage" },
                    {
                      name: "CLASSIFIER_URL",
                      value: expect.stringMatching(/\/predict$/u),
                    },
                  ]),
                  volumeMounts: expect.arrayContaining([
                    { mountPath: "/var/lib/triage", name: "state" },
                  ]),
                }),
              ],
              volumes: expect.arrayContaining([
                {
                  name: "state",
                  persistentVolumeClaim: { claimName: "email-triage-state" },
                },
              ]),
            },
          },
        },
      },
      schedule: "15 * * * *",
      startingDeadlineSeconds: 900,
      successfulJobsHistoryLimit: 3,
      suspend: true,
    },
  });
  expect(
    objects.filter(({ kind }) => kind === "PersistentVolumeClaim")
  ).toMatchObject([
    {
      metadata: { name: "email-triage-state" },
      spec: {
        accessModes: ["ReadWriteMany"],
        storageClassName: "email-triage-private",
      },
    },
  ]);
  expect(objects.find(({ kind }) => kind === "StorageClass")).toMatchObject({
    metadata: { name: "email-triage-private" },
    parameters: {
      diskSelector: "homelab-approved",
      numberOfReplicas: "2",
    },
    provisioner: "driver.longhorn.io",
    reclaimPolicy: "Retain",
  });
  expect(
    objects.find(({ kind }) => kind === "StorageClass").parameters
  ).not.toHaveProperty("recurringJobSelector");
  expect(JSON.stringify(objects)).not.toMatch(
    /"kind":"(?:Cluster)?Role(?:Binding)?"/u
  );
  expect(JSON.stringify(objects).match(/"secretKeyRef"/gu)).toHaveLength(1);
});

it("only lets VictoriaMetrics scrape the independent monitor and denies its baseline egress", () => {
  const objects = render("deploy/email-triage/base");
  expect(objects.find(({ kind }) => kind === "Deployment")).toMatchObject({
    spec: {
      template: {
        spec: {
          automountServiceAccountToken: false,
          containers: [
            expect.objectContaining({
              volumeMounts: expect.arrayContaining([
                { mountPath: "/var/lib/triage", name: "state", readOnly: true },
              ]),
            }),
          ],
          volumes: expect.arrayContaining([
            {
              name: "state",
              persistentVolumeClaim: {
                claimName: "email-triage-state",
                readOnly: true,
              },
            },
          ]),
        },
      },
    },
  });
  expect(
    objects.find(
      ({ kind, metadata }) =>
        kind === "NetworkPolicy" && metadata.name === "email-triage-health"
    )
  ).toMatchObject({
    spec: {
      egress: [],
      ingress: [
        {
          from: [{ podSelector: { matchLabels: { app: "victoriametrics" } } }],
          ports: [{ port: 9100, protocol: "TCP" }],
        },
      ],
      podSelector: { matchLabels: { app: "email-triage-health" } },
    },
  });
  const baseline = render("deploy/policies/base").find(
    ({ metadata }) => metadata.name === "agents-egress-default"
  );
  expect(baseline).toMatchObject({
    spec: {
      podSelector: {
        matchExpressions: expect.arrayContaining([
          expect.objectContaining({
            key: "app",
            operator: "NotIn",
            values: expect.arrayContaining(["email-triage-health"]),
          }),
        ]),
      },
    },
  });
  const [config] = metrics["victoriametrics.yaml"];
  expect(config.data["promscrape.yml"]).toContain(
    'targets: ["email-triage-health.agents.svc:9100"]'
  );
});

it.each([
  "",
  "ghcr.io/gwkline/homelab/email-triage:latest",
  image.replace("@", ":latest@"),
  image.replace("email-triage", "legacy-email-triage"),
  image.replace(/:[a-f0-9]{64}$/u, `:${"ab".repeat(32)}`),
  legacyTriageImage,
])(
  "rejects an invalid or legacy staging image before signature verification: %s",
  (candidate) => {
    const verify = vi.fn();
    expect(() => stageEmailTriage(candidate, revision, verify)).toThrow(
      "digest only"
    );
    expect(verify).not.toHaveBeenCalled();
  }
);

it("stages only triage objects after verifying the exact image and commit", () => {
  const verify = vi.fn();
  const objects = parseObjects(stageEmailTriage(image, revision, verify));
  expect(verify).toHaveBeenCalledExactlyOnceWith(image, revision);
  expect(
    objects.map(({ kind, metadata }) => [kind, metadata.name])
  ).toStrictEqual([
    ["StorageClass", "email-triage-private"],
    ["PersistentVolumeClaim", "email-triage-state"],
    ["NetworkPolicy", "email-triage-egress"],
    ["ConfigMap", "email-triage-health"],
    ["Deployment", "email-triage-health"],
    ["Service", "email-triage-health"],
    ["NetworkPolicy", "email-triage-health"],
    ["CronJob", "email-triage"],
  ]);
  expect(objects.at(-1)).toMatchObject({
    spec: {
      jobTemplate: {
        spec: {
          template: {
            spec: {
              containers: [
                expect.objectContaining({ args: ["--dry-run"], image }),
              ],
            },
          },
        },
      },
      suspend: true,
    },
  });
  expect(() => stageEmailTriage(image, "", verify)).toThrow(
    "release commit SHA"
  );
  expect(() =>
    stageEmailTriage(image, revision, () => {
      throw new Error("signature failed");
    })
  ).toThrow("signature failed");
});

const attempted = "2026-01-01T00:10:00Z";
const now = Date.parse("2026-01-01T00:11:00Z");
const health = {
  lastAttemptAt: attempted,
  lastSuccessAt: null,
  outcome: "scope",
  version: 1,
};

it("loads the independent alert group in both blackhole and approved receiver modes", () => {
  const [config] = metrics["backup-alerts.yaml"];
  expect(parse(config.data["email-triage.yaml"])).toStrictEqual({
    groups: [emailTriageAlerts],
  });
  const getArgs = (path: string) =>
    render(path).find(
      ({ kind, metadata }) =>
        kind === "Deployment" && metadata.name === "backup-alerts"
    ).spec.template.spec.containers[0].args;
  expect(getArgs("deploy/victoriametrics/base")).toEqual(
    expect.arrayContaining(["-rule=/rules/*.yaml", "-notifier.blackhole"])
  );
  expect(getArgs("deploy/victoriametrics/notify")).toEqual(
    expect.arrayContaining([
      "-rule=/rules/*.yaml",
      "-notifier.url=http://127.0.0.1:9093",
    ])
  );
  for (const { expr } of emailTriageAlerts.rules) {
    expect(expr).toContain(
      'kube_cronjob_spec_suspend{namespace="agents",cronjob="email-triage"} == 0'
    );
  }
});

it("exports only allowlisted aggregate timestamps and outcomes", () => {
  expect(renderTriageMetrics(() => JSON.stringify(health), now)).toBe(
    'email_triage_health_state{state="valid"} 1\nemail_triage_last_attempt_seconds 1767226200\nemail_triage_last_success_seconds 0\nemail_triage_outcome{outcome="scope"} 1\n'
  );
});

it("distinguishes a never-written record from corrupt, unreadable and future records without leaking details", () => {
  expect(
    renderTriageMetrics(() => {
      throw Object.assign(new Error("private"), { code: "ENOENT" });
    }, now)
  ).toBe('email_triage_health_state{state="missing"} 1\n');
  for (const read of [
    () => "",
    () => JSON.stringify({ ...health, private: "synthetic-message" }),
    () => JSON.stringify({ ...health, outcome: "synthetic-message" }),
    () => JSON.stringify({ ...health, lastAttemptAt: "2026-01-01T00:12:00Z" }),
    () => {
      throw new Error("private");
    },
  ]) {
    expect(renderTriageMetrics(read, now)).toBe(
      'email_triage_health_state{state="invalid"} 1\n'
    );
  }
});
