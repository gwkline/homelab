import { ActionRpcs } from "@homelab/api/actions";
import type { AuditEntry } from "@homelab/api/actions";
import { Effect, Layer } from "effect";
import { RpcSerialization, RpcServer } from "effect/rpc";

import { actionFailure } from "./action-kube-transport.ts";
import { actionCallerLayer, actionSerialization } from "./action-server.ts";

const unavailable = () => Effect.fail(actionFailure("unavailable"));

export const actionAuditFixture = (audit: readonly AuditEntry[]) =>
  RpcServer.layerHttp({
    group: ActionRpcs,
    path: "/rpc/actions",
    protocol: "http",
  }).pipe(
    Layer.provide(
      ActionRpcs.toLayer({
        CanExecuteActions: () => Effect.succeed(false),
        ExecuteAction: unavailable,
        GetBackupStatus: unavailable,
        GetDeployerStatus: unavailable,
        GetPvcStatus: unavailable,
        ListActionAudit: () => Effect.sync(() => audit.slice(0, 100)),
      })
    ),
    Layer.provide(actionCallerLayer),
    Layer.provide(
      Layer.succeed(RpcSerialization.RpcSerialization, actionSerialization)
    )
  );
