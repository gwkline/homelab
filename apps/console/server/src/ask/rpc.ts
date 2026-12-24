import { AskRpcs } from "@homelab/api/ask";
import { Layer } from "effect";
import { RpcSerialization, RpcServer } from "effect/rpc";

import type { KnowledgeSearchService } from "../knowledge/knowledge-search.ts";
import type { LogSearchService } from "../logs/log-search.ts";
import type { MachinesState } from "../machines-state.ts";
import type { ModelInference } from "../model-inference.ts";
import { askHandlers } from "./ask.ts";
import type { AskModel } from "./model.ts";

export const askRpc = <E>(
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
