import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import nodePath from "node:path";

import { expect, it, vi } from "vitest";
import { parse, parseAllDocuments } from "yaml";

import { renderTriageMetrics } from "../../deploy/email-triage/health-exporter.ts";
import { legacyTriageImage } from "../../deploy/email-triage/manifests.ts";
import {
  stageEmailTriage,
  stageShadowActivation,
} from "../../deploy/email-triage/stage.ts";
import { emailTriageAlerts } from "../../deploy/victoriametrics/email-triage-alerts.ts";
import { manifests as metrics } from "../../deploy/victoriametrics/manifests.ts";
import { selectImages } from "./image-scope.ts";

const image =
  "ghcr.io/gwkline/homelab/email-triage@sha256:1172ff09b48a872622afd8176f1447466bdcd9e33d3922f74856aaef956912d7";
const revision = "a332f242418a9a0ec2a03b95453d624db764d9f6";
const localNode = "fixture-storage-1.test";

const parseObjects = (source: string) =>
  parseAllDocuments(source).map((document) => document.toJSON());

const render = (path: string) =>
  parseObjects(
    execFileSync("kubectl", ["kustomize", path], { encoding: "utf-8" })
  );

const scopeReferences = [
  ["TRIAGE_PERSONAL_ACCOUNT", "email"],
  ["TRIAGE_PERSONAL_ACCOUNT_ID", "account-id"],
  ["TRIAGE_PERSONAL_ONLY", "personal-only"],
].map(([name, key]) => ({
  name,
  valueFrom: { secretKeyRef: { key, name: "email-triage-scope" } },
}));

it("renders one bounded suspended shadow worker with required personal scope and no OAuth credentials or RBAC", () => {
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
                    { name: "GMAIL_TRANSPORT", value: "executor" },
                    { name: "EMAIL_CLASSIFIER_WORKERS", value: "1" },
                    { name: "MAX_PER_RUN", value: "16" },
                    { name: "TRIAGE_MODE", value: "dry-run" },
                    { name: "TRIAGE_STATE_DIR", value: "/var/lib/triage" },
                    {
                      name: "TRIAGE_HEALTH_DIR",
                      value: "/var/lib/triage-health",
                    },
                    {
                      name: "CLASSIFIER_URL",
                      value: expect.stringMatching(/\/predict$/u),
                    },
                  ]),
                  volumeMounts: expect.arrayContaining([
                    { mountPath: "/var/lib/triage", name: "state" },
                    { mountPath: "/var/lib/triage-health", name: "health" },
                  ]),
                }),
              ],
              volumes: expect.arrayContaining([
                {
                  name: "state",
                  persistentVolumeClaim: { claimName: "email-triage-state" },
                },
                {
                  name: "health",
                  persistentVolumeClaim: { claimName: "email-triage-health" },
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
  ).toEqual(
    expect.arrayContaining(
      ["email-triage-state", "email-triage-health"].map((name) =>
        expect.objectContaining({
          metadata: expect.objectContaining({ name }),
          spec: expect.objectContaining({
            accessModes: ["ReadWriteMany"],
            storageClassName: "email-triage-private",
          }),
        })
      )
    )
  );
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
  const [cronJob] = cronJobs;
  const [worker] = cronJob.spec.jobTemplate.spec.template.spec.containers;
  expect(
    worker.env.filter(({ valueFrom }: { valueFrom?: unknown }) => valueFrom)
  ).toStrictEqual([
    {
      name: "EXECUTOR_TOKEN",
      valueFrom: {
        secretKeyRef: { key: "token", name: "executor-pat", optional: false },
      },
    },
    ...scopeReferences,
  ]);
  expect(JSON.stringify(objects)).not.toMatch(
    /"kind":"(?:External)?Secret"|gmail-oauth/u
  );
  expect(JSON.stringify(objects).match(/"secretKeyRef"/gu)).toHaveLength(4);
});

it("only lets VictoriaMetrics scrape the independent monitor and denies its baseline egress", () => {
  const objects = render("deploy/email-triage/base");
  const exporter = objects.find(({ kind }) => kind === "Deployment");
  expect(JSON.stringify(exporter)).not.toMatch(
    /secret|executor|oauth|email-triage-state/iu
  );
  expect(exporter).toMatchObject({
    spec: {
      template: {
        spec: {
          automountServiceAccountToken: false,
          containers: [
            expect.objectContaining({
              volumeMounts: [
                { mountPath: "/exporter", name: "exporter", readOnly: true },
                { mountPath: "/aggregate", name: "health", readOnly: true },
              ],
            }),
          ],
          volumes: [
            { configMap: { name: "email-triage-health" }, name: "exporter" },
            {
              name: "health",
              persistentVolumeClaim: {
                claimName: "email-triage-health",
                readOnly: true,
              },
            },
          ],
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
            values: expect.arrayContaining([
              "email-triage",
              "email-triage-health",
            ]),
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

it("selects the worker image for publication on companion code changes, not on staging changes alone", () => {
  const dir = "apps/email-triage";
  const dockerfile = readFileSync(`${dir}/Dockerfile`, "utf-8");
  const worker = { customIgnore: false, dir, dockerfile };
  const snapshots = new Map<string, string>();
  const readAt = (_ref: string, path: string) => snapshots.get(path);
  expect(selectImages([worker], [`${dir}/src/state.ts`], readAt)).toStrictEqual(
    [worker]
  );
  expect(
    selectImages([worker], ["deploy/email-triage/stage.ts"], readAt)
  ).toStrictEqual([]);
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
    ["PersistentVolumeClaim", "email-triage-health"],
    ["NetworkPolicy", "email-triage-egress"],
    ["ConfigMap", "email-triage-health"],
    ["Deployment", "email-triage-health"],
    ["Service", "email-triage-health"],
    ["NetworkPolicy", "email-triage-health"],
    ["ConfigMap", "email-triage-alert-rules"],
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
  expect(
    objects.at(-1).spec.jobTemplate.spec.template.spec.containers[0].env
  ).toContainEqual({ name: "MAX_PER_RUN", value: "16" });
  expect(() => stageEmailTriage(image, "", verify)).toThrow(
    "release commit SHA"
  );
  expect(() =>
    stageEmailTriage(image, revision, () => {
      throw new Error("signature failed");
    })
  ).toThrow("signature failed");
});

it.each([
  ["ci", revision, true],
  ["release", revision, true],
  ["release", "", false],
  ["release", "f308d7d96fef140c781b20382bf4c5762718d9a2", false],
  ["other", revision, false],
] as const)(
  "verifies %s signatures with OCI revision %s in both staging modes",
  (workflow, label, accepted) => {
    const dir = mkdtempSync(nodePath.join(tmpdir(), "triage-signature-"));
    try {
      writeFileSync(
        nodePath.join(dir, "cosign"),
        `#!/bin/sh
set -eu
[ "$#" -eq 6 ]
[ "$1" = verify ]
[ "$2" = --certificate-identity-regexp ]
[ "$4" = --certificate-oidc-issuer ]
[ "$5" = https://token.actions.githubusercontent.com ]
[ "$6" = "$FIXTURE_IMAGE" ]
printf '%s\n' "https://github.com/gwkline/homelab/.github/workflows/$FIXTURE_WORKFLOW.yaml@refs/heads/main" | grep -Eq "$3" || { echo 'fixture certificate identity rejected' >&2; exit 1; }
`,
        { mode: 0o755 }
      );
      writeFileSync(
        nodePath.join(dir, "docker"),
        `#!/bin/sh
set -eu
[ "$#" -eq 6 ]
[ "$1 $2 $3" = "buildx imagetools inspect" ]
[ "$4" = "$FIXTURE_IMAGE" ]
[ "$5" = --format ]
[ "$6" = '{{index .Image.Config.Labels "org.opencontainers.image.revision"}}' ]
printf '%s\n' "$FIXTURE_REVISION"
`,
        { mode: 0o755 }
      );
      for (const option of [[], ["--shadow"]]) {
        const result = spawnSync(
          process.execPath,
          ["deploy/email-triage/stage.ts", image, revision, ...option],
          {
            encoding: "utf-8",
            env: {
              FIXTURE_IMAGE: image,
              FIXTURE_REVISION: label,
              FIXTURE_WORKFLOW: workflow,
              PATH: `${dir}:${process.env.PATH}`,
            },
          }
        );
        expect(result.status, result.stderr).toBe(accepted ? 0 : 1);
        if (accepted) {
          expect(result.stdout).toContain(image);
        } else {
          expect(result.stdout).toBe("");
        }
      }
    } finally {
      rmSync(dir, { force: true, recursive: true });
    }
  }
);

it("opts into retained single-node local storage without exposing private state to the exporter", () => {
  const verify = vi.fn();
  const objects = parseObjects(
    stageEmailTriage(image, revision, verify, "local-path", localNode)
  );
  expect(verify).toHaveBeenCalledExactlyOnceWith(image, revision);
  const [storage, state, aggregate] = objects;
  expect(storage).toStrictEqual({
    apiVersion: "storage.k8s.io/v1",
    kind: "StorageClass",
    metadata: { name: "email-triage-local" },
    provisioner: "rancher.io/local-path",
    reclaimPolicy: "Retain",
    volumeBindingMode: "WaitForFirstConsumer",
  });
  for (const claim of [state, aggregate]) {
    expect(claim.spec).toMatchObject({
      accessModes: ["ReadWriteOnce"],
      storageClassName: "email-triage-local",
    });
  }
  const defaultObjects = parseObjects(
    stageEmailTriage(image, revision, vi.fn())
  );
  const worker = (bundle: typeof objects) =>
    bundle.at(-1).spec.jobTemplate.spec.template.spec.containers[0];
  expect(worker(objects)).toMatchObject({
    env: expect.arrayContaining([
      { name: "MAX_PER_RUN", value: "16" },
      { name: "TRIAGE_STATE_DIR", value: "/var/lib/triage/private" },
      { name: "RUNS_DIR", value: "/var/lib/triage/private/runs" },
      { name: "TRIAGE_HEALTH_DIR", value: "/var/lib/triage-health" },
    ]),
    volumeMounts: expect.arrayContaining([
      { mountPath: "/var/lib/triage", name: "state" },
      { mountPath: "/var/lib/triage-health", name: "health" },
    ]),
  });
  expect(worker(defaultObjects).env).toEqual(
    expect.arrayContaining([
      { name: "TRIAGE_STATE_DIR", value: "/var/lib/triage" },
      { name: "RUNS_DIR", value: "/var/lib/triage/runs" },
    ])
  );
  const exporter = objects.find(({ kind }) => kind === "Deployment").spec
    .template.spec;
  expect(exporter.containers[0].volumeMounts).toStrictEqual([
    { mountPath: "/exporter", name: "exporter", readOnly: true },
    { mountPath: "/aggregate", name: "health", readOnly: true },
  ]);
  expect(exporter.volumes).toStrictEqual([
    { configMap: { name: "email-triage-health" }, name: "exporter" },
    {
      name: "health",
      persistentVolumeClaim: {
        claimName: "email-triage-health",
        readOnly: true,
      },
    },
  ]);
  for (const bundle of [objects, defaultObjects]) {
    const cronJob = bundle.at(-1);
    const deployment = bundle.find(({ kind }) => kind === "Deployment");
    for (const pod of [
      cronJob.spec.jobTemplate.spec.template.spec,
      deployment.spec.template.spec,
    ]) {
      if (bundle === objects) {
        expect(pod.nodeSelector).toStrictEqual({
          "kubernetes.io/hostname": localNode,
        });
        delete pod.nodeSelector;
      } else {
        expect(pod).not.toHaveProperty("nodeSelector");
      }
    }
  }
  for (const entry of worker(objects).env) {
    if (entry.name === "TRIAGE_STATE_DIR" || entry.name === "RUNS_DIR") {
      entry.value = entry.value.replace("/triage/private", "/triage");
    }
  }
  expect(objects.slice(3)).toStrictEqual(defaultObjects.slice(3));
  expect(() =>
    stageEmailTriage(
      legacyTriageImage,
      revision,
      verify,
      "local-path",
      localNode
    )
  ).toThrow("digest only");
});

it.each([
  undefined,
  "",
  "placeholder",
  "your-node",
  "node.example.com",
  "UPPERCASE",
  "node_1",
  "node..test",
  "-node",
  "node\n",
  "a".repeat(64),
])(
  "rejects an invalid local-path hostname before signature verification: %s",
  (node) => {
    const verify = vi.fn();
    expect(() =>
      stageEmailTriage(image, revision, verify, "local-path", node)
    ).toThrow("valid, non-placeholder hostname");
    expect(verify).not.toHaveBeenCalled();
  }
);

it("rejects host selection for default storage", () => {
  const verify = vi.fn();
  expect(() =>
    stageEmailTriage(image, revision, verify, "longhorn", localNode)
  ).toThrow("--node is only supported with --local-path");
  expect(verify).not.toHaveBeenCalled();
});

it.each([
  ["--local-path"],
  ["--local-path", "--node"],
  ["--node", localNode],
  ["--shadow", "--node", localNode],
])("rejects invalid CLI node options: %j", (...args) => {
  const result = spawnSync(
    process.execPath,
    ["deploy/email-triage/stage.ts", image, revision, ...args],
    { encoding: "utf-8" }
  );
  expect(result.status).toBe(1);
  expect(result.stdout).toBe("");
  expect(result.stderr).toContain("--local-path --node <hostname>");
});

it("activates only an existing signed suspended shadow CronJob and stages suspension for rollback", () => {
  const verify = vi.fn();
  const patch = JSON.parse(stageShadowActivation(image, revision, verify));
  expect(verify).toHaveBeenCalledExactlyOnceWith(image, revision);
  const cronJob = parseObjects(stageEmailTriage(image, revision, vi.fn())).at(
    -1
  );
  const tests = patch.slice(0, -1);
  expect(tests.map(({ value }: { value: unknown }) => value)).toStrictEqual([
    true,
    image,
    ["--dry-run"],
    { name: "TRIAGE_MODE", value: "dry-run" },
    { name: "MAX_PER_RUN", value: "16" },
  ]);
  for (const test of tests) {
    expect(test.op).toBe("test");
    let actual = cronJob;
    for (const key of test.path.slice(1).split("/")) {
      actual = actual[key];
    }
    expect(actual).toStrictEqual(test.value);
  }
  expect(patch.at(-1)).toStrictEqual({
    op: "replace",
    path: "/spec/suspend",
    value: false,
  });
  expect(cronJob).toMatchObject({
    kind: "CronJob",
    metadata: { name: "email-triage", namespace: "agents" },
    spec: { suspend: true },
  });
  expect(() =>
    stageShadowActivation(legacyTriageImage, revision, verify)
  ).toThrow("digest only");
});

it.each([
  ["matching", "16"],
  ["wrong", "40"],
  ["missing", undefined],
])(
  "applies the shadow patch locally only with a matching batch env entry: %s",
  (_, batch) => {
    const cronJob = parseObjects(stageEmailTriage(image, revision, vi.fn())).at(
      -1
    );
    const [worker] = cronJob.spec.jobTemplate.spec.template.spec.containers;
    const index = worker.env.findIndex(
      ({ name }: { name: string }) => name === "MAX_PER_RUN"
    );
    if (batch === undefined) {
      worker.env[index] = worker.env.pop();
    } else {
      worker.env[index].value = batch;
    }
    const result = spawnSync(
      "kubectl",
      [
        "patch",
        "--local",
        "--filename=-",
        "--type=json",
        "--patch",
        stageShadowActivation(image, revision, vi.fn()),
        "--output=json",
      ],
      { encoding: "utf-8", input: JSON.stringify(cronJob) }
    );
    expect(result.error).toBeUndefined();
    if (batch === "16") {
      expect(result.status, result.stderr).toBe(0);
      expect(JSON.parse(result.stdout).spec.suspend).toBe(false);
    } else {
      expect(result.status).toBe(1);
      expect(result.stderr).toContain(`/env/${index}`);
      expect(result.stdout).toBe("");
    }
  }
);

const attempted = "2026-01-01T00:10:00Z";
const now = Date.parse("2026-01-01T00:11:00Z");
const health = {
  lastAttemptAt: attempted,
  lastSuccessAt: null,
  outcome: "scope",
  version: 1,
};

it("loads triage rules only from the staged ConfigMap in both notifier modes", () => {
  const config = parseObjects(stageEmailTriage(image, revision, vi.fn())).find(
    ({ kind, metadata }) =>
      kind === "ConfigMap" && metadata.name === "email-triage-alert-rules"
  );
  expect(parse(config.data["email-triage.yaml"])).toStrictEqual({
    groups: [emailTriageAlerts],
  });
  for (const [path, notifier] of [
    ["clusters/home", "-notifier.blackhole"],
    ["deploy/victoriametrics/notify", "-notifier.url=http://127.0.0.1:9093"],
  ] as const) {
    const objects = render(path);
    const configMaps = objects.filter(({ kind }) => kind === "ConfigMap");
    expect(
      configMaps.some(({ metadata }) => metadata.name === config.metadata.name)
    ).toBe(false);
    expect(JSON.stringify(configMaps)).not.toMatch(
      /EmailTriage(?:MonitorUnavailable|NeverRun|Stale|Auth|Scope|Degraded|Error)/u
    );
    const evaluator = objects.find(
      ({ kind, metadata }) =>
        kind === "Deployment" && metadata.name === "backup-alerts"
    ).spec.template.spec;
    expect(evaluator).toMatchObject({
      containers: expect.arrayContaining([
        expect.objectContaining({
          args: expect.arrayContaining([
            "-rule=/rules/*/*.yaml",
            "-configCheckInterval=1m",
            notifier,
          ]),
          name: "vmalert",
          volumeMounts: expect.arrayContaining([
            { mountPath: "/rules/backup", name: "rules", readOnly: true },
            {
              mountPath: "/rules/email-triage",
              name: "email-triage-rules",
              readOnly: true,
            },
          ]),
        }),
      ]),
      volumes: expect.arrayContaining([
        { configMap: { name: "backup-alert-rules" }, name: "rules" },
        {
          configMap: { name: config.metadata.name, optional: true },
          name: "email-triage-rules",
        },
      ]),
    });
  }
  for (const { expr } of emailTriageAlerts.rules) {
    expect(expr).toContain(
      'kube_cronjob_spec_suspend{namespace="agents",cronjob="email-triage"} == 0'
    );
  }
});

it("reports dual scrape loss without relying on a healthy exporter sample", () => {
  const rule = emailTriageAlerts.rules.find(
    ({ alert }) => alert === "EmailTriageMonitorUnavailable"
  );
  expect(rule).toMatchObject({ for: "5m" });
  expect(rule?.expr.split(" or absent(kube_cronjob_spec_suspend").at(-1)).toBe(
    '{namespace="agents",cronjob="email-triage"})) > 0'
  );
});

it("exports only allowlisted aggregate timestamps and outcomes", () => {
  expect(renderTriageMetrics(() => JSON.stringify(health), now)).toBe(
    'email_triage_health_state{state="valid"} 1\nemail_triage_last_attempt_seconds 1767226200\nemail_triage_last_success_seconds 0\nemail_triage_outcome{outcome="scope"} 1\n'
  );
});

const finished = "2026-01-01T00:10:05Z";
const earlier = "2026-01-01T00:09:59Z";

it("exports a successful run that completed after its attempt started", () => {
  expect(
    renderTriageMetrics(
      () =>
        JSON.stringify({ ...health, lastSuccessAt: finished, outcome: "ok" }),
      now
    )
  ).toBe(
    'email_triage_health_state{state="valid"} 1\nemail_triage_last_attempt_seconds 1767226200\nemail_triage_last_success_seconds 1767226205\nemail_triage_outcome{outcome="ok"} 1\n'
  );
});

it.each(["auth", "scope", "degraded", "error"])(
  "retains the previous success for %s",
  (outcome) => {
    expect(
      renderTriageMetrics(
        () => JSON.stringify({ ...health, lastSuccessAt: earlier, outcome }),
        now
      )
    ).toContain("email_triage_last_success_seconds 1767226199\n");
  }
);

it.each([
  { lastSuccessAt: null, outcome: "ok" },
  { lastSuccessAt: earlier, outcome: "ok" },
  { lastSuccessAt: finished, outcome: "error" },
  { lastSuccessAt: "2026-01-01T00:12:00Z", outcome: "ok" },
])("rejects inconsistent or future completion: %j", (fields) => {
  expect(
    renderTriageMetrics(() => JSON.stringify({ ...health, ...fields }), now)
  ).toBe('email_triage_health_state{state="invalid"} 1\n');
});

it("delays provisional errors but not auth, scope or degraded outcomes", () => {
  const [auth, scope, degraded, error] = emailTriageAlerts.rules.slice(-4);
  for (const immediate of [auth, scope, degraded]) {
    expect(immediate).not.toHaveProperty("for");
  }
  expect(error).toMatchObject({ alert: "EmailTriageError", for: "15m" });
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
