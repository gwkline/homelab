import type { KubernetesError } from "@homelab/k8s/errors";
import { Effect } from "effect";
import type { Config, Layer } from "effect";
import { HttpRouter, HttpServerResponse } from "effect/http";

import { MachinesState } from "./machines-state.ts";

// Probes answer without an RPC client: liveness says the process answers;
// readiness says the fold is live and has actually produced state — a
// fold that never connected, or that died and left ageing data behind,
// fails the probe instead of answering ok.
export const healthRoutes = (
  fold: Layer.Layer<MachinesState, Config.ConfigError | KubernetesError>
) =>
  HttpRouter.use(
    Effect.fnUntraced(function* (router) {
      yield* router.add("GET", "/healthz", HttpServerResponse.text("ok"));
      yield* router.add(
        "GET",
        "/readyz",
        Effect.flatMap(MachinesState, (state) =>
          Effect.flatMap(state.machines, (watch) =>
            Effect.succeed(
              // Unconfirmed rows are a working read of the cluster, and a
              // server that sends no bookmarks may never confirm them.
              (watch.status === "live" || watch.status === "unconfirmed") &&
                watch.lastUpdatedAt !== null
                ? HttpServerResponse.text(
                    `ok machines=${watch.machines.length}`
                  )
                : HttpServerResponse.text(
                    `fold ${watch.status} lastUpdatedAt=${watch.lastUpdatedAt ?? "never"}`
                  ).pipe(HttpServerResponse.setStatus(503))
            )
          )
        )
      );
    })
    // The request marker is route-specific, so provide exactly MachinesState.
  ).pipe(HttpRouter.provideRequest(fold));
