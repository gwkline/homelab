import { ActionRpcs } from "@homelab/api/actions";
import { Effect, Layer, Schema } from "effect";
import type { FileSystem } from "effect";
import { HttpRouter } from "effect/http";
import type { HttpClient } from "effect/http";
import { RpcSerialization, RpcServer } from "effect/rpc";

import { listCallerActionAudit } from "../../server/src/action-audit.ts";
import type { Transport } from "../../server/src/action-kube-transport.ts";
import {
  actionCallerLayer,
  actionSerialization,
} from "../../server/src/action-server.ts";
import { wolActions } from "../../server/src/wol-action.ts";

const encodeJson = Schema.encodeSync(Schema.fromJsonString(Schema.Unknown));

const wakeRpcs = ActionRpcs.omit(
  "CanExecuteActions",
  "ExecuteAction",
  "GetBackupStatus",
  "GetDeployerStatus",
  "GetPvcStatus",
  "ListHermesRuns",
  "StartHermesTask"
);

export const makeWakeRpc = Effect.fnUntraced(function* (
  send: Transport,
  services: Layer.Layer<FileSystem.FileSystem | HttpClient.HttpClient>
) {
  const handlers = wakeRpcs.toLayer(
    wolActions(new Set(["owner", "operator"]), send).pipe(
      Effect.map((wake) => ({
        ...wake,
        ListActionAudit: () => listCallerActionAudit(send),
      }))
    )
  );
  const app = HttpRouter.toWebHandler(
    RpcServer.layerHttp({
      group: wakeRpcs,
      path: "/rpc/actions",
      protocol: "http",
    }).pipe(
      Layer.provide(handlers),
      Layer.provide(actionCallerLayer),
      Layer.provide(
        Layer.mergeAll(
          services,
          Layer.succeed(RpcSerialization.RpcSerialization, actionSerialization)
        )
      )
    ),
    { disableLogger: true }
  );
  yield* Effect.addFinalizer(() => Effect.promise(() => app.dispose()));

  const owner = {
    "sec-fetch-site": "same-origin",
    "tailscale-user-login": "owner@example.test",
  };
  return (
    payload: unknown,
    headers: Record<string, string> = owner,
    tag = "WakeMachine"
  ) =>
    Effect.promise(() =>
      app.handler(
        new Request("https://console.example.test/rpc/actions", {
          body: encodeJson([
            { _tag: "Request", headers: [], id: "1", payload, tag },
          ]),
          headers: {
            "content-type": "application/json",
            host: "console.example.test",
            ...headers,
          },
          method: "POST",
        })
      )
    ).pipe(Effect.flatMap((response) => Effect.promise(() => response.text())));
});
