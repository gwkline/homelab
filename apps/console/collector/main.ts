// One probe pass from this tailnet machine, reported to Console. Run it on
// a schedule: deploy/console/README.md#reachability-collector.
import { NodeRuntime, NodeServices } from "@effect/platform-node";
import {
  probeReportPath,
  ReachabilityCheckId,
} from "@homelab/api/reachability";
import { Config, Console, Effect, FileSystem, Layer, Schema } from "effect";
import { FetchHttpClient, HttpClient, HttpClientRequest } from "effect/http";

import { probeAll } from "./probe.ts";

const HttpsOrigin = Schema.String.check(
  Schema.isPattern(/^https:\/\/[^/?#@]+\/?$/u)
);

const Settings = Schema.fromJsonString(
  Schema.Struct({
    console: HttpsOrigin,
    origins: Schema.Record(
      ReachabilityCheckId,
      Schema.optionalKey(HttpsOrigin)
    ),
  })
);

const main = Effect.gen(function* () {
  const file = yield* Config.String("REACHABILITY_CONFIG");
  const fs = yield* FileSystem.FileSystem;
  const settings = yield* fs
    .readFileString(file)
    .pipe(
      Effect.flatMap(
        Schema.decodeUnknownEffect(Settings, { onExcessProperty: "error" })
      )
    );
  const results = yield* probeAll(settings.origins);
  for (const { checkId, latencyMs, outcome } of results) {
    yield* Console.log(`${checkId} ${outcome} ${latencyMs ?? "-"}`);
  }
  const { origin } = new URL(settings.console);
  const client = HttpClient.filterStatusOk(yield* HttpClient.HttpClient);
  // The ingress adds this machine's tailnet login; Console requires the
  // matching Origin before it accepts one.
  yield* HttpClientRequest.post(`${origin}${probeReportPath}`).pipe(
    HttpClientRequest.setHeader("origin", origin),
    HttpClientRequest.bodyJson({ results }),
    Effect.flatMap(client.execute),
    Effect.timeout("10 seconds")
  );
});

NodeRuntime.runMain(
  Effect.provide(
    main,
    Layer.mergeAll(FetchHttpClient.layer, NodeServices.layer)
  )
);
