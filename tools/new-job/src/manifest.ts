import { Effect, Schema } from "effect";

import type { NewJobRequest } from "./args.ts";
import { newJobError } from "./errors.ts";
import type { NewJobError } from "./errors.ts";

// Typed contract for one-off sandbox Jobs. The job runs the ops image inside a
// clone, so its shape is fixed: the operator only chooses the name, the repo
// and the command. Every enumerated field is a literal set so a rendering
// mistake fails to decode instead of reaching the cluster as free text.
const OPS_IMAGE =
  "ghcr.io/gwkline/homelab/ops@sha256:2b1362230dd7bf2d3d86d4c871d39f5a9b84260fcbd37d91f3e5efe279ca3ee7";

// The clone the entrypoint changes into comes from the repo's last path
// segment; the shell stripped through the first slash, so repo/a/b lands in
// /data/repos/a/b rather than dropping the extra segment.
export const REPOS_ROOT = "/data/repos";
export { OPS_IMAGE };

export const jobCommand = (repo: string, command: string): string => {
  const clone = repo.split("/").slice(1).join("/");
  return `cd ${REPOS_ROOT}/${clone} || exit 1\n${command}`;
};

const ApiVersion = Schema.Literals(["batch/v1"]);
const JobKind = Schema.Literals(["Job"]);
const SandboxNamespace = Schema.Literals(["sandbox"]);
const RestartPolicy = Schema.Literals(["Never"]);
const SeccompProfileType = Schema.Literals(["RuntimeDefault"]);
const ContainerName = Schema.Literals(["job"]);
const AppLabel = Schema.Literals(["new-job"]);
const PartOfLabel = Schema.Literals(["homelab"]);
const Image = Schema.Literals([OPS_IMAGE]);

const VolumeName = Schema.Literals(["data", "github-token"]);
const EnvName = Schema.Literals([
  "GITHUB_TOKEN_FILE",
  "WORKSPACE_REPOS",
  "JOB_COMMAND",
  "HOME",
]);

const EnvVar = Schema.Struct({
  name: EnvName,
  value: Schema.String,
});

const VolumeMount = Schema.Struct({
  mountPath: Schema.String,
  name: VolumeName,
  readOnly: Schema.optionalKey(Schema.Literals([true])),
});

const ContainerResources = Schema.Struct({
  limits: Schema.Struct({
    cpu: Schema.Literals(["4"]),
    memory: Schema.Literals(["4Gi"]),
  }),
  requests: Schema.Struct({
    cpu: Schema.Literals(["500m"]),
    memory: Schema.Literals(["1Gi"]),
  }),
});

const ContainerSecurityContext = Schema.Struct({
  allowPrivilegeEscalation: Schema.Literals([false]),
  capabilities: Schema.Struct({ drop: Schema.Array(Schema.Literals(["ALL"])) }),
  runAsNonRoot: Schema.Literals([true]),
  runAsUser: Schema.Literals([1000]),
});

const PodSecurityContext = Schema.Struct({
  seccompProfile: Schema.Struct({ type: SeccompProfileType }),
});

const Container = Schema.Struct({
  env: Schema.Array(EnvVar),
  image: Image,
  name: ContainerName,
  resources: ContainerResources,
  securityContext: ContainerSecurityContext,
  volumeMounts: Schema.Array(VolumeMount),
});

const DataVolume = Schema.Struct({
  emptyDir: Schema.Struct({ sizeLimit: Schema.Literals(["5Gi"]) }),
  name: Schema.Literals(["data"]),
});

const TokenVolume = Schema.Struct({
  name: Schema.Literals(["github-token"]),
  secret: Schema.Struct({
    optional: Schema.Literals([true]),
    secretName: Schema.Literals(["github-token"]),
  }),
});

const Volume = Schema.Union([DataVolume, TokenVolume]);

export const NewJobManifestSchema = Schema.Struct({
  apiVersion: ApiVersion,
  kind: JobKind,
  metadata: Schema.Struct({
    labels: Schema.Struct({
      app: AppLabel,
      "app.kubernetes.io/part-of": PartOfLabel,
    }),
    name: Schema.String,
    namespace: SandboxNamespace,
  }),
  spec: Schema.Struct({
    backoffLimit: Schema.Natural,
    template: Schema.Struct({
      metadata: Schema.Struct({ labels: Schema.Struct({ app: AppLabel }) }),
      spec: Schema.Struct({
        automountServiceAccountToken: Schema.Literals([false]),
        containers: Schema.Array(Container),
        restartPolicy: RestartPolicy,
        securityContext: PodSecurityContext,
        terminationGracePeriodSeconds: Schema.Natural,
        volumes: Schema.Array(Volume),
      }),
    }),
    ttlSecondsAfterFinished: Schema.Natural,
  }),
});
export type NewJobManifest = typeof NewJobManifestSchema.Type;

// The GITHUB_TOKEN_FILE path is a mount, not a value: the token reaches the
// container as a file so it never appears in argv, an environment value or a
// log line.
const env = (request: NewJobRequest): readonly (typeof EnvVar.Type)[] => [
  { name: "GITHUB_TOKEN_FILE", value: "/secrets/token" },
  {
    name: "WORKSPACE_REPOS",
    value: `https://github.com/${request.repo}.git`,
  },
  { name: "JOB_COMMAND", value: jobCommand(request.repo, request.command) },
  { name: "HOME", value: "/tmp" },
];

const render = (request: NewJobRequest): unknown => ({
  apiVersion: "batch/v1",
  kind: "Job",
  metadata: {
    labels: { app: "new-job", "app.kubernetes.io/part-of": "homelab" },
    name: request.name,
    namespace: "sandbox",
  },
  spec: {
    backoffLimit: 1,
    template: {
      metadata: { labels: { app: "new-job" } },
      spec: {
        automountServiceAccountToken: false,
        containers: [
          {
            env: env(request),
            image: OPS_IMAGE,
            name: "job",
            resources: {
              limits: { cpu: "4", memory: "4Gi" },
              requests: { cpu: "500m", memory: "1Gi" },
            },
            securityContext: {
              allowPrivilegeEscalation: false,
              capabilities: { drop: ["ALL"] },
              runAsNonRoot: true,
              runAsUser: 1000,
            },
            volumeMounts: [
              { mountPath: "/data", name: "data" },
              { mountPath: "/secrets", name: "github-token", readOnly: true },
            ],
          },
        ],
        restartPolicy: "Never",
        securityContext: { seccompProfile: { type: "RuntimeDefault" } },
        terminationGracePeriodSeconds: 120,
        volumes: [
          { emptyDir: { sizeLimit: "5Gi" }, name: "data" },
          {
            name: "github-token",
            secret: { optional: true, secretName: "github-token" },
          },
        ],
      },
    },
    ttlSecondsAfterFinished: 86_400,
  },
});

export const buildNewJobManifest = (
  request: NewJobRequest
): Effect.Effect<NewJobManifest, NewJobError> =>
  Schema.decodeUnknownEffect(NewJobManifestSchema)(render(request)).pipe(
    Effect.mapError(() =>
      newJobError(
        "config",
        "the one-off Job manifest did not match its contract"
      )
    )
  );
