import { randomUUID } from "node:crypto";

import {
  ActionActor,
  ActionCaller,
  ActionRpcs,
  CanExecuteActionsRpc,
  HermesRpcs,
} from "@homelab/api/actions";
import type { AuditEntry, HermesRun } from "@homelab/api/actions";
import { Clock, Effect, Layer } from "effect";
import { RpcSerialization, RpcServer } from "effect/rpc";

import { actionFailure } from "./action-kube-transport.ts";
import { actionCallerLayer, actionSerialization } from "./action-server.ts";

const hermesFixtureRuns: readonly HermesRun[] = [
  {
    endedAt: "2026-12-22T10:09:00Z",
    id: "fixture-network-check",
    prompt: "Review the network inventory for unreachable services.",
    source: "api_server",
    startedAt: "2026-12-22T10:07:00Z",
    status: "completed",
    summary: "Checked 18 services. All reported endpoints were reachable.",
    task: "Review network availability",
  },
  {
    endedAt: "2026-12-22T08:40:00Z",
    id: "fixture-backup-check",
    prompt: "Summarize the latest database backup and its age.",
    source: "cron",
    startedAt: "2026-12-22T08:39:00Z",
    status: "ended",
    summary: "The latest database backup finished within its expected window.",
    task: "Check database backup freshness",
  },
  {
    endedAt: "2026-12-21T19:23:00Z",
    id: "fixture-inventory-check",
    prompt: "Count workloads waiting for a machine.",
    source: "api_server",
    startedAt: "2026-12-21T19:22:00Z",
    status: "failed",
    summary: null,
    task: "Check pending workloads",
  },
];

const unavailable = () => Effect.fail(actionFailure("unavailable"));

const handlers = (audit: readonly AuditEntry[]) =>
  ActionRpcs.toLayer(
    Effect.sync(() => {
      let runs = hermesFixtureRuns;
      return {
        CanExecuteActions: () => Effect.succeed(false),
        ExecuteAction: unavailable,
        GetBackupStatus: unavailable,
        GetDeployerStatus: unavailable,
        GetPvcStatus: unavailable,
        GetWakeStatus: () => Effect.succeed(null),
        ListActionAudit: () => Effect.sync(() => audit.slice(0, 100)),
        ListHermesRuns: () => Effect.sync(() => runs),
        StartHermesTask: ({ confirmation, task }) =>
          Effect.gen(function* () {
            if (!confirmation) {
              return yield* actionFailure("confirmation-required");
            }
            if (
              task._tag === "Rerun" &&
              !runs.some(
                ({ id, prompt }) => id === task.id && prompt === task.prompt
              )
            ) {
              return yield* actionFailure("conflict");
            }
            const id = randomUUID();
            const prompt = task.prompt.trim();
            const at = new Date(yield* Clock.currentTimeMillis).toISOString();
            runs = [
              {
                endedAt: at,
                id,
                prompt,
                source: "api_server",
                startedAt: at,
                status: "completed",
                summary:
                  "Task completed in fixture mode. No live Hermes request was sent.",
                task: prompt,
              },
              ...runs,
            ].slice(0, 10);
            return id;
          }),
        WakeMachine: unavailable,
      };
    })
  );

const fixtureCallerLayer = Layer.effect(
  ActionCaller,
  Effect.map(
    ActionCaller,
    (authenticated) => (effect, options) =>
      HermesRpcs.requests.has(options.rpc._tag) ||
      options.rpc._tag === CanExecuteActionsRpc._tag
        ? Effect.provideService(effect, ActionActor, "fixture")
        : authenticated(effect, options)
  )
).pipe(Layer.provide(actionCallerLayer));

export const actionFixtureRoute = (audit: readonly AuditEntry[]) =>
  RpcServer.layerHttp({
    group: ActionRpcs,
    path: "/rpc/actions",
    protocol: "http",
  }).pipe(
    Layer.provide(handlers(audit)),
    Layer.provide(fixtureCallerLayer),
    Layer.provide(
      Layer.succeed(RpcSerialization.RpcSerialization, actionSerialization)
    )
  );
