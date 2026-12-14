import { LocalDiskRpcs } from "@homelab/api/local-disk";
import type { KubernetesError } from "@homelab/k8s/errors";
import type { VictoriaMetrics } from "@homelab/victoriametrics/victoriametrics";
import { Layer } from "effect";
import type { Config } from "effect";
import { RpcServer } from "effect/rpc";
import type { RpcSerialization as SerializationService } from "effect/rpc/RpcSerialization";

import type { LocalDiskSource } from "./local-disk-source.ts";
import type { MachinesState } from "./machines-state.ts";
import { localDiskRpcHandlers } from "./storage-rpc.ts";

export const localDiskRpcRoute = (
  source: LocalDiskSource,
  dependencies: Layer.Layer<
    MachinesState | SerializationService | VictoriaMetrics,
    Config.ConfigError | KubernetesError
  >
) =>
  RpcServer.layerHttp({
    group: LocalDiskRpcs,
    path: "/rpc/local-storage",
    protocol: "websocket",
  }).pipe(
    Layer.provide(localDiskRpcHandlers(source)),
    Layer.provide(dependencies)
  );
