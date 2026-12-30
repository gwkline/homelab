import type { OverviewDataset } from "@homelab/api/overview-evidence";
import { Effect, Schema } from "effect";

import type {
  EvidenceInputs,
  InputFailure,
} from "./overview-evidence-inputs.ts";
import { emptyOverviewEvidence } from "./overview-evidence-rpc.ts";
import {
  cronJob,
  disabled,
  scheduledRun,
  unavailable,
} from "./overview-evidence-run-status.ts";
import type { Run } from "./overview-evidence-run-status.ts";
import { epoch, iso } from "./overview-evidence-time.ts";
import { personalBackups } from "./personal-scope.ts";

export type Reader = Pick<EvidenceInputs, "get">;

const scheduleStatus = Schema.Struct({
  ...cronJob.fields,
  status: Schema.optionalKey(
    Schema.Struct({
      active: Schema.optionalKey(Schema.Array(Schema.Unknown)),
      lastScheduleTime: Schema.optionalKey(Schema.String),
      lastSuccessfulTime: Schema.optionalKey(Schema.String),
    })
  ),
});

interface Read {
  readonly failure: InputFailure | null;
  readonly run: Run;
}

// Job history would need a namespace-wide list, so only the named schedule's
// own status is used.
const readRun = (
  input: Reader,
  schedule: { readonly name: string; readonly namespace: string },
  hours: number,
  now: number
) =>
  input
    .get(
      `/apis/batch/v1/namespaces/${schedule.namespace}/cronjobs/${schedule.name}`,
      scheduleStatus
    )
    .pipe(
      Effect.match({
        onFailure: (failure): Read => ({ failure, run: unavailable }),
        onSuccess: (found): Read => {
          const run = scheduledRun(found, [], hours, now, false);
          const scheduled = epoch(found.status?.lastScheduleTime ?? "");
          const unconfirmed =
            run.state === "ok" &&
            (found.status?.active?.length ?? 0) === 0 &&
            scheduled > epoch(run.at ?? "");
          return {
            failure: null,
            run: unconfirmed
              ? {
                  at: run.at,
                  note: "The latest scheduled run has no recorded success.",
                  state: "unavailable",
                }
              : run,
          };
        },
      })
    );

const outsideScope = "Not collected: outside the personal scope.";

export const collectPersonalBackups = (input: Reader, now: number) =>
  Effect.forEach(
    emptyOverviewEvidence(iso(now)).datasets,
    (base) =>
      Effect.gen(function* () {
        const scope = personalBackups.find(({ id }) => id === base.id);
        if (scope === undefined) {
          const dataset: OverviewDataset = {
            ...base,
            backup: { ...base.backup, note: outsideScope },
            restore: { ...base.restore, note: outsideScope },
          };
          return { dataset, failures: [] };
        }
        const read = (name: string, hours: number) =>
          readRun(input, { name, namespace: scope.namespace }, hours, now);
        const backup = yield* read(scope.backup.name, scope.backup.hours);
        const verify = scope.verify
          ? yield* read(scope.verify.name, scope.verify.hours)
          : null;
        const restore = scope.restore
          ? yield* read(scope.restore.name, scope.restore.hours)
          : null;
        const restored =
          restore?.run ?? disabled("No automated restore drill.");
        const verified = verify === null || verify.run.state === "ok";
        const dataset: OverviewDataset = {
          ...base,
          backup: {
            lastCompletedAt: backup.run.at,
            note: verified
              ? backup.run.note
              : "Repository verification is not confirmed.",
            state: backup.run.state,
          },
          cadenceHours: scope.backup.hours,
          restore: {
            lastVerifiedAt: restored.at,
            note: restored.note,
            state: restored.state === "ok" ? "verified" : restored.state,
          },
        };
        const failures = [backup, verify, restore].flatMap((result) =>
          result?.failure ? [result.failure] : []
        );
        // NAS is installed separately; its absence is reported on the row only.
        return { dataset, failures: scope.optional ? [] : failures };
      }),
    { concurrency: "unbounded" }
  );
