import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";

import { expect, it, vi } from "vitest";

import { legacyTriageImage } from "../../deploy/email-triage/manifests.ts";
import { stagedTriageCronJob } from "../../deploy/email-triage/stage.ts";
import { renderWriteTransition } from "../../deploy/email-triage/write-transition.ts";

const repository = "ghcr.io/gwkline/homelab/email-triage";
const current = {
  image: `${repository}@sha256:1172ff09b48a872622afd8176f1447466bdcd9e33d3922f74856aaef956912d7`,
  revision: "a332f242418a9a0ec2a03b95453d624db764d9f6",
};
const next = {
  image: `${repository}@sha256:2172ff09b48a872622afd8176f1447466bdcd9e33d3922f74856aaef956912d7`,
  revision: "b332f242418a9a0ec2a03b95453d624db764d9f6",
};
const uid = "11111111-2222-4333-8444-555555555555";
const node = "fixture-storage-1.test";
type Cron = ReturnType<typeof stagedTriageCronJob>;
interface PodSource {
  spec: Pick<Cron["spec"], "jobTemplate">;
}
const pod = (cron: PodSource) => cron.spec.jobTemplate.spec.template.spec;
const worker = (cron: PodSource) => pod(cron).containers[0];
const env = (container: ReturnType<typeof worker>) =>
  Object.fromEntries(container.env.map(({ name, value }) => [name, value]));
const stage = (storage: "longhorn" | "local-path" = "longhorn") => {
  const placement = storage === "local-path" ? node : undefined;
  const cron = stagedTriageCronJob(
    current.image,
    current.revision,
    vi.fn(),
    storage,
    placement
  );
  return {
    cronJob: {
      ...cron,
      metadata: { ...cron.metadata, resourceVersion: "101", uid },
      spec: { ...cron.spec, suspend: Boolean(cron.spec.suspend) },
      status: { active: [] as unknown[] },
    },
    current,
    jobs: {
      apiVersion: "batch/v1",
      items: [] as unknown[],
      kind: "JobList",
      metadata: { resourceVersion: "100" },
    },
    next,
    node: placement,
    resourceVersion: "101",
    storage,
    uid,
  };
};

const patch = (cron: unknown, operations: unknown) =>
  spawnSync(
    "kubectl",
    [
      "patch",
      "--local",
      "--filename=-",
      "--type=json",
      "--patch",
      JSON.stringify(operations),
      "--output=json",
    ],
    { encoding: "utf-8", input: JSON.stringify(cron) }
  );

const apply = (input: ReturnType<typeof stage>, operations: unknown) => {
  const result = patch(input.cronJob, operations);
  expect(result.status, result.stderr).toBe(0);
  input.cronJob = JSON.parse(result.stdout);
  input.resourceVersion = String(Number(input.resourceVersion) + 1);
  input.cronJob.metadata.resourceVersion = input.resourceVersion;
};

const suspended = () => stage();
const inFlight = { metadata: { namespace: "agents" }, status: { active: 1 } };

it.each(["longhorn", "local-path"] as const)(
  "round-trips all phases with %s without changing state or scheduled health",
  (storage) => {
    const input = stage(storage);
    const verify = vi.fn();
    const render = (phase: string) =>
      renderWriteTransition(phase, input, verify);
    const original = structuredClone(input.cronJob.spec);
    input.cronJob.spec.suspend = false;
    const suspend = render("suspend");
    expect(suspend).toStrictEqual([
      { op: "test", path: "/metadata/uid", value: uid },
      { op: "test", path: "/metadata/resourceVersion", value: "101" },
      { op: "test", path: "/spec/suspend", value: false },
      { op: "replace", path: "/spec/suspend", value: true },
    ]);
    apply(input, suspend);
    expect(input.cronJob.spec.suspend).toBe(true);
    apply(input, render("stage-shadow"));
    const scheduledShadow = structuredClone(input.cronJob);
    expect(verify).toHaveBeenCalledWith(current.image, current.revision);
    expect(verify).toHaveBeenCalledWith(next.image, next.revision);
    expect(worker(scheduledShadow)).toMatchObject({
      args: ["--dry-run"],
      image: next.image,
    });
    expect(env(worker(scheduledShadow))).toMatchObject({
      CAP: "50",
      GMAIL_TRANSPORT: "executor-messages",
      MAX_PER_RUN: "16",
      TRIAGE_MODE: "dry-run",
    });
    expect(env(worker(scheduledShadow))).not.toHaveProperty(
      "TRIAGE_PERSONAL_WRITES"
    );
    expect(pod(scheduledShadow).volumes).toStrictEqual(
      original.jobTemplate.spec.template.spec.volumes
    );

    const shadow = render("manual-shadow");
    expect(() => render("canary")).toThrow("owner consent");
    Object.assign(input, { ownerConsented: true, shadowReviewed: true });
    const canary = render("canary");
    for (const job of [shadow, canary]) {
      expect(job).toMatchObject({
        kind: "Job",
        metadata: { name: "email-triage-transition", namespace: "agents" },
        spec: { activeDeadlineSeconds: 1200, backoffLimit: 0 },
      });
      if (!("spec" in job)) {
        throw new Error("expected independent Job");
      }
      expect(job.metadata).not.toHaveProperty("ownerReferences");
      const manual = job.spec.template.spec;
      expect(manual.volumes).toStrictEqual([
        { emptyDir: { sizeLimit: "128Mi" }, name: "tmp" },
        {
          name: "state",
          persistentVolumeClaim: { claimName: "email-triage-state" },
        },
        { emptyDir: {}, name: "health" },
      ]);
      expect(manual.containers[0].volumeMounts).toStrictEqual(
        worker(scheduledShadow).volumeMounts
      );
      expect(manual.containers[0]).toMatchObject({ image: next.image });
      expect(env(manual.containers[0])).toMatchObject({
        CAP: job === canary ? "1" : "50",
        GMAIL_TRANSPORT: "executor-messages",
        MAX_PER_RUN: "16",
        TRIAGE_HEALTH_DIR: "/var/lib/triage-health",
        TRIAGE_MODE: job === canary ? "write" : "dry-run",
      });
      expect(manual.containers[0].args).toStrictEqual(
        job === canary ? [] : ["--dry-run"]
      );
      expect(manual.containers[0]).not.toHaveProperty("command");
      if (job === canary) {
        expect(env(manual.containers[0]).TRIAGE_PERSONAL_WRITES).toBe("yes");
      } else {
        expect(env(manual.containers[0])).not.toHaveProperty(
          "TRIAGE_PERSONAL_WRITES"
        );
      }
    }
    expect(() => render("activate")).toThrow("operator reviews");
    Object.assign(input, { canaryReviewed: true });
    apply(input, render("activate"));
    expect(input.cronJob.spec.suspend).toBe(false);
    expect(worker(input.cronJob).args ?? []).toStrictEqual([]);
    expect(worker(input.cronJob)).not.toHaveProperty("command");
    expect(env(worker(input.cronJob))).toMatchObject({
      CAP: "50",
      GMAIL_TRANSPORT: "executor-messages",
      MAX_PER_RUN: "16",
      TRIAGE_MODE: "write",
      TRIAGE_PERSONAL_WRITES: "yes",
    });
    input.jobs.items = [inFlight];
    input.cronJob.status.active = [{ kind: "Job" }];
    apply(input, render("fast-stop"));
    expect(input.cronJob.spec.suspend).toBe(true);
    expect(env(worker(input.cronJob)).TRIAGE_PERSONAL_WRITES).toBe("yes");
    expect(input.cronJob.status.active).toHaveLength(1);
    expect(() => render("rollback")).toThrow("not terminal");
    input.jobs.items = [];
    input.cronJob.status.active = [];
    apply(input, render("rollback"));
    expect(input.cronJob.spec).toStrictEqual(scheduledShadow.spec);
  }
);

it("uses the Docker exec entrypoint with no default CMD or transport override", () => {
  const dockerfile = readFileSync(
    new URL("../../apps/email-triage/Dockerfile", import.meta.url),
    "utf-8"
  );
  expect(dockerfile.match(/^ENTRYPOINT .+$/gmu)).toStrictEqual([
    'ENTRYPOINT ["/app/email-triage"]',
  ]);
  expect(dockerfile).not.toMatch(/^(?:CMD |ENV GMAIL_TRANSPORT[ =])/mu);
});

it.each([
  "suspend",
  "stage-shadow",
  "manual-shadow",
  "canary",
  "activate",
  "rollback",
])("rejects a pending or active Job before %s", (phase) => {
  for (const item of [inFlight, { metadata: { namespace: "agents" } }]) {
    const input = suspended();
    input.jobs.items = [item];
    expect(() => renderWriteTransition(phase, input, vi.fn())).toThrow(
      "not terminal"
    );
  }
  const input = suspended();
  input.cronJob.status.active = [{ kind: "Job" }];
  expect(() => renderWriteTransition(phase, input, vi.fn())).toThrow(
    "not terminal"
  );
});

it("accepts terminal Jobs and known API defaults but rejects incomplete or foreign lists", () => {
  const input = suspended();
  input.jobs.items = [
    {
      metadata: { namespace: "agents" },
      status: { conditions: [{ status: "True", type: "Failed" }] },
    },
  ];
  Object.assign(pod(input.cronJob), {
    dnsPolicy: "ClusterFirst",
    schedulerName: "default-scheduler",
  });
  expect(renderWriteTransition("stage-shadow", input, vi.fn())).toBeInstanceOf(
    Array
  );
  expect(() =>
    renderWriteTransition(
      "stage-shadow",
      {
        ...input,
        jobs: {
          ...input.jobs,
          metadata: { ...input.jobs.metadata, continue: "cursor" },
        },
      },
      vi.fn()
    )
  ).toThrow("complete namespace JobList");
  input.jobs.items = [{ metadata: { namespace: "other" } }];
  expect(() => renderWriteTransition("stage-shadow", input, vi.fn())).toThrow(
    "triage namespace"
  );
});

it.each([
  legacyTriageImage,
  `${repository}:latest`,
  `${repository}:release`,
  `${repository}@sha256:${"a".repeat(64)}`,
  current.image,
])("rejects an unsafe or unchanged target release: %s", (image) => {
  const input = suspended();
  expect(() =>
    renderWriteTransition(
      "stage-shadow",
      {
        ...input,
        next: { ...next, image },
      },
      vi.fn()
    )
  ).toThrow();
});

it("requires the exact live digest and suppresses verification error details", () => {
  const input = suspended();
  worker(input.cronJob).image = next.image;
  expect(() => renderWriteTransition("stage-shadow", input, vi.fn())).toThrow(
    "spec drift"
  );
  expect(() =>
    renderWriteTransition("stage-shadow", suspended(), () => {
      throw new Error("fixture-private-account@example.test");
    })
  ).toThrow(
    /^Release or placement validation failed; require an approved main signature\.$/u
  );
});

it.each(["uid", "resourceVersion"] as const)(
  "rejects %s drift before and after rendering",
  (field) => {
    const input = suspended();
    const operations = renderWriteTransition("stage-shadow", input, vi.fn());
    const emergency = renderWriteTransition("fast-stop", input, vi.fn());
    input.cronJob.metadata[field] =
      field === "uid" ? uid.replace("1111", "2222") : "999";
    expect(() => renderWriteTransition("stage-shadow", input, vi.fn())).toThrow(
      "identity or resource version changed"
    );
    expect(patch(input.cronJob, operations).status).toBe(1);
    expect(() => renderWriteTransition("fast-stop", input)).toThrow(
      "identity or resource version changed"
    );
    expect(patch(input.cronJob, emergency).status).toBe(1);
  }
);

it.each([
  { name: "CAP", value: "51" },
  { name: "CAP", value: "1" },
  { name: "GMAIL_TRANSPORT", value: "oauth" },
  { name: "MAX_PER_RUN", value: "40" },
  { name: "TRIAGE_MODE", value: "write" },
  { name: "TRIAGE_PERSONAL_WRITES", value: "yes" },
  { name: "TRIAGE_STATE_DIR", value: "/etc" },
  { name: "TRIAGE_HEALTH_DIR", value: "/var/lib/triage" },
])("rejects env drift without echoing it: %j", (entry) => {
  const input = suspended();
  apply(input, renderWriteTransition("stage-shadow", input, vi.fn()));
  const operations = renderWriteTransition(
    "activate",
    {
      ...input,
      canaryReviewed: true,
      ownerConsented: true,
      shadowReviewed: true,
    },
    vi.fn()
  );
  const environment = worker(input.cronJob).env;
  const index = environment.findIndex(({ name }) => name === entry.name);
  if (index === -1) {
    environment.push(entry);
  } else {
    environment[index] = entry;
  }
  expect(() => renderWriteTransition("manual-shadow", input, vi.fn())).toThrow(
    "spec drift"
  );
  expect(patch(input.cronJob, operations).status).toBe(1);
});

it.each(["--dry-run", "missing-writes"] as const)(
  "rejects inconsistent active mode: %s",
  (drift) => {
    const input = suspended();
    apply(input, renderWriteTransition("stage-shadow", input, vi.fn()));
    apply(
      input,
      renderWriteTransition(
        "activate",
        {
          ...input,
          canaryReviewed: true,
          ownerConsented: true,
          shadowReviewed: true,
        },
        vi.fn()
      )
    );
    apply(input, renderWriteTransition("fast-stop", input));
    const container = worker(input.cronJob);
    if (drift === "--dry-run") {
      container.args = [drift];
    } else {
      container.env = container.env.filter(
        ({ name }) => name !== "TRIAGE_PERSONAL_WRITES"
      );
    }
    expect(() => renderWriteTransition("rollback", input, vi.fn())).toThrow(
      "spec drift"
    );
  }
);

it("suspends an active writer with schedule drift without rewriting its spec", () => {
  const input = suspended();
  const verify = vi.fn();
  apply(input, renderWriteTransition("stage-shadow", input, verify));
  Object.assign(input, {
    canaryReviewed: true,
    ownerConsented: true,
    shadowReviewed: true,
  });
  apply(input, renderWriteTransition("activate", input, verify));
  input.cronJob.spec.schedule =
    "45 * * * *" as typeof input.cronJob.spec.schedule;
  const drifted = structuredClone(input.cronJob.spec);
  input.jobs.items = [inFlight];
  const emergencyVerify = vi.fn();
  const operations = renderWriteTransition("fast-stop", input, emergencyVerify);
  expect(emergencyVerify).not.toHaveBeenCalled();
  expect(operations).toStrictEqual([
    { op: "test", path: "/metadata/uid", value: uid },
    {
      op: "test",
      path: "/metadata/resourceVersion",
      value: input.resourceVersion,
    },
    { op: "add", path: "/spec/suspend", value: true },
  ]);
  apply(input, operations);
  expect(input.cronJob.spec).toStrictEqual({ ...drifted, suspend: true });
  input.jobs.items = [];
  expect(() => renderWriteTransition("rollback", input, verify)).toThrow(
    "spec drift"
  );
});

it("rejects unsafe mounts and never emits snapshot metadata, credentials, or mail data", () => {
  const fixture = "fixture-private-account@example.test";
  const input = suspended();
  Object.assign(input.cronJob.metadata, {
    annotations: { "fixture.example/mail": fixture },
  });
  expect(
    JSON.stringify(renderWriteTransition("stage-shadow", input, vi.fn()))
  ).not.toContain(fixture);
  worker(input.cronJob).volumeMounts.push({ mountPath: "/etc", name: "state" });
  expect(() => renderWriteTransition("stage-shadow", input, vi.fn())).toThrow(
    "spec drift"
  );
  const supplied = { ...input, secret: fixture, uid: fixture };
  const result = spawnSync(
    process.execPath,
    ["deploy/email-triage/write-transition.ts", "stage-shadow"],
    {
      encoding: "utf-8",
      input: JSON.stringify(supplied),
    }
  );
  expect(result.status).toBe(1);
  expect(result.stdout).toBe("");
  expect(result.stderr).toBe("Invalid snapshot identity.\n");
});
