import { randomUUID } from "node:crypto";
import { rename, rm, writeFile } from "node:fs/promises";

import { OverviewEvidence } from "@homelab/api/overview-evidence";
import type { OverviewEvidenceSourceStatus } from "@homelab/api/overview-evidence";
import { Clock, Config, Effect, Option, Schema } from "effect";

import { collectBackups } from "./overview-evidence-backups.ts";
import { collectDeploy } from "./overview-evidence-deploy.ts";
import {
  liveEvidenceInputs,
  publishEvidenceConfigMap,
} from "./overview-evidence-inputs.ts";
import type { EvidenceInputs } from "./overview-evidence-inputs.ts";
import {
  collectCapacity,
  collectConnectivity,
} from "./overview-evidence-metrics.ts";
import { emptyOverviewEvidence } from "./overview-evidence-rpc.ts";
import { iso } from "./overview-evidence-time.ts";

const evidenceOf = (
  results: Record<
    string,
    Pick<OverviewEvidenceSourceStatus, "observedAt" | "status">
  >,
  id: string
) => results[id];

export const collectOverviewEvidence = (input: EvidenceInputs) =>
  Effect.gen(function* () {
    const base = emptyOverviewEvidence(iso(yield* Clock.currentTimeMillis));
    const results = yield* Effect.all(
      {
        backups: Effect.flatMap(Clock.currentTimeMillis, (checked) =>
          collectBackups(input, base.datasets, checked).pipe(
            Effect.map((result) => ({
              ...result,
              observedAt: result.status === "live" ? iso(checked) : null,
            }))
          )
        ),
        connectivity: Effect.flatMap(Clock.currentTimeMillis, (checked) =>
          collectConnectivity(input, base.connectivity, checked)
        ),
        deploy: Effect.flatMap(Clock.currentTimeMillis, (checked) =>
          collectDeploy(input, base.deploy, checked)
        ),
        "work-t3": Effect.flatMap(Clock.currentTimeMillis, (checked) =>
          collectCapacity(input, base.workT3Capacity, checked)
        ),
      },
      { concurrency: "unbounded" }
    );
    return {
      connectivity: results.connectivity.connectivity,
      datasets: results.backups.datasets,
      deploy: results.deploy.deploy,
      provenance: {
        generatedAt: iso(yield* Clock.currentTimeMillis),
        sources: base.provenance.sources.map(
          ({ id, label }): OverviewEvidenceSourceStatus => {
            const result = evidenceOf(results, id);
            return {
              id,
              label,
              observedAt: result?.observedAt ?? null,
              status: result?.status ?? "unavailable",
            };
          }
        ),
      },
      workT3Capacity: results["work-t3"].capacity,
    } satisfies OverviewEvidence;
  });

const encode = Schema.encodeEffect(Schema.fromJsonString(OverviewEvidence));

const writeAtomically = (path: string, payload: string) =>
  Effect.suspend(() => {
    const tmp = `${path}.${randomUUID()}.tmp`;
    const fileOp = (op: () => Promise<void>) =>
      Effect.tryPromise({
        catch: () => "Cannot publish Overview evidence file",
        try: op,
      });
    return fileOp(() =>
      writeFile(tmp, payload, { flag: "wx", mode: 0o600 })
    ).pipe(
      Effect.andThen(fileOp(() => rename(tmp, path))),
      Effect.ensuring(
        fileOp(() => rm(tmp, { force: true })).pipe(Effect.ignore)
      )
    );
  });

export const publishOverviewEvidence = (input: EvidenceInputs, path?: string) =>
  collectOverviewEvidence(input).pipe(
    Effect.flatMap(encode),
    Effect.mapError(() => "Invalid Overview evidence output"),
    Effect.flatMap((payload) =>
      path === undefined
        ? publishEvidenceConfigMap(payload).pipe(
            Effect.mapError(() => "Cannot publish Overview evidence ConfigMap")
          )
        : writeAtomically(path, payload)
    )
  );

export const runOverviewEvidencePublisher = Effect.gen(function* () {
  const path = yield* Config.option(
    Config.String("CONSOLE_OVERVIEW_PUBLISH_FILE")
  );
  yield* publishOverviewEvidence(
    liveEvidenceInputs,
    Option.getOrUndefined(path)
  );
});
