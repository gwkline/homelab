import { Schema } from "effect";

// How the controller treats a tick that overlaps a running Job: Allow starts
// another, Forbid skips it, Replace cancels the running one. The API's own
// closed set, so no consumer ever matches a free-form string.
export const CronJobConcurrencyPolicy = Schema.Literals([
  "Allow",
  "Forbid",
  "Replace",
]);
export type CronJobConcurrencyPolicy = typeof CronJobConcurrencyPolicy.Type;

// A CronJob's jobTemplate is an ordinary batch/v1 JobSpec, so its enumerated
// fields have the same closed sets a standalone Job declares.
export const JobCompletionMode = Schema.Literals(["NonIndexed", "Indexed"]);
export type JobCompletionMode = typeof JobCompletionMode.Type;

export const PodRestartPolicy = Schema.Literals([
  "Always",
  "OnFailure",
  "Never",
]);
export type PodRestartPolicy = typeof PodRestartPolicy.Type;

export const PodReplacementPolicy = Schema.Literals([
  "Failed",
  "Succeeded",
  "TerminatingOrFailed",
]);
export type PodReplacementPolicy = typeof PodReplacementPolicy.Type;

export const PodFailurePolicyAction = Schema.Literals([
  "FailJob",
  "Ignore",
  "FailIndex",
  "Count",
]);
export type PodFailurePolicyAction = typeof PodFailurePolicyAction.Type;

export const PodFailurePolicyOperator = Schema.Literals(["In", "NotIn"]);
export type PodFailurePolicyOperator = typeof PodFailurePolicyOperator.Type;

// The batch controller reports condition status as a tri-state, not a
// boolean: Unknown means it could not decide, and folding that into false
// would claim a failure the cluster never reported.
export const JobConditionStatus = Schema.Literals(["True", "False", "Unknown"]);
export type JobConditionStatus = typeof JobConditionStatus.Type;

const EnvVar = Schema.Struct({
  name: Schema.String,
  value: Schema.optional(Schema.String),
});

// Only the container fields the console reads; the rest of the pod template
// (resources, securityContext, mounts) stays out of the domain.
const JobContainer = Schema.Struct({
  args: Schema.optional(Schema.Array(Schema.String)),
  command: Schema.optional(Schema.Array(Schema.String)),
  env: Schema.optional(Schema.Array(EnvVar)),
  image: Schema.optional(Schema.String),
  name: Schema.String,
});

const JobPodTemplate = Schema.Struct({
  metadata: Schema.optional(
    Schema.Struct({
      labels: Schema.optional(Schema.Record(Schema.String, Schema.String)),
    })
  ),
  spec: Schema.Struct({
    containers: Schema.Array(JobContainer),
    initContainers: Schema.optional(Schema.Array(JobContainer)),
    nodeName: Schema.optional(Schema.String),
    priorityClassName: Schema.optional(Schema.String),
    restartPolicy: PodRestartPolicy,
    serviceAccountName: Schema.optional(Schema.String),
  }),
});

const OnExitCodes = Schema.Struct({
  containerName: Schema.optional(Schema.String),
  operator: PodFailurePolicyOperator,
  values: Schema.Array(Schema.Natural),
});

const PodFailurePolicyRule = Schema.Struct({
  action: PodFailurePolicyAction,
  onExitCodes: Schema.optional(OnExitCodes),
  onPodConditions: Schema.optional(
    Schema.Array(
      Schema.Struct({
        status: JobConditionStatus,
        // The pod condition vocabulary is open (controllers add their own
        // types), so this stays a string rather than a false closed set.
        type: Schema.String,
      })
    )
  ),
});

const JobSpec = Schema.Struct({
  activeDeadlineSeconds: Schema.optional(Schema.Natural),
  backoffLimit: Schema.optional(Schema.Natural),
  completionMode: Schema.optional(JobCompletionMode),
  completions: Schema.optional(Schema.Natural),
  parallelism: Schema.optional(Schema.Natural),
  podFailurePolicy: Schema.optional(
    Schema.Struct({
      rules: Schema.Array(PodFailurePolicyRule),
    })
  ),
  podReplacementPolicy: Schema.optional(PodReplacementPolicy),
  suspend: Schema.optional(Schema.Boolean),
  template: JobPodTemplate,
  ttlSecondsAfterFinished: Schema.optional(Schema.Natural),
});

const JobTemplate = Schema.Struct({
  metadata: Schema.optional(
    Schema.Struct({
      annotations: Schema.optional(Schema.Record(Schema.String, Schema.String)),
      labels: Schema.optional(Schema.Record(Schema.String, Schema.String)),
    })
  ),
  spec: JobSpec,
});

// A reference to a Job the controller started for this CronJob. Every field
// is optional in the API, so none is invented when the reference omits it.
const ObjectReference = Schema.Struct({
  apiVersion: Schema.optional(Schema.String),
  fieldPath: Schema.optional(Schema.String),
  kind: Schema.optional(Schema.String),
  name: Schema.optional(Schema.String),
  namespace: Schema.optional(Schema.String),
  resourceVersion: Schema.optional(Schema.String),
  uid: Schema.optional(Schema.String),
});

const ManualRunContainer = Schema.Struct({
  env: Schema.optionalKey(
    Schema.Array(
      Schema.Struct({
        valueFrom: Schema.optionalKey(
          Schema.Struct({ secretKeyRef: Schema.optionalKey(Schema.Unknown) })
        ),
      })
    )
  ),
  envFrom: Schema.optionalKey(
    Schema.Array(
      Schema.Struct({ secretRef: Schema.optionalKey(Schema.Unknown) })
    )
  ),
});
const ManualRunTemplate = Schema.Struct({
  spec: Schema.Struct({
    manualSelector: Schema.optionalKey(Schema.Boolean),
    template: Schema.Struct({
      metadata: Schema.optionalKey(
        Schema.Struct({
          labels: Schema.optionalKey(
            Schema.Record(Schema.String, Schema.String)
          ),
        })
      ),
      spec: Schema.Struct({
        containers: Schema.Array(ManualRunContainer),
        imagePullSecrets: Schema.optionalKey(Schema.Array(Schema.Unknown)),
        initContainers: Schema.optionalKey(Schema.Array(ManualRunContainer)),
        serviceAccountName: Schema.optionalKey(Schema.String),
        volumes: Schema.optionalKey(
          Schema.Array(Schema.Record(Schema.String, Schema.Unknown))
        ),
      }),
    }),
  }),
});

const usesSecret = (container: typeof ManualRunContainer.Type) =>
  container.env?.some(
    (env) => env.valueFrom && "secretKeyRef" in env.valueFrom
  ) || container.envFrom?.some((env) => "secretRef" in env);

export const allowsManualRun = (input: unknown): boolean => {
  const parsed = Schema.decodeUnknownOption(ManualRunTemplate)(input);
  if (parsed._tag === "None" || parsed.value.spec.manualSelector === true) {
    return false;
  }
  const { metadata, spec } = parsed.value.spec.template;
  return (
    (spec.serviceAccountName === undefined ||
      spec.serviceAccountName === "default") &&
    (spec.imagePullSecrets?.length ?? 0) === 0 &&
    !spec.volumes?.some(
      (volume) =>
        !(
          "emptyDir" in volume ||
          "configMap" in volume ||
          "downwardAPI" in volume
        )
    ) &&
    !spec.containers.some(usesSecret) &&
    !spec.initContainers?.some(usesSecret) &&
    !Object.keys(metadata?.labels ?? {}).some((key) =>
      key.startsWith("factory.gwkline.io/")
    )
  );
};

// A batch/v1 CronJob as the API returns it. The k8s boundary decodes the
// watch body into this, so the list and detail pages branch on literals
// rather than matching strings. Policy fields the API defaults (Allow,
// suspend false) stay absent when omitted instead of being filled in here,
// and a schedule that has never run keeps its timestamps absent, because
// neither is a reading the cluster made. The cron grammar itself belongs to
// its own schema; this one carries the string unchanged.
export const CronJob = Schema.Struct({
  manualRunAllowed: Schema.optionalKey(Schema.Boolean),
  metadata: Schema.Struct({
    annotations: Schema.optional(Schema.Record(Schema.String, Schema.String)),
    creationTimestamp: Schema.String,
    deletionTimestamp: Schema.optional(Schema.String),
    generation: Schema.optional(Schema.Natural),
    labels: Schema.optional(Schema.Record(Schema.String, Schema.String)),
    name: Schema.String,
    namespace: Schema.String,
    uid: Schema.optional(Schema.String),
  }),
  spec: Schema.Struct({
    concurrencyPolicy: Schema.optional(CronJobConcurrencyPolicy),
    failedJobsHistoryLimit: Schema.optional(Schema.Natural),
    jobTemplate: JobTemplate,
    schedule: Schema.String,
    startingDeadlineSeconds: Schema.optional(Schema.Natural),
    successfulJobsHistoryLimit: Schema.optional(Schema.Natural),
    suspend: Schema.optional(Schema.Boolean),
    timeZone: Schema.optional(Schema.String),
  }),
  status: Schema.optional(
    Schema.Struct({
      active: Schema.optional(Schema.Array(ObjectReference)),
      lastScheduleTime: Schema.optional(Schema.String),
      lastSuccessfulTime: Schema.optional(Schema.String),
    })
  ),
});
export type CronJob = typeof CronJob.Type;
