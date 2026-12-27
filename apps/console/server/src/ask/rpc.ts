import { AskRpcs } from "@homelab/api/ask";
import { Effect, Layer } from "effect";
import { HttpRouter, HttpServerResponse } from "effect/http";
import { RpcSerialization, RpcServer } from "effect/rpc";

import type { KnowledgeSearchService } from "../knowledge/knowledge-search.ts";
import type { LogSearchService } from "../logs/log-search.ts";
import type { MachinesState } from "../machines-state.ts";
import type { ModelInference } from "../model-inference.ts";
import { askHandlers } from "./ask.ts";
import { AskModel } from "./model.ts";

export const modelHealthRoutes = <E>(askModel: Layer.Layer<AskModel, E>) =>
  HttpRouter.use(
    Effect.fnUntraced(function* (router) {
      yield* router.add(
        "GET",
        "/healthz/models",
        Effect.flatMap(AskModel, (model) => model.health()).pipe(
          Effect.map((health) =>
            HttpServerResponse.jsonUnsafe(health, {
              status: health.ok ? 200 : 503,
            })
          )
        )
      );
      // Listing models without running one, so a probe can tell them apart.
      yield* router.add(
        "GET",
        "/healthz/models/discovery",
        Effect.flatMap(AskModel, (model) => model.listModels()).pipe(
          Effect.map(({ homelabStatus }) =>
            HttpServerResponse.jsonUnsafe({ homelab: homelabStatus })
          )
        )
      );
    })
  ).pipe(HttpRouter.provideRequest(askModel));

const askRpc = <E>(
  dependencies: Layer.Layer<
    | MachinesState
    | KnowledgeSearchService
    | LogSearchService
    | AskModel
    | ModelInference,
    E
  >
) =>
  RpcServer.layerHttp({
    disableTracing: true,
    group: AskRpcs,
    path: "/rpc/ask",
    protocol: "websocket",
  }).pipe(
    Layer.provide(askHandlers),
    Layer.provide(dependencies),
    Layer.provide(RpcSerialization.layerNdjson)
  );

export const askRoutes = <E, E2>(
  askModel: Layer.Layer<AskModel, E>,
  dependencies: Layer.Layer<
    MachinesState | KnowledgeSearchService | LogSearchService | ModelInference,
    E2
  >
) =>
  Layer.unwrap(
    Effect.map(AskModel, (model) => {
      const shared = Layer.succeed(AskModel, model);
      return Layer.mergeAll(
        modelHealthRoutes(shared),
        askRpc(Layer.merge(dependencies, shared))
      );
    })
  ).pipe(Layer.provide(askModel));
