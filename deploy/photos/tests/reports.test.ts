import { it } from "@effect/vitest";
import { Effect } from "effect";
import { assert } from "vitest";

import type { Resource } from "./fixtures.ts";
import { deployment, exactlyOne, fixtureLayer, render } from "./fixtures.ts";

const consolePod = (resources: readonly Resource[]) =>
  deployment(
    exactlyOne(
      resources.filter(
        ({ kind, metadata }) =>
          kind === "Deployment" &&
          metadata.name === "console" &&
          metadata.namespace === "agents"
      )
    ).spec
  ).template.spec;

it.live(
  "mounts read-only Photos reports in the Console trial but not in home",
  () =>
    Effect.gen(function* checkReportMounts() {
      const [home, trial] = yield* Effect.all(
        [render("clusters/home"), render("deploy/console/trial/photos")],
        { concurrency: "unbounded" }
      );
      assert.deepEqual(
        consolePod(home).volumes.filter(({ name }) =>
          name.startsWith("photos-")
        ),
        []
      );
      const pod = consolePod(trial);
      for (const kind of ["disk", "recovery"]) {
        const name = `photos-${kind}`;
        assert.includeDeepMembers(
          pod.volumes
            .filter((volume) => volume.name === name)
            .map((volume) => volume.persistentVolumeClaim),
          [{ claimName: `${name}-report`, readOnly: true }]
        );
        assert.includeDeepMembers(
          pod.containers
            .filter((container) => container.name === "console")
            .flatMap((container) => container.volumeMounts ?? []),
          [{ name, mountPath: `/run/photos-evidence/${kind}`, readOnly: true }]
        );
      }
    }).pipe(Effect.provide(fixtureLayer))
);
