import { fileURLToPath } from "node:url";

import { expectSuccess, Process } from "@homelab/process";
import { Data, Effect, Schema } from "effect";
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

export const kustomize = Effect.fnUntraced(function* kustomize(base: string) {
  const process = yield* Process;
  const { stdout } = yield* process
    .run({
      args: ["kustomize", base],
      command: "kubectl",
      cwd: fileURLToPath(repoRoot),
    })
    .pipe(Effect.flatMap(expectSuccess));
  return yield* parseObjects(stdout);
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

const imageRepo = (image: string) => {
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

export const pinImages = Effect.fnUntraced(function* pinImages(
  object: KubeObject,
  pins: ImageDigests
) {
  if (Object.keys(pins).length === 0) {
    return object;
  }
  switch (object.kind) {
    case "Deployment":
    case "StatefulSet":
    case "Job": {
      const spec = yield* Schema.decodeUnknownEffect(WorkloadSpec)(
        object["spec"]
      );
      return {
        ...object,
        spec: { ...spec, template: pinPodTemplate(spec.template, pins) },
      };
    }
    case "CronJob": {
      const spec = yield* Schema.decodeUnknownEffect(CronJobSpec)(
        object["spec"]
      );
      const job = spec.jobTemplate.spec;
      return {
        ...object,
        spec: {
          ...spec,
          jobTemplate: {
            ...spec.jobTemplate,
            spec: { ...job, template: pinPodTemplate(job.template, pins) },
          },
        },
      };
    }
    default: {
      return object;
    }
  }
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
