import { readFileSync } from "node:fs";
import { isDeepStrictEqual } from "node:util";

import { stagedTriageCronJob } from "./stage.ts";

const phases = [
  "suspend",
  "stage-shadow",
  "manual-shadow",
  "canary",
  "activate",
  "fast-stop",
] as const;

type Phase = (typeof phases)[number];
type Verify = NonNullable<Parameters<typeof stagedTriageCronJob>[2]>;
type StagedCronJob = ReturnType<typeof stagedTriageCronJob>;
type CronJob = Omit<StagedCronJob, "spec"> & {
  spec: Omit<StagedCronJob["spec"], "suspend"> & { suspend: boolean };
};
type RecordValue = Record<string, unknown>;
type Mode = "executor-shadow" | "shadow" | "canary" | "active";

const name = "email-triage";
const namespace = "agents";
const containerPath = "/spec/jobTemplate/spec/template/spec/containers/0";
const uidPattern = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/u;
const versionPattern = /^[1-9][0-9]*$/u;

class TransitionError extends Error {
  override name = "TransitionError";
}

const fail = (reason: string): never => {
  throw new TransitionError(reason);
};

const object = (value: unknown): RecordValue =>
  typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as RecordValue)
    : fail("Invalid transition input.");

const array = (value: unknown): unknown[] =>
  Array.isArray(value) ? value : fail("Invalid transition input.");

const string = (value: unknown): string =>
  typeof value === "string" ? value : fail("Invalid transition input.");

const identity = (value: unknown, pattern: RegExp) => {
  const text = string(value);
  return pattern.test(text) ? text : fail("Invalid snapshot identity.");
};

const worker = (cron: CronJob) =>
  cron.spec.jobTemplate.spec.template.spec.containers[0];

const configured = (cron: CronJob, mode: Mode, suspend: boolean) => {
  const result: CronJob = structuredClone(cron);
  const container = worker(result);
  result.spec.suspend = suspend;
  if (mode === "executor-shadow") {
    return result;
  }
  const writes = mode === "active" || mode === "canary";
  container.args = writes ? [] : ["--dry-run"];
  for (const entry of container.env) {
    if (entry.name === "GMAIL_TRANSPORT") {
      entry.value = "executor-messages";
    } else if (entry.name === "TRIAGE_MODE") {
      entry.value = writes ? "write" : "dry-run";
    }
  }
  container.env.push({ name: "CAP", value: mode === "canary" ? "1" : "50" });
  if (writes) {
    container.env.push({ name: "TRIAGE_PERSONAL_WRITES", value: "yes" });
  }
  return result;
};

const omitDefaults = (actual: RecordValue, defaults: RecordValue) => {
  for (const [key, value] of Object.entries(defaults)) {
    if (isDeepStrictEqual(actual[key], value)) {
      Reflect.deleteProperty(actual, key);
    }
  }
};

const matches = (spec: RecordValue, expected: CronJob) => {
  const actual = structuredClone(spec);
  const job = object(actual.jobTemplate);
  const jobSpec = object(job.spec);
  const template = object(jobSpec.template);
  const templateMetadata = object(template.metadata);
  const pod = object(template.spec);
  const containers = array(pod.containers);
  if (containers.length !== 1) {
    return false;
  }
  const container = object(containers[0]);

  omitDefaults(job, { metadata: { creationTimestamp: null } });
  omitDefaults(jobSpec, {
    completionMode: "NonIndexed",
    completions: 1,
    manualSelector: false,
    parallelism: 1,
    podReplacementPolicy: "TerminatingOrFailed",
    suspend: false,
  });
  omitDefaults(templateMetadata, {
    creationTimestamp: null,
  });
  const labels = object(templateMetadata.labels);
  if (labels["app.kubernetes.io/name"] === name) {
    delete labels["app.kubernetes.io/name"];
  }
  omitDefaults(pod, {
    dnsPolicy: "ClusterFirst",
    enableServiceLinks: true,
    schedulerName: "default-scheduler",
    terminationGracePeriodSeconds: 30,
  });
  omitDefaults(container, {
    terminationMessagePath: "/dev/termination-log",
    terminationMessagePolicy: "File",
  });
  if (!Object.hasOwn(container, "args")) {
    container.args = [];
  }
  return isDeepStrictEqual(actual, expected.spec);
};

const busy = (cron: RecordValue, snapshot: unknown) => {
  const jobs = object(snapshot);
  const metadata = object(jobs.metadata);
  if (
    jobs.kind !== "JobList" ||
    jobs.apiVersion !== "batch/v1" ||
    (metadata.continue !== undefined && metadata.continue !== "")
  ) {
    fail("Expected a complete namespace JobList.");
  }
  identity(metadata.resourceVersion, versionPattern);
  const active =
    cron.status === undefined ? undefined : object(cron.status).active;
  return (
    (active !== undefined && array(active).length > 0) ||
    array(jobs.items).some((item) => {
      const job = object(item);
      if (object(job.metadata).namespace !== namespace) {
        fail("Expected Jobs from the triage namespace.");
      }
      const status = job.status === undefined ? {} : object(job.status);
      if (status.active !== undefined && status.active !== 0) {
        return true;
      }
      return !array(status.conditions ?? []).some((entry) => {
        const condition = object(entry);
        return (
          condition.status === "True" &&
          (condition.type === "Complete" || condition.type === "Failed")
        );
      });
    })
  );
};

const independentJob = (cron: CronJob) => {
  const { spec } = cron.spec.jobTemplate;
  const { spec: pod } = spec.template;
  return {
    apiVersion: "batch/v1",
    kind: "Job",
    metadata: { name: "email-triage-transition", namespace },
    spec: {
      ...spec,
      template: {
        ...spec.template,
        spec: {
          ...pod,
          volumes: pod.volumes.map((volume) =>
            volume.name === "health" ? { emptyDir: {}, name: "health" } : volume
          ),
        },
      },
    },
  };
};

const test = (path: string, value: unknown) => ({ op: "test", path, value });
const replace = (path: string, value: unknown) => ({
  op: "replace",
  path,
  value,
});

const snapshot = (input: RecordValue) => {
  const cron = object(input.cronJob);
  const metadata = object(cron.metadata);
  const spec = object(cron.spec);
  const uid = identity(input.uid, uidPattern);
  const resourceVersion = identity(input.resourceVersion, versionPattern);
  if (
    cron.apiVersion !== "batch/v1" ||
    cron.kind !== "CronJob" ||
    metadata.namespace !== namespace ||
    metadata.name !== name ||
    metadata.uid !== uid ||
    metadata.resourceVersion !== resourceVersion ||
    metadata.deletionTimestamp !== undefined
  ) {
    fail("CronJob identity or resource version changed.");
  }
  return { cron, resourceVersion, spec, uid };
};

const checkReadiness = (
  phase: Phase,
  input: RecordValue,
  cron: RecordValue
) => {
  if (phase !== "fast-stop" && busy(cron, input.jobs)) {
    fail("A Job is not terminal; wait before proceeding.");
  }
  if (
    ((phase === "canary" || phase === "activate") &&
      (input.shadowReviewed !== true || input.ownerConsented !== true)) ||
    (phase === "activate" && input.canaryReviewed !== true)
  ) {
    fail("Required operator reviews or owner consent were not confirmed.");
  }
};

const releaseFor = (input: RecordValue, verify: Verify | undefined) => {
  const { storage } = input;
  if (storage !== "longhorn" && storage !== "local-path") {
    return fail("Choose the existing storage variant.");
  }
  const node = input.node === undefined ? undefined : string(input.node);
  return (key: "current" | "next") => {
    const expected = object(input[key]);
    try {
      return stagedTriageCronJob(
        string(expected.image),
        string(expected.revision),
        verify,
        storage,
        node
      );
    } catch {
      return fail(
        "Release or placement validation failed; require an approved main signature."
      );
    }
  };
};

const checkSpec = (
  phase: Phase,
  spec: RecordValue,
  release: ReturnType<typeof releaseFor>
) => {
  const legacy = phase === "suspend" || phase === "stage-shadow";
  const source = release(legacy ? "current" : "next");
  const expected = configured(
    source,
    legacy ? "executor-shadow" : "shadow",
    phase !== "suspend"
  );
  if (
    !matches(spec, expected) &&
    !(
      phase === "fast-stop" &&
      (matches(spec, configured(source, "active", false)) ||
        matches(spec, configured(source, "active", true)))
    )
  ) {
    fail("CronJob spec drift or unexpected transition phase.");
  }
  return source;
};

const render = (phase: Phase, data: unknown, verify: Verify | undefined) => {
  const input = object(data);
  const { cron, resourceVersion, spec, uid } = snapshot(input);
  checkReadiness(phase, input, cron);
  const release = releaseFor(input, verify);
  const source = checkSpec(phase, spec, release);
  if (phase === "manual-shadow" || phase === "canary") {
    return independentJob(
      configured(source, phase === "canary" ? "canary" : "shadow", true)
    );
  }

  const guards = [
    test("/metadata/uid", uid),
    test("/metadata/resourceVersion", resourceVersion),
  ];
  if (phase === "suspend") {
    return [
      ...guards,
      test("/spec/suspend", false),
      replace("/spec/suspend", true),
    ];
  }

  const next = phase === "stage-shadow" ? release("next") : source;
  if (phase === "stage-shadow" && worker(next).image === worker(source).image) {
    fail("Staging requires a different approved worker digest.");
  }
  const activate = phase === "activate";
  const target = worker(
    configured(next, activate ? "active" : "shadow", !activate)
  );
  return [
    ...guards,
    test("/spec", structuredClone(spec)),
    ...(phase === "fast-stop" ? [replace("/spec/suspend", true)] : []),
    ...(phase === "stage-shadow"
      ? [replace(`${containerPath}/image`, target.image)]
      : []),
    { op: "add", path: `${containerPath}/args`, value: target.args },
    replace(`${containerPath}/env`, target.env),
    ...(activate ? [replace("/spec/suspend", false)] : []),
  ];
};

export const renderWriteTransition = (
  phase: string,
  data: unknown,
  verify?: Verify
) => {
  try {
    const selected = phases.find((entry) => entry === phase);
    return selected === undefined
      ? fail("Invalid transition phase.")
      : render(selected, data, verify);
  } catch (error) {
    if (error instanceof TransitionError) {
      throw error;
    }
    return fail("Invalid transition input.");
  }
};

if (import.meta.main) {
  try {
    const [phase, ...extra] = process.argv.slice(2);
    if (!phase || extra.length > 0) {
      throw new TransitionError(
        "Specify one transition phase and supply its JSON input on stdin."
      );
    }
    const output = renderWriteTransition(
      phase,
      JSON.parse(readFileSync(0, "utf-8"))
    );
    process.stdout.write(`${JSON.stringify(output, null, 2)}\n`);
  } catch (error) {
    process.stderr.write(
      error instanceof TransitionError
        ? `${error.message}\n`
        : "Invalid transition input.\n"
    );
    process.exitCode = 1;
  }
}
