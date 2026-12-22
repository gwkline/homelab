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
  FeedbackAuditRpcs,
} from "@homelab/api/actions";
import type { AuditEntry } from "@homelab/api/actions";
import { Clock, Config, Effect, Layer, Semaphore } from "effect";
import { FetchHttpClient, HttpRouter, HttpServerResponse } from "effect/http";
import { RpcSerialization, RpcServer } from "effect/rpc";

import { appendActionAudit, listActionAudit } from "./action-audit.ts";
import { actionFailure, kubeTransport } from "./action-kube-transport.ts";
import { mutate } from "./action-kube.ts";
import { withoutFrameHeaders } from "./action-serialization.ts";
import { callerAuth, tailnetCallerFrom } from "./auth/caller.ts";
import { getDeployerStatus } from "./deployer-action-kube.ts";
import { hermesActions } from "./hermes-actions.ts";
import { hermesRuns } from "./hermes-runs.ts";
import { getBackupStatus, getPvcStatus } from "./storage-action-kube.ts";

export const actionCallerLayer = Layer.effect(
  ActionCaller,
  Effect.map(
    callerAuth,
    (auth) => (effect, options) =>
      tailnetCallerFrom(auth, options.headers).pipe(
        Effect.mapError(() => actionFailure("forbidden")),
        Effect.flatMap((caller) =>
          Effect.provideService(effect, ActionActor, caller.name)
        )
      )
  )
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
    const deployerActions = yield* Semaphore.make(1);
    const storageActions = yield* Semaphore.make(1);
    const actors = yield* operatorActors;

    return {
      ...hermesActions(actors, send, hermes),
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
        const permit = deployer ? deployerActions : storageActions;
        const result = yield* Effect.result(
          deployer || isStorageAction(action)
            ? permit.withPermit(mutation)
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
      ListActionAudit: () => listActionAudit(send),
    };
  })
).pipe(
  Layer.provide(FetchHttpClient.layer),
  Layer.provide(NodeFileSystem.layer)
);

const feedbackAudit = FeedbackAuditRpcs.toLayer(
  Effect.gen(function* () {
    const send = yield* kubeTransport;
    const actors = yield* operatorActors;
    return {
      RecordEmailFeedback: Effect.fnUntraced(function* (entry) {
        const actor = yield* ActionActor;
        if (!actors.has(actor)) {
          return yield* actionFailure("forbidden");
        }
        yield* appendActionAudit(send, {
          ...entry,
          action: "FlagEmailFeedback",
          actor,
          at: new Date(yield* Clock.currentTimeMillis).toISOString(),
        });
        return true as const;
      }),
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
      group: FeedbackAuditRpcs,
      path: "/rpc/actions/feedback-audit",
      protocol: "http",
    }).pipe(
      Layer.provide(feedbackAudit),
      Layer.provide(actionCallerLayer),
      Layer.provide(
        Layer.succeed(RpcSerialization.RpcSerialization, actionSerialization)
      )
    )
  )
).pipe(Layer.provide(NodeHttpServer.layerServer(createServer, { port: 8789 })));
