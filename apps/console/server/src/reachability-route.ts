import { ProbeReport, probeReportPath } from "@homelab/api/reachability";
import { ByteSize, Effect, Layer, Schema } from "effect";
import { HttpRouter, HttpServerRequest, HttpServerResponse } from "effect/http";

import { callerAuth, callerFrom } from "./auth/caller.ts";
import { ReachabilityStore } from "./reachability-store.ts";

const decodeReport = Schema.decodeUnknownEffect(ProbeReport, {
  onExcessProperty: "error",
});

export const reachabilityRoutes = Layer.unwrap(
  Effect.gen(function* () {
    const auth = yield* callerAuth;
    const store = yield* ReachabilityStore;
    return HttpRouter.use((router) =>
      router.add("POST", probeReportPath, (request) =>
        Effect.gen(function* () {
          const caller = yield* Effect.result(
            callerFrom(auth, request.headers)
          );
          if (caller._tag === "Failure") {
            return HttpServerResponse.empty({ status: 403 });
          }
          const report = yield* request.json.pipe(
            Effect.provideService(
              HttpServerRequest.MaxBodySize,
              ByteSize.kibibytes(8)
            ),
            Effect.flatMap(decodeReport),
            Effect.result
          );
          if (report._tag === "Failure") {
            return HttpServerResponse.jsonUnsafe(
              { error: "invalid_report" },
              { status: 400 }
            );
          }
          return yield* store.record(report.success.results).pipe(
            Effect.as(HttpServerResponse.empty({ status: 204 })),
            Effect.catchTag("ReachabilityStoreError", () =>
              Effect.succeed(HttpServerResponse.empty({ status: 503 }))
            )
          );
        })
      )
    );
  })
);
