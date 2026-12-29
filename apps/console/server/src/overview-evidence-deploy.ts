import type { OverviewEvidence } from "@homelab/api/overview-evidence";
import { Effect, Option, Schema } from "effect";

import type { EvidenceInputs } from "./overview-evidence-inputs.ts";
import { epoch, iso } from "./overview-evidence-time.ts";

const annotations = Schema.Struct({
  metadata: Schema.Struct({
    annotations: Schema.optionalKey(
      Schema.Record(Schema.String, Schema.String)
    ),
  }),
});
const passRecord = Schema.fromJsonString(
  Schema.Struct({
    checked: Schema.String,
    head: Schema.String,
    status: Schema.Literals(["done", "pending", "failed"]),
    workT3code: Schema.optionalKey(
      Schema.Literals(["deferred", "reconciled", "healthy"])
    ),
  })
);
const commit = (raw: string | undefined) =>
  raw && /^[0-9a-f]{40}$/u.test(raw) ? raw : null;
const at = (raw: string | undefined, now: number) => {
  const ms = epoch(raw ?? "");
  return Number.isFinite(ms) && ms <= now ? iso(ms) : null;
};

type Pass = typeof passRecord.Type;
const outcome = (
  pass: Pass | undefined
): OverviewEvidence["deploy"]["lastPassOutcome"] => {
  if (pass === undefined) {
    return "unknown";
  }
  if (pass.status === "failed") {
    return "failed";
  }
  return pass.workT3code === "deferred" || pass.status === "pending"
    ? "partial"
    : "succeeded";
};

const deployNext = (
  pass: Pass | undefined,
  deployedRevision: string | null
) => {
  if (pass === undefined) {
    return "Check the deployer pass annotation; a successful Job does not establish a release.";
  }
  if (pass.workT3code === "deferred") {
    return "Check the Work T3 deploy gate. The deployed revision is the last acknowledged Work T3 rollout.";
  }
  if (deployedRevision === null) {
    return "Check Work T3 workload sync metadata before calling a revision deployed.";
  }
  return pass.status === "done"
    ? "The deployed revision is the last acknowledged Work T3 rollout, not a fleet-wide revision."
    : "Check main CI and e2e eligibility. The displayed deployment is the last acknowledged Work T3 rollout.";
};

const deployAvailability = (
  status: "denied" | "live" | "unavailable",
  complete: boolean
) => {
  if (status !== "live") {
    return status;
  }
  return complete ? "available" : "partial";
};

const deployStatus = (denied: boolean, hasObservation: boolean) => {
  if (denied) {
    return "denied";
  }
  return hasObservation ? "live" : "unavailable";
};

export const collectDeploy = (
  input: EvidenceInputs,
  base: OverviewEvidence["deploy"],
  now: number
) =>
  Effect.gen(function* () {
    const records = yield* Effect.all(
      {
        pass: Effect.result(
          input.get(
            "/api/v1/namespaces/agents/configmaps/deployer-rollback",
            annotations
          )
        ),
        work: Effect.result(
          input.get(
            "/apis/apps/v1/namespaces/work/statefulsets/work-t3code",
            annotations
          )
        ),
      },
      { concurrency: "unbounded" }
    );
    const pass =
      records.pass._tag === "Success"
        ? Schema.decodeUnknownOption(passRecord)(
            records.pass.success.metadata.annotations?.["deployer.homelab/pass"]
          )
        : Option.none();
    const passAt = Option.isSome(pass) ? at(pass.value.checked, now) : null;
    const work =
      records.work._tag === "Success"
        ? records.work.success.metadata.annotations
        : undefined;
    const deployedRevision =
      at(work?.["deployer.homelab/synced-at"], now) === null
        ? null
        : commit(work?.["deployer.homelab/synced-revision"]);
    const failedRead = [records.pass, records.work].some(
      (result) => result._tag === "Failure" && result.failure === "denied"
    );
    const hasObservation = passAt !== null || deployedRevision !== null;
    const status = deployStatus(failedRead, hasObservation);
    const observedAt = status === "live" ? iso(now) : null;
    const value = passAt === null ? undefined : Option.getOrUndefined(pass);
    const deferred = value?.workT3code === "deferred";
    const deploy = {
      ...base,
      deferredWorkloads: deferred
        ? [
            {
              name: "work-t3code",
              namespace: "work",
              reason: "Work rollout was deferred by the deployer.",
            },
          ]
        : [],
      deployedRevision,
      detailsHref: "/workloads",
      lastPassAt: passAt,
      lastPassOutcome: outcome(value),
      latestGreenMainRevision:
        value?.status === "done" ? commit(value.head) : null,
      nextStep: deployNext(value, deployedRevision),
      observedAt,
      state: deployAvailability(
        status,
        deployedRevision !== null && value?.status === "done" && !deferred
      ),
    } satisfies OverviewEvidence["deploy"];
    return { deploy, observedAt, status } as const;
  });
