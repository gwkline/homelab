import { isDeepStrictEqual } from "node:util";

import { deployerSchedule, isEligible } from "@homelab/api/action-policy";
import { RollbackOutcome, RollbackRequest } from "@homelab/api/actions";
import type { ConsoleAction, DeployerApp } from "@homelab/api/actions";
import { Effect, Schema } from "effect";
import { HttpClientRequest } from "effect/http";

import {
  actionFailure,
  batch,
  controllerPath,
  getObject,
  patchObject,
  readObject,
  RecordJson,
  restartable,
} from "./action-kube-transport.ts";
import type { LiveObject, Transport } from "./action-kube-transport.ts";

const deployerPath = `${batch(deployerSchedule.namespace, "cronjobs")}/${deployerSchedule.name}`;
const queuePath = "/api/v1/namespaces/agents/configmaps/deployer-rollback";
const deployerScheduleOf = (object: LiveObject) => ({
  active:
    Array.isArray(object.status?.active) && object.status.active.length > 0,
  paused: object.spec?.suspend === true,
  target: { ...deployerSchedule, uid: object.metadata.uid },
});
const revisionKey = "deployer.homelab/revision";
const historyKey = "deployer.homelab/history";
const Revision = Schema.String.check(Schema.isPattern(/^[0-9a-f]{40}$/u));
const Snapshot = Schema.Struct({
  at: Schema.String,
  revision: Revision,
  template: Schema.Struct({
    metadata: Schema.optionalKey(RecordJson),
    spec: RecordJson,
  }),
});
const History = Schema.Struct({
  good: Snapshot,
  previous: Schema.NullOr(Snapshot),
});
const historyOf = Schema.decodeUnknownOption(Schema.fromJsonString(History));

const previousRollout = (object: LiveObject) => {
  const history = historyOf(object.metadata.annotations?.[historyKey]);
  const template = Schema.decodeUnknownOption(Snapshot.fields.template)(
    object.spec?.template
  );
  if (
    history._tag === "None" ||
    template._tag === "None" ||
    !restartable(object)
  ) {
    return null;
  }
  const { good, previous } = history.value;
  const { metadata, spec } = template.value;
  const annotations = metadata?.annotations;
  let normalized = template.value;
  if (metadata && typeof annotations === "object" && annotations !== null) {
    const unchanged = Object.fromEntries(
      Object.entries(annotations).filter(
        ([key]) => key !== "kubectl.kubernetes.io/restartedAt"
      )
    );
    const next = { ...metadata };
    delete next.annotations;
    normalized = {
      metadata:
        Object.keys(unchanged).length > 0
          ? { ...next, annotations: unchanged }
          : next,
      spec,
    };
  }
  return isDeepStrictEqual(normalized, good.template) ? previous : good;
};

const appStatusOf = (object: LiveObject) => {
  const revision = Schema.decodeUnknownOption(Revision)(
    object.metadata.annotations?.[revisionKey]
  );
  if (revision._tag === "None") {
    return null;
  }
  const previous = previousRollout(object);
  return {
    previous: previous && { at: previous.at, revision: previous.revision },
    revision: revision.value,
    syncedAt:
      object.metadata.annotations?.["deployer.homelab/synced-at"] ?? null,
    uid: object.metadata.uid,
  };
};

const RequestJson = Schema.fromJsonString(RollbackRequest);
const decodeRequest = Schema.decodeUnknownOption(RequestJson);
const decodeOutcome = Schema.decodeUnknownOption(
  Schema.fromJsonString(RollbackOutcome)
);
const queueOf = (object: LiveObject) => {
  const request = decodeRequest(object.data?.request);
  const outcome = decodeOutcome(object.data?.outcome);
  const active = request._tag === "Some" ? request.value : null;
  const finished =
    active && outcome._tag === "Some" && outcome.value.id === active.id
      ? outcome.value
      : null;
  return { active, finished, pending: active !== null && finished === null };
};
export const getDeployerStatus = Effect.fnUntraced(function* (
  send: Transport,
  app: DeployerApp | undefined
) {
  const result = yield* Effect.all(
    {
      app:
        app && (app.namespace === "agents" || app.namespace === "work")
          ? getObject(send, controllerPath(app)).pipe(
              Effect.map(appStatusOf),
              Effect.orElseSucceed(() => null)
            )
          : Effect.succeed(null),
      queue: getObject(send, queuePath).pipe(
        Effect.map(queueOf),
        Effect.orElseSucceed(() => null)
      ),
      schedule: getObject(send, deployerPath).pipe(
        Effect.map(deployerScheduleOf),
        Effect.orElseSucceed(() => null)
      ),
    },
    { concurrency: 3 }
  );
  const { queue } = result;
  const requestedApp = queue?.active?.app;
  const sameApp =
    requestedApp &&
    app &&
    requestedApp.namespace === app.namespace &&
    requestedApp.name === app.name &&
    requestedApp.kind === app.kind &&
    requestedApp.uid === result.app?.uid;
  return {
    app: result.app,
    queuePending: queue?.pending ?? null,
    rollback:
      sameApp && queue.active
        ? {
            message:
              queue.finished?.message ??
              "Waiting for the deployer to process the request.",
            revision: queue.active.previous.revision,
            state: queue.finished?.state ?? ("pending" as const),
          }
        : null,
    schedule: result.schedule,
  };
});

export const rollback = Effect.fnUntraced(function* (
  send: Transport,
  action: Extract<ConsoleAction, { _tag: "RollbackApp" }>,
  id: string
) {
  const schedule = deployerScheduleOf(yield* getObject(send, deployerPath));
  if (!schedule.paused || schedule.active) {
    return yield* actionFailure("not-eligible");
  }
  const path = controllerPath({ ...action.target, kind: action.kind });
  const object = yield* readObject(send, path, action.target);
  const previous = previousRollout(object);
  if (appStatusOf(object) === null || previous === null) {
    return yield* actionFailure("not-eligible");
  }
  if (
    previous.revision !== action.previous.revision ||
    previous.at !== action.previous.at
  ) {
    return yield* actionFailure("conflict");
  }
  const queue = yield* getObject(send, queuePath);
  if (queueOf(queue).pending) {
    return yield* actionFailure("conflict");
  }
  const request = yield* Schema.encodeEffect(RequestJson)({
    app: { ...action.target, kind: action.kind },
    id,
    previous: action.previous,
  }).pipe(Effect.mapError(() => actionFailure("not-eligible")));
  yield* HttpClientRequest.patch(queuePath).pipe(
    HttpClientRequest.bodyJsonUnsafe({
      data: { request },
      metadata: { resourceVersion: queue.metadata.resourceVersion },
    }),
    HttpClientRequest.setHeader("content-type", "application/merge-patch+json"),
    send
  );
});

export const setDeployerPaused = Effect.fnUntraced(function* (
  send: Transport,
  action: Extract<ConsoleAction, { _tag: "PauseDeployer" | "ResumeDeployer" }>
) {
  if (!isEligible(action)) {
    return yield* actionFailure("not-eligible");
  }
  const current = yield* readObject(send, deployerPath, action.target);
  if (
    action._tag === "ResumeDeployer" &&
    queueOf(yield* getObject(send, queuePath)).pending
  ) {
    return yield* actionFailure("conflict");
  }
  return yield* patchObject(send, deployerPath, current, {
    suspend: action._tag === "PauseDeployer",
  });
});
