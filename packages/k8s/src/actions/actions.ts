import type { CronJob } from "@homelab/domain/cronjob";
import type { Job } from "@homelab/domain/job";
import { Context } from "effect";
import type { Effect } from "effect";

import type { ActionError } from "./errors.ts";
import type {
  CronJobActionInput,
  CreateJobInput,
  DeleteAnswer,
  DeleteJobInput,
} from "./schemas.ts";

// The mutating side of the Kubernetes boundary: the four actions the
// console offers. Every one takes an explicit `dryRun` and fails through
// the same tagged `ActionError`, so a page can render a refusal and a
// permission failure as the different things they are. The read side
// (watchKind, watchNodes, watchPods) stays in `Kubernetes`.
export class KubernetesActions extends Context.Service<
  KubernetesActions,
  {
    readonly createJob: (
      input: CreateJobInput
    ) => Effect.Effect<Job, ActionError>;
    readonly deleteJob: (
      input: DeleteJobInput
    ) => Effect.Effect<DeleteAnswer, ActionError>;
    readonly resumeCronJob: (
      input: CronJobActionInput
    ) => Effect.Effect<CronJob, ActionError>;
    readonly suspendCronJob: (
      input: CronJobActionInput
    ) => Effect.Effect<CronJob, ActionError>;
  }
>()("homelab/KubernetesActions") {}
