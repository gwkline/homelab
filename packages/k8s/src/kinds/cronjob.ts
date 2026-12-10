import { CronJob } from "@homelab/domain/cronjob";
// The CronJob kind: the batch/v1 objects the API server lists and watches,
// decoded into the domain projection and registered so the generic
// list-and-watch serves it without any per-kind connection code.
import { Effect, Schema } from "effect";

import { kubernetesError } from "../errors.ts";
import type { KubernetesError } from "../errors.ts";
import type { KindSpec } from "../registry.ts";
import { registerKind } from "../registry.ts";

// The domain schema is already the API's own shape, so one decode at this
// boundary both strips the fields the panel does not model and rejects a
// value the API's contract cannot produce — an absent reading stays absent
// instead of being filled with a zero or a default the cluster never wrote.
export const decodeCronJob = (
  json: unknown
): Effect.Effect<CronJob, KubernetesError> =>
  Schema.decodeUnknownEffect(CronJob)(json).pipe(
    Effect.mapError(() =>
      kubernetesError(
        "decode",
        "a cronjob object did not match the API contract"
      )
    )
  );

// CronJobs live under batch/v1 and are listed across every namespace,
// matching how the API server answers a cluster-wide watch.
export const cronJobSpec: KindSpec<CronJob> = {
  decode: decodeCronJob,
  name: "cronjobs",
  path: "/apis/batch/v1/cronjobs",
};

registerKind(cronJobSpec);
