import { fileURLToPath } from "node:url";

import { Process } from "@homelab/process";
import { Context, Data, Effect, Schema } from "effect";
import { parseAllDocuments } from "yaml";

const preserveFields = <Fields extends Schema.Struct.Fields>(fields: Fields) =>
  Schema.StructWithRest(Schema.Struct(fields), [
    Schema.Record(Schema.String, Schema.Unknown),
  ]);

export const KubeObject = preserveFields({
  apiVersion: Schema.String,
  kind: Schema.String,
  metadata: preserveFields({
    name: Schema.String,
    namespace: Schema.optionalKey(Schema.String),
  }),
});
export type KubeObject = typeof KubeObject.Type;

export const ImageDigest = Schema.String.check(
  Schema.isPattern(
    /^(?:[a-z0-9.-]+:[0-9]+\/)?[a-z0-9]+(?:[._-]+[a-z0-9]+)*(?:\/[a-z0-9]+(?:[._-]+[a-z0-9]+)*)*@sha256:[0-9a-f]{64}$/u
  )
).pipe(Schema.brand("ImageDigest"));

export const ImageDigests = Schema.Record(Schema.String, ImageDigest).check(
  Schema.makeFilter(
    (images) =>
      Object.entries(images).every(
        ([repo, image]) => repo === image.split("@", 1)[0]
      ),
    { message: "Each digest reference must pin the repository it replaces" }
  )
);
export type ImageDigests = typeof ImageDigests.Type;

class YamlError extends Data.TaggedError("YamlError")<{
  readonly cause: unknown;
  readonly message: string;
}> {}

const parseYaml = (yaml: string) =>
  parseAllDocuments(yaml)
    .map((document): unknown => {
      const [error] = document.errors;
      if (error) {
        throw error;
      }
      return document.toJS();
    })
    .filter((value) => value !== null);

export const parseObjects = (yaml: string) =>
  Effect.try({
    catch: (cause) =>
      new YamlError({ cause, message: "Invalid manifest YAML" }),
    try: () => parseYaml(yaml),
  }).pipe(Effect.flatMap(Schema.decodeUnknownEffect(Schema.Array(KubeObject))));

export const repoRoot = new URL("../../../", import.meta.url);

const KustomizeError = Data.TaggedError("KustomizeError")<{
  readonly exitCode: number;
  readonly message: string;
  readonly stderr: string;
}>;

const renderKustomize = Effect.fnUntraced(function* renderKustomize(
  base: string,
  cwd: string
) {
  const process = yield* Process;
  const result = yield* process.run({
    args: ["kustomize", base],
    command: "kubectl",
    cwd,
  });
  if (result.exitCode !== 0) {
    return yield* new KustomizeError({
      exitCode: result.exitCode,
      message: `kubectl kustomize ${base} exited with code ${result.exitCode}`,
      stderr: result.stderr,
    });
  }
  return yield* parseObjects(result.stdout);
});

export const KustomizeRender = Context.Reference<typeof renderKustomize>(
  "apps-iac/KustomizeRender",
  { defaultValue: () => renderKustomize }
);

export const kustomize = Effect.fnUntraced(function* kustomize(
  base: string,
  cwd = fileURLToPath(repoRoot)
) {
  const render = yield* KustomizeRender;
  return yield* render(base, cwd);
});

const Container = preserveFields({ image: Schema.String });
const PodTemplate = preserveFields({
  spec: preserveFields({
    containers: Schema.Array(Container),
    initContainers: Schema.optionalKey(Schema.Array(Container)),
  }),
});
const WorkloadSpec = preserveFields({ template: PodTemplate });
const CronJobSpec = preserveFields({
  jobTemplate: preserveFields({ spec: WorkloadSpec }),
});

export const imageRepo = (image: string) => {
  const [withoutDigest = ""] = image.split("@", 1);
  const colon = withoutDigest.lastIndexOf(":");
  return colon > withoutDigest.lastIndexOf("/")
    ? withoutDigest.slice(0, colon)
    : withoutDigest;
};

const pinPodTemplate = (
  template: typeof PodTemplate.Type,
  pins: ImageDigests
) => {
  const pin = (container: typeof Container.Type) => {
    const repo = imageRepo(container.image);
    const image = Object.hasOwn(pins, repo) ? pins[repo] : undefined;
    return image ? { ...container, image } : container;
  };
  const { spec } = template;
  return {
    ...template,
    spec: {
      ...spec,
      containers: spec.containers.map(pin),
      ...(spec.initContainers && {
        initContainers: spec.initContainers.map(pin),
      }),
    },
  };
};

const workloadTemplate = Effect.fnUntraced(function* workloadTemplate(
  object: KubeObject
) {
  switch (object.kind) {
    case "Deployment":
    case "StatefulSet":
    case "DaemonSet":
    case "Job": {
      const spec = yield* Schema.decodeUnknownEffect(WorkloadSpec)(
        object["spec"]
      );
      return {
        replace: (template: typeof PodTemplate.Type) => ({
          ...object,
          spec: { ...spec, template },
        }),
        template: spec.template,
      };
    }
    case "CronJob": {
      const spec = yield* Schema.decodeUnknownEffect(CronJobSpec)(
        object["spec"]
      );
      const job = spec.jobTemplate.spec;
      return {
        replace: (template: typeof PodTemplate.Type) => ({
          ...object,
          spec: {
            ...spec,
            jobTemplate: {
              ...spec.jobTemplate,
              spec: { ...job, template },
            },
          },
        }),
        template: job.template,
      };
    }
    default: {
      return null;
    }
  }
});

export const workloadImages = Effect.fnUntraced(function* workloadImages(
  object: KubeObject
) {
  const workload = yield* workloadTemplate(object);
  if (!workload) {
    return [];
  }
  const { containers, initContainers = [] } = workload.template.spec;
  return [...containers, ...initContainers].map(({ image }) => image);
});

export const pinImages = Effect.fnUntraced(function* pinImages(
  object: KubeObject,
  pins: ImageDigests
) {
  if (Object.keys(pins).length === 0) {
    return object;
  }
  const workload = yield* workloadTemplate(object);
  return workload
    ? workload.replace(pinPodTemplate(workload.template, pins))
    : object;
});

export const objectId = ({ apiVersion, kind, metadata }: KubeObject) => {
  const slash = apiVersion.indexOf("/");
  const group = slash === -1 ? "" : apiVersion.slice(0, slash);
  return [group, kind, metadata.namespace ?? "", metadata.name]
    .map((part) => encodeURIComponent(part))
    .join(":");
};

export const foundations = (objects: readonly KubeObject[]) => ({
  first: objects.filter(({ kind }) => kind === "Namespace"),
  rest: objects.filter(({ kind }) => kind !== "Namespace"),
});
