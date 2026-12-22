import { ActionRpcs } from "@homelab/api/actions";
import type { AuditEntry } from "@homelab/api/actions";
import { Effect, Layer } from "effect";
import { RpcSerialization, RpcServer } from "effect/rpc";

import { actionCallerLayer, actionSerialization } from "./action-server.ts";

const AuditRpcs = ActionRpcs.omit(
  "CanExecuteActions",
  "ExecuteAction",
  "GetBackupStatus",
  "GetDeployerStatus",
  "GetPvcStatus"
);

export const actionAuditFixture = (audit: readonly AuditEntry[]) =>
  RpcServer.layerHttp({
    group: AuditRpcs,
    path: "/rpc/actions",
    protocol: "http",
  }).pipe(
    Layer.provide(
      AuditRpcs.toLayer({
        ListActionAudit: () => Effect.sync(() => audit.slice(0, 100)),
      })
    ),
    Layer.provide(actionCallerLayer),
    Layer.provide(
      Layer.succeed(RpcSerialization.RpcSerialization, actionSerialization)
    )
  );
