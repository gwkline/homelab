// The pod side of the service join. The landed PodSummary deliberately
// drops labels, and a Service selector cannot be answered without them,
// so this kind decodes the same pod object into the summary plus the
// labels the join compares. It is a KindSpec like every other kind, opened
// through the same watchKind story.
import { PodSummary as PodSummarySchema } from "@homelab/domain/pod";
import { decodePodJson, podFromPodJson } from "@homelab/k8s/decode";
import { kubernetesError } from "@homelab/k8s/errors";
import type { KubernetesError } from "@homelab/k8s/errors";
import type { KindSpec } from "@homelab/k8s/registry";
import { Effect, Schema } from "effect";

export const ServicePod = Schema.Struct({
  ...PodSummarySchema.fields,
  labels: Schema.Record(Schema.String, Schema.String),
});
export type ServicePod = typeof ServicePod.Type;

const PodLabelsJson = Schema.Struct({
  metadata: Schema.Struct({
    labels: Schema.optional(Schema.Record(Schema.String, Schema.String)),
  }),
});

const decodeLabels = (
  json: unknown
): Effect.Effect<Readonly<Record<string, string>>, KubernetesError> =>
  Schema.decodeUnknownEffect(PodLabelsJson)(json).pipe(
    Effect.map((decoded) => decoded.metadata.labels ?? {}),
    Effect.mapError(() =>
      kubernetesError("decode", "a pod object did not match the label contract")
    )
  );

const decodeServicePod = (
  json: unknown
): Effect.Effect<ServicePod, KubernetesError> =>
  Effect.flatMap(
    Effect.all([decodePodJson(json), decodeLabels(json)]),
    ([api, labels]) =>
      Schema.decodeEffect(ServicePod)({
        ...podFromPodJson(api),
        labels,
      }).pipe(
        Effect.mapError(() =>
          kubernetesError(
            "decode",
            "a pod object carried a reading the service join cannot represent"
          )
        )
      )
  );

// The same cluster-wide pod path and name the registered kind uses, so
// this spec and the pods page watch the same collection.
export const servicePodSpec: KindSpec<ServicePod> = {
  decode: decodeServicePod,
  name: "pods",
  path: "/api/v1/pods",
};
