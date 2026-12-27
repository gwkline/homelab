import { assert, describe, it } from "@effect/vitest";
import { reachabilityChecks } from "@homelab/api/reachability";
import { VictoriaMetricsDown } from "@homelab/victoriametrics/fake";
import { Effect, Layer } from "effect";
import { FetchHttpClient } from "effect/http";

import { exposureFrom } from "../server/src/overview-exposure.ts";
import {
  evidenceFor,
  ReachabilityStore,
  ReachabilityStoreLive,
} from "../server/src/reachability-store.ts";
import type { LatestProbe } from "../server/src/reachability-store.ts";

const now = 1_770_724_800_000;

describe("route evidence", () => {
  it("goes stale rather than staying healthy on an old probe", () => {
    const probe: LatestProbe = {
      latencyMs: 5,
      observedAtSeconds: now / 1000 - 3600,
      outcome: "ok",
    };
    for (const check of reachabilityChecks) {
      const probes = new Map([[check.id, probe]]);
      assert.strictEqual(evidenceFor(check, probes, now).state, "stale");
    }
  });

  it.effect("is unavailable, not failing, when metrics are down", () =>
    Effect.gen(function* () {
      const store = yield* ReachabilityStore;
      const probes = yield* Effect.orElseSucceed(store.latest, () => null);
      for (const check of reachabilityChecks) {
        assert.strictEqual(
          evidenceFor(check, probes, now).state,
          "evidence-unavailable"
        );
      }
    }).pipe(
      Effect.provide(
        ReachabilityStoreLive.pipe(
          Layer.provide(VictoriaMetricsDown),
          Layer.provide(FetchHttpClient.layer)
        )
      )
    )
  );
});

describe("ingress placement", () => {
  const meta = (name: string) => ({ name, namespace: "agents" });

  it("joins each Ingress backend to the nodes its selector reaches", () => {
    const exposure = exposureFrom(
      [
        {
          metadata: meta("console"),
          spec: { defaultBackend: { service: { name: "console" } } },
        },
      ],
      [
        { metadata: meta("console"), spec: { selector: { app: "console" } } },
        { metadata: meta("private"), spec: { selector: { app: "private" } } },
      ],
      [
        {
          metadata: { labels: { app: "console" }, namespace: "agents" },
          spec: { nodeName: "desktop" },
        },
        {
          metadata: { labels: { app: "console" }, namespace: "other" },
          spec: { nodeName: "server" },
        },
      ]
    );
    assert.deepStrictEqual(exposure?.services, [
      { pods: [{ nodeName: "desktop" }], service: meta("console") },
    ]);
  });

  it("claims no placement when a source is missing", () => {
    assert.isNull(exposureFrom([], [], null));
  });
});
