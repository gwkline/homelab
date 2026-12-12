import type { CronJob } from "@homelab/domain/cronjob";
import type { Job } from "@homelab/domain/job";
import { Effect, Schema } from "effect";

import { decodeCronJob } from "../kinds/cronjob.ts";
import { decodeJob } from "../kinds/job.ts";
import { actionError } from "./errors.ts";
import type { ActionError } from "./errors.ts";

// The input contracts of the three actions, validated before any request
// leaves the process. Names are the API's own DNS forms, so an invalid one
// fails here instead of becoming a surprising URL. `dryRun` is required:
// mutating a cluster must be an explicit decision, never a default.

const DnsLabel = Schema.String.check(
  Schema.isPattern(/^[a-z0-9](?:[-a-z0-9]*[a-z0-9])?$/u)
).check(Schema.isMaxLength(63));

const DnsSubdomain = Schema.String.check(
  Schema.isPattern(/^[a-z0-9](?:[-a-z0-9.]*[a-z0-9])?$/u)
).check(Schema.isMaxLength(253));

// The required skeleton of a batch/v1 Job manifest. The console sends a
// full Job spec (env, volumes, resources); this checks only the parts that
// make the body a Job rather than rejecting fields the domain does not
// model. The original manifest is what travels on the wire, so nothing
// outside this shape is stripped.
const JobManifest = Schema.Struct({
  apiVersion: Schema.Literal("batch/v1"),
  kind: Schema.Literal("Job"),
  metadata: Schema.Struct({
    name: DnsSubdomain,
    namespace: Schema.optional(DnsLabel),
  }),
  spec: Schema.Struct({
    template: Schema.Struct({
      spec: Schema.Struct({
        containers: Schema.Array(
          Schema.Struct({
            image: Schema.String,
            name: Schema.String,
          })
        ),
        restartPolicy: Schema.optional(Schema.Literals(["Never", "OnFailure"])),
      }),
    }),
  }),
});

export const CreateJobInput = Schema.Struct({
  dryRun: Schema.Boolean,
  manifest: Schema.Json,
  namespace: DnsLabel,
});
export type CreateJobInput = typeof CreateJobInput.Type;

export const DeleteJobInput = Schema.Struct({
  dryRun: Schema.Boolean,
  name: DnsSubdomain,
  namespace: DnsLabel,
  // A cancelled run must stop its pods, so Background is the default the
  // old panel used; the API's other policies stay available.
  propagationPolicy: Schema.optional(
    Schema.Literals(["Background", "Foreground", "Orphan"])
  ),
});
export type DeleteJobInput = typeof DeleteJobInput.Type;

export const CronJobActionInput = Schema.Struct({
  dryRun: Schema.Boolean,
  name: DnsSubdomain,
  namespace: DnsLabel,
});
export type CronJobActionInput = typeof CronJobActionInput.Type;

const configError = (message: string): ActionError =>
  actionError("config", message);

export const decodeCreateJobInput = (
  input: unknown
): Effect.Effect<CreateJobInput, ActionError> =>
  Schema.decodeUnknownEffect(CreateJobInput)(input).pipe(
    Effect.mapError(() =>
      configError(
        "the create-job input must carry a namespace, a manifest and a dry-run flag"
      )
    ),
    Effect.flatMap((decoded) =>
      Schema.decodeUnknownEffect(JobManifest)(decoded.manifest).pipe(
        Effect.mapError(() =>
          configError("the create-job manifest is not a batch/v1 Job")
        ),
        Effect.flatMap((manifest) =>
          manifest.metadata.namespace !== undefined &&
          manifest.metadata.namespace !== decoded.namespace
            ? Effect.fail(
                configError("the create-job manifest names another namespace")
              )
            : Effect.succeed(decoded)
        )
      )
    )
  );

export const decodeDeleteJobInput = (
  input: unknown
): Effect.Effect<DeleteJobInput, ActionError> =>
  Schema.decodeUnknownEffect(DeleteJobInput)(input).pipe(
    Effect.mapError(() =>
      configError(
        "the delete-job input must carry a namespace, a name and a dry-run flag"
      )
    )
  );

export const decodeCronJobActionInput = (
  input: unknown
): Effect.Effect<CronJobActionInput, ActionError> =>
  Schema.decodeUnknownEffect(CronJobActionInput)(input).pipe(
    Effect.mapError(() =>
      configError(
        "the cronjob action input must carry a namespace, a name and a dry-run flag"
      )
    )
  );

// A DELETE answer is either the Status object the API returns or the
// deleted object itself; both are boiled down to the one reading the
// console needs — did it succeed, and which name did it concern.
export const DeleteAnswer = Schema.Struct({
  apiVersion: Schema.optional(Schema.String),
  kind: Schema.optional(Schema.String),
  metadata: Schema.optional(
    Schema.Struct({ name: Schema.optional(Schema.String) })
  ),
  status: Schema.optional(Schema.String),
});
export type DeleteAnswer = typeof DeleteAnswer.Type;

export const decodeDeleteAnswer = (
  json: unknown
): Effect.Effect<DeleteAnswer, ActionError> =>
  Schema.decodeUnknownEffect(DeleteAnswer)(json).pipe(
    Effect.mapError(() =>
      actionError(
        "decode",
        "the API server's delete answer did not match the status contract"
      )
    )
  );

// The created and patched objects are the same domain projections the read
// kinds decode, so the console receives one shape no matter which side
// produced it.
export const decodeCreatedJob = (
  json: unknown
): Effect.Effect<Job, ActionError> =>
  decodeJob(json).pipe(
    Effect.mapError(() =>
      actionError(
        "decode",
        "the API server's created job did not match the job contract"
      )
    )
  );

export const decodeUpdatedCronJob = (
  json: unknown
): Effect.Effect<CronJob, ActionError> =>
  decodeCronJob(json).pipe(
    Effect.mapError(() =>
      actionError(
        "decode",
        "the API server's updated cronjob did not match the cronjob contract"
      )
    )
  );
