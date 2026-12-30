import { randomUUID } from "node:crypto";
import { createServer } from "node:http";

import { NodeFileSystem, NodeHttpServer } from "@effect/platform-node";
import {
  isConfirmed,
  isEligible,
  isStorageAction,
} from "@homelab/api/action-policy";
import {
  ActionActor,
  ActionCaller,
  ActionRpcs,
  ModelFeedbackRpcs,
} from "@homelab/api/actions";
import type { AuditEntry } from "@homelab/api/actions";
import { Clock, Config, Effect, FileSystem, Layer } from "effect";
import { FetchHttpClient, HttpRouter, HttpServerResponse } from "effect/http";
import { RpcSerialization, RpcServer } from "effect/rpc";

import { appendActionAudit, listCallerActionAudit } from "./action-audit.ts";
import { actionFailure, kubeTransport } from "./action-kube-transport.ts";
import { mutate } from "./action-kube.ts";
import { withActionLease } from "./action-lease.ts";
import { withoutFrameHeaders } from "./action-serialization.ts";
import { callerAuth, tailnetIdentityFrom } from "./auth/caller.ts";
import { getDeployerStatus } from "./deployer-action-kube.ts";
import { hermesActions } from "./hermes-actions.ts";
import { hermesRuns } from "./hermes-runs.ts";
import { storeEmailFeedback } from "./model-feedback-store.ts";
import { getBackupStatus, getPvcStatus } from "./storage-action-kube.ts";
import { wolActions } from "./wol-action.ts";
import { UniqueActionActor } from "./wol-owner.ts";

export const actionCallerLayer = Layer.effect(
  ActionCaller,
  Effect.gen(function* () {
    const auth = yield* callerAuth;
    const fs = yield* FileSystem.FileSystem;
    return (effect, options) =>
      tailnetIdentityFrom(auth, options.headers, { checkOrigin: true }).pipe(
        Effect.provideService(FileSystem.FileSystem, fs),
        Effect.mapError(() => actionFailure("forbidden")),
        Effect.flatMap((caller) =>
          effect.pipe(
            Effect.provideService(ActionActor, caller.name),
            Effect.provideService(UniqueActionActor, caller.uniqueName)
          )
        )
      );
  })
);

export const actionSerialization = withoutFrameHeaders(RpcSerialization.json);

const operatorActors = Config.String("CONSOLE_ACTION_ACTORS").pipe(
  Config.withDefault(""),
  Config.map(
    (configured) => new Set(configured.split(/[\s,]+/u).filter(Boolean))
  )
);

const handlers = ActionRpcs.toLayer(
  Effect.gen(function* () {
    const send = yield* kubeTransport;
    const hermes = yield* hermesRuns;
    const actors = yield* operatorActors;

    return {
      ...hermesActions(actors, send, hermes),
      ...(yield* wolActions(actors, send)),
      CanExecuteActions: Effect.fnUntraced(function* () {
        return actors.has(yield* ActionActor);
      }),
      ExecuteAction: Effect.fnUntraced(function* (action) {
        const actor = yield* ActionActor;
        if (!actors.has(actor)) {
          return yield* actionFailure("forbidden");
        }
        if (!isConfirmed(action)) {
          return yield* actionFailure("confirmation-required");
        }
        if (!isEligible(action)) {
          return yield* actionFailure("not-eligible");
        }
        const timestamp = new Date(
          yield* Clock.currentTimeMillis
        ).toISOString();
        const entry: AuditEntry = {
          action: action._tag,
          actor,
          at: timestamp,
          id: randomUUID(),
          phase: "requested",
          ...(action._tag === "Scale" ? { replicas: action.replicas } : {}),
          ...(action._tag === "ExpandPvc"
            ? { storageGi: action.storageGi }
            : {}),
          ...(action._tag === "RollbackApp"
            ? { revision: action.previous.revision }
            : {}),
          target: action.target,
        };
        yield* appendActionAudit(send, entry);
        const mutation = mutate(send, action, timestamp, entry.id);
        const deployer =
          action._tag === "PauseDeployer" ||
          action._tag === "ResumeDeployer" ||
          action._tag === "RollbackApp";
        const result = yield* Effect.result(
          deployer || isStorageAction(action)
            ? withActionLease(
                send,
                deployer ? "deployer" : "storage",
                entry.id,
                mutation
              )
            : mutation
        );
        const failurePhase =
          result._tag === "Failure" && result.failure.code === "unknown-outcome"
            ? "unknown"
            : "failed";
        const outcome: AuditEntry = {
          ...entry,
          at: new Date(yield* Clock.currentTimeMillis).toISOString(),
          phase: result._tag === "Success" ? "succeeded" : failurePhase,
        };
        yield* appendActionAudit(send, outcome).pipe(
          Effect.mapError(() => actionFailure("unknown-outcome"))
        );
        if (result._tag === "Failure") {
          return yield* result.failure;
        }
        return outcome;
      }, Effect.uninterruptible),
      GetBackupStatus: () =>
        Effect.flatMap(Clock.currentTimeMillis, (now) =>
          getBackupStatus(send, now)
        ),
      GetDeployerStatus: ({ app }) => getDeployerStatus(send, app),
      GetPvcStatus: (target) => getPvcStatus(send, target),
      ListActionAudit: () => listCallerActionAudit(send),
    };
  })
).pipe(
  Layer.provide(FetchHttpClient.layer),
  Layer.provide(NodeFileSystem.layer)
);

const modelFeedback = ModelFeedbackRpcs.toLayer(
  Effect.gen(function* () {
    const send = yield* kubeTransport;
    const actors = yield* operatorActors;
    return {
      StoreEmailFeedback: Effect.fnUntraced(function* (entry) {
        const actor = yield* ActionActor;
        if (!actors.has(actor)) {
          return yield* actionFailure("forbidden");
        }
        return yield* storeEmailFeedback(send, actor, entry);
      }, Effect.uninterruptible),
    };
  })
).pipe(
  Layer.provide(FetchHttpClient.layer),
  Layer.provide(NodeFileSystem.layer)
);

const health = HttpRouter.use((router) =>
  router.add("GET", "/healthz", HttpServerResponse.text("ok"))
);

export const actionExecutor = HttpRouter.serve(
  Layer.mergeAll(
    health,
    RpcServer.layerHttp({
      group: ActionRpcs,
      path: "/rpc/actions",
      protocol: "http",
    }).pipe(
      Layer.provide(handlers),
      Layer.provide(actionCallerLayer),
      Layer.provide(
        Layer.succeed(RpcSerialization.RpcSerialization, actionSerialization)
      )
    ),
    RpcServer.layerHttp({
      disableTracing: true,
      group: ModelFeedbackRpcs,
      path: "/rpc/actions/model-feedback",
      protocol: "http",
    }).pipe(
      Layer.provide(modelFeedback),
      Layer.provide(actionCallerLayer),
      Layer.provide(
        Layer.succeed(RpcSerialization.RpcSerialization, actionSerialization)
      )
    )
  ).pipe(Layer.provide(NodeFileSystem.layer))
).pipe(Layer.provide(NodeHttpServer.layerServer(createServer, { port: 8789 })));
