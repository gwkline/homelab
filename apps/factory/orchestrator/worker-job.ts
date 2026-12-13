// Worker Job for one Run, rendered from its RunProfile. The profile owns the
// image, service account, resources, priority class, work-volume size and Job
// lifetime; the orchestrator supplies only the run's own inputs.
//
// The clone runs in its own container, the only one given the GitHub token
// (ADR-001 D6): the agent reads untrusted text, and anything in its
// container's env stays readable in /proc/1/environ. The model credential is a
// file mount for the same reason.
import {
  FactoryRunProfile,
  FactoryRunProfileName,
  FactoryRunTarget,
} from "@homelab/domain/factory-run";
import { Data, Effect, Schema, SchemaGetter } from "effect";

const SandboxNamespace = Schema.Literals(["sandbox"]);
const ApiVersion = Schema.Literals(["batch/v1"]);
const JobKind = Schema.Literals(["Job"]);
const RestartPolicy = Schema.Literals(["Never"]);
const ImagePullPolicy = Schema.Literals(["Always"]);
const SeccompProfileType = Schema.Literals(["RuntimeDefault"]);

const CloneCommand = Schema.Literals(["/usr/local/bin/prepare"]);
const CloneContainerName = Schema.Literals(["clone"]);
const WorkerContainerName = Schema.Literals(["worker"]);

const VolumeName = Schema.Literals(["work", "out", "opencode-auth"]);
const WorkVolumeName = Schema.Literals(["work"]);
const OutVolumeName = Schema.Literals(["out"]);
const AuthVolumeName = Schema.Literals(["opencode-auth"]);

const CloneEnvName = Schema.Literals([
  "FACTORY_REPO",
  "GH_TOKEN",
  "FACTORY_CLONE_REF",
]);
const WorkerEnvName = Schema.Literals([
  "FACTORY_REPO",
  "FACTORY_ISSUE",
  "FACTORY_PROFILE",
  "WORKER_CMD",
  "OPENCODE_AUTH_FILE",
  "FACTORY_BRIEF_B64",
  "FACTORY_SECURITY_MODE",
]);
const EnvName = Schema.Union([CloneEnvName, WorkerEnvName]);

const SecretKeyRef = Schema.Struct({
  key: Schema.Literals(["token"]),
  name: Schema.Literals(["github-token"]),
});

const EnvVarSchema = Schema.Struct({
  name: EnvName,
  value: Schema.optionalKey(Schema.String),
  valueFrom: Schema.optionalKey(Schema.Struct({ secretKeyRef: SecretKeyRef })),
});
type EnvVar = typeof EnvVarSchema.Type;

const ResourceList = Schema.Record(Schema.String, Schema.String);
const ContainerResources = Schema.Struct({
  limits: ResourceList,
  requests: ResourceList,
});

const RestrictedContainerContext = Schema.Struct({
  allowPrivilegeEscalation: Schema.Literals([false]),
  capabilities: Schema.Struct({ drop: Schema.Array(Schema.Literals(["ALL"])) }),
});

const RestrictedPodContext = Schema.Struct({
  runAsNonRoot: Schema.Literals([true]),
  runAsUser: Schema.Literals([1000]),
  seccompProfile: Schema.Struct({ type: SeccompProfileType }),
});

const VolumeMount = Schema.Struct({
  mountPath: Schema.String,
  name: VolumeName,
  readOnly: Schema.optionalKey(Schema.Boolean),
});

const CloneContainer = Schema.Struct({
  command: Schema.Array(CloneCommand),
  env: Schema.Array(EnvVarSchema),
  image: Schema.String,
  imagePullPolicy: ImagePullPolicy,
  name: CloneContainerName,
  resources: ContainerResources,
  securityContext: RestrictedContainerContext,
  volumeMounts: Schema.Array(VolumeMount),
});

const WorkerContainer = Schema.Struct({
  env: Schema.Array(EnvVarSchema),
  image: Schema.String,
  imagePullPolicy: ImagePullPolicy,
  name: WorkerContainerName,
  resources: ContainerResources,
  securityContext: RestrictedContainerContext,
  volumeMounts: Schema.Array(VolumeMount),
});

const EmptyDirVolume = Schema.Struct({
  emptyDir: Schema.Struct({ sizeLimit: Schema.String }),
  name: Schema.Union([WorkVolumeName, OutVolumeName]),
});

const AuthVolume = Schema.Struct({
  name: AuthVolumeName,
  secret: Schema.Struct({
    items: Schema.Array(
      Schema.Struct({
        key: Schema.Literals(["auth-b64"]),
        path: Schema.Literals(["auth-b64"]),
      })
    ),
    optional: Schema.Literals([true]),
    secretName: Schema.Literals(["factory-opencode-auth"]),
  }),
});

const VolumeSchema = Schema.Union([EmptyDirVolume, AuthVolume]);
type Volume = typeof VolumeSchema.Type;

const ProfileLabel = Schema.Struct({
  "factory.gwkline.io/profile": FactoryRunProfileName,
});

const PodTemplate = Schema.Struct({
  metadata: Schema.Struct({ labels: ProfileLabel }),
  spec: Schema.Struct({
    automountServiceAccountToken: Schema.Literals([false]),
    containers: Schema.Array(WorkerContainer),
    initContainers: Schema.Array(CloneContainer),
    priorityClassName: Schema.String,
    restartPolicy: RestartPolicy,
    securityContext: RestrictedPodContext,
    serviceAccountName: Schema.String,
    volumes: Schema.Array(VolumeSchema),
  }),
});

export const WorkerJobManifestSchema = Schema.Struct({
  apiVersion: ApiVersion,
  kind: JobKind,
  metadata: Schema.Struct({
    labels: Schema.Struct({
      "factory.gwkline.io/issue": Schema.String,
      "factory.gwkline.io/profile": FactoryRunProfileName,
    }),
    name: Schema.String,
    namespace: SandboxNamespace,
  }),
  spec: Schema.Struct({
    activeDeadlineSeconds: Schema.Natural,
    backoffLimit: Schema.Natural,
    template: PodTemplate,
    ttlSecondsAfterFinished: Schema.Natural,
  }),
});
export type WorkerJobManifest = typeof WorkerJobManifestSchema.Type;

const DnsSubdomain = Schema.String.check(
  Schema.isPattern(/^[a-z0-9](?:[-a-z0-9.]*[a-z0-9])?$/u)
).check(Schema.isMaxLength(253));

// The shell passed an unset ref as an empty string, and the render omits the
// env var for both, so an empty value decodes as absent rather than an error.
const AbsentWhenEmpty = Schema.NullOr(Schema.String).pipe(
  Schema.decodeTo(Schema.NullOr(Schema.NonEmptyString), {
    decode: SchemaGetter.transform((raw: string | null) =>
      raw === null || raw.length === 0 ? null : raw
    ),
    encode: SchemaGetter.transform((value: string | null) => value ?? ""),
  })
);

export const WorkerJobRequestSchema = Schema.Struct({
  briefBase64: Schema.NonEmptyString,
  cloneRef: AbsentWhenEmpty,
  jobName: DnsSubdomain,
  profile: FactoryRunProfile,
  target: FactoryRunTarget,
  workerCommand: Schema.NonEmptyString,
});
export type WorkerJobRequest = typeof WorkerJobRequestSchema.Type;

export const WorkerJobErrorKindSchema = Schema.Literals(["config"]);
export type WorkerJobErrorKind = typeof WorkerJobErrorKindSchema.Type;

export class WorkerJobError extends Data.TaggedError("WorkerJobError")<{
  readonly kind: WorkerJobErrorKind;
  readonly message: string;
}> {}

const configError = (message: string): WorkerJobError =>
  new WorkerJobError({ kind: "config", message });

const restrictedContainerContext =
  (): typeof RestrictedContainerContext.Type => ({
    allowPrivilegeEscalation: false,
    capabilities: { drop: ["ALL"] },
  });

const restrictedPodContext = (): typeof RestrictedPodContext.Type => ({
  runAsNonRoot: true,
  runAsUser: 1000,
  seccompProfile: { type: "RuntimeDefault" },
});

const cloneEnv = (request: WorkerJobRequest): readonly EnvVar[] => {
  const base: readonly EnvVar[] = [
    { name: "FACTORY_REPO", value: request.target.repo },
    {
      name: "GH_TOKEN",
      valueFrom: {
        secretKeyRef: { key: "token", name: "github-token" },
      },
    },
  ];
  // A repair run checks out the existing PR branch; an ordinary run must not
  // name a ref at all, because prepare would then try to fetch it.
  return request.cloneRef === null
    ? base
    : [...base, { name: "FACTORY_CLONE_REF", value: request.cloneRef }];
};

const workerEnv = (request: WorkerJobRequest): readonly EnvVar[] => [
  { name: "FACTORY_REPO", value: request.target.repo },
  { name: "FACTORY_ISSUE", value: String(request.target.issue) },
  { name: "FACTORY_PROFILE", value: request.profile.name },
  { name: "WORKER_CMD", value: request.workerCommand },
  { name: "OPENCODE_AUTH_FILE", value: "/secrets/opencode/auth-b64" },
  { name: "FACTORY_BRIEF_B64", value: request.briefBase64 },
  { name: "FACTORY_SECURITY_MODE", value: "per-issue" },
];

const volumes = (profile: FactoryRunProfile): readonly Volume[] => [
  { emptyDir: { sizeLimit: profile.workSizeLimit }, name: "work" },
  { emptyDir: { sizeLimit: "64Mi" }, name: "out" },
  {
    name: "opencode-auth",
    secret: {
      items: [{ key: "auth-b64", path: "auth-b64" }],
      optional: true,
      secretName: "factory-opencode-auth",
    },
  },
];

const renderWorkerJob = (
  request: WorkerJobRequest,
  ephemeralStorageLimit: string
): WorkerJobManifest => {
  const { profile, target } = request;
  return {
    apiVersion: "batch/v1",
    kind: "Job",
    metadata: {
      labels: {
        "factory.gwkline.io/issue": String(target.issue),
        "factory.gwkline.io/profile": profile.name,
      },
      name: request.jobName,
      namespace: "sandbox",
    },
    spec: {
      activeDeadlineSeconds: profile.activeDeadlineSeconds,
      backoffLimit: profile.backoffLimit,
      template: {
        metadata: { labels: { "factory.gwkline.io/profile": profile.name } },
        spec: {
          automountServiceAccountToken: false,
          containers: [
            {
              // The profile's own limits/requests ride on the agent; only the
              // clone is a fixed, small container with the work disk's bound.
              env: workerEnv(request),
              image: profile.image,
              imagePullPolicy: "Always",
              name: "worker",
              resources: profile.resources,
              securityContext: restrictedContainerContext(),
              volumeMounts: [
                { mountPath: "/work", name: "work" },
                { mountPath: "/out", name: "out" },
                {
                  mountPath: "/secrets/opencode",
                  name: "opencode-auth",
                  readOnly: true,
                },
              ],
            },
          ],
          initContainers: [
            {
              command: ["/usr/local/bin/prepare"],
              env: cloneEnv(request),
              image: profile.image,
              imagePullPolicy: "Always",
              name: "clone",
              resources: {
                limits: {
                  cpu: "1",
                  "ephemeral-storage": ephemeralStorageLimit,
                  memory: "1Gi",
                },
                requests: { cpu: "100m", memory: "256Mi" },
              },
              securityContext: restrictedContainerContext(),
              volumeMounts: [
                { mountPath: "/work", name: "work" },
                { mountPath: "/out", name: "out" },
              ],
            },
          ],
          priorityClassName: profile.priorityClassName,
          restartPolicy: "Never",
          securityContext: restrictedPodContext(),
          serviceAccountName: profile.serviceAccount,
          volumes: volumes(profile),
        },
      },
      ttlSecondsAfterFinished: profile.ttlSecondsAfterFinished,
    },
  };
};

export const buildWorkerJob = (
  input: unknown
): Effect.Effect<WorkerJobManifest, WorkerJobError> =>
  Schema.decodeUnknownEffect(WorkerJobRequestSchema)(input).pipe(
    Effect.mapError(() =>
      configError(
        "the worker Job input must carry a run target, a complete RunProfile, a job name, the brief and the worker command"
      )
    ),
    Effect.flatMap((request) => {
      const ephemeralStorageLimit =
        request.profile.resources.limits["ephemeral-storage"];
      if (
        ephemeralStorageLimit === undefined ||
        ephemeralStorageLimit.length === 0
      ) {
        return Effect.fail(
          configError(
            "the RunProfile has no ephemeral-storage limit for the worker and clone containers"
          )
        );
      }
      return Effect.succeed(renderWorkerJob(request, ephemeralStorageLimit));
    })
  );
