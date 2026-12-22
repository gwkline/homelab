import { randomUUID } from "node:crypto";

import { canRestart } from "@homelab/api/action-policy";
import { ActionError } from "@homelab/api/actions";
import type { ActionTarget, ConsoleAction } from "@homelab/api/actions";
import { allowsManualRun } from "@homelab/domain/cronjob";
import { connect, resolveEndpoint } from "@homelab/k8s/endpoint";
import { Effect, FileSystem, Schema } from "effect";
import { HttpClient, HttpClientRequest } from "effect/http";

type Code = typeof ActionError.Type.code;
export const actionFailure = (code: Code) => ActionError.make({ code });

export const kubeTransport = Effect.gen(function* () {
  const endpoint = yield* resolveEndpoint;
  const client = yield* HttpClient.HttpClient;
  const fs = yield* FileSystem.FileSystem;

  return (request: HttpClientRequest.HttpClientRequest) =>
    Effect.gen(function* () {
      const connection = yield* connect(endpoint).pipe(
        Effect.provideService(FileSystem.FileSystem, fs),
        Effect.mapError(() => actionFailure("unavailable"))
      );
      const response = yield* client
        .execute(
          request.pipe(
            HttpClientRequest.prependUrl(connection.base),
            HttpClientRequest.acceptJson,
            HttpClientRequest.bearerToken(connection.token)
          )
        )
        .pipe(
          Effect.timeout("8 seconds"),
          Effect.mapError(() =>
            actionFailure(
              request.method === "GET" ? "unavailable" : "unknown-outcome"
            )
          )
        );
      if (response.status >= 200 && response.status < 300) {
        return response;
      }
      switch (response.status) {
        case 403: {
          return yield* actionFailure("forbidden");
        }
        case 404:
        case 409: {
          return yield* actionFailure("conflict");
        }
        case 422: {
          return yield* actionFailure("not-eligible");
        }
        default: {
          return yield* actionFailure(
            request.method !== "GET" && response.status >= 500
              ? "unknown-outcome"
              : "unavailable"
          );
        }
      }
    });
});

type Transport = Effect.Success<typeof kubeTransport>;
const RecordJson = Schema.Record(Schema.String, Schema.Unknown);
const Metadata = Schema.Struct({
  resourceVersion: Schema.String,
  uid: Schema.String,
});
const LiveObject = Schema.Struct({
  metadata: Metadata,
  spec: Schema.optionalKey(RecordJson),
  status: Schema.optionalKey(RecordJson),
});
type LiveObject = typeof LiveObject.Type;

const batch = (namespace: string, resource: string) =>
  `/apis/batch/v1/namespaces/${namespace}/${resource}`;

const readObject = Effect.fnUntraced(function* (
  send: Transport,
  path: string,
  target: ActionTarget
) {
  const response = yield* send(HttpClientRequest.get(path));
  const value = yield* response.json.pipe(
    Effect.flatMap(Schema.decodeUnknownEffect(LiveObject)),
    Effect.mapError(() => actionFailure("unavailable"))
  );
  if (value.metadata.uid !== target.uid) {
    return yield* actionFailure("conflict");
  }
  return value;
});

const patchObject = (
  send: Transport,
  path: string,
  current: LiveObject,
  spec: unknown
) =>
  HttpClientRequest.patch(path).pipe(
    HttpClientRequest.bodyJsonUnsafe({
      metadata: { resourceVersion: current.metadata.resourceVersion },
      spec,
    }),
    HttpClientRequest.setHeader("content-type", "application/merge-patch+json"),
    send,
    Effect.asVoid
  );

const trueFailure = Schema.Array(
  Schema.Struct({
    status: Schema.String,
    type: Schema.String,
  })
);
const JobTemplate = Schema.Struct({
  metadata: Schema.optionalKey(
    Schema.Struct({
      annotations: Schema.optionalKey(RecordJson),
      labels: Schema.optionalKey(RecordJson),
    })
  ),
  spec: RecordJson,
});
const PodTemplate = Schema.Struct({
  metadata: Schema.optionalKey(
    Schema.Struct({ labels: Schema.optionalKey(RecordJson) })
  ),
  spec: RecordJson,
});

const jobBody = Effect.fnUntraced(function* (
  action: Extract<ConsoleAction, { _tag: "RunSchedule" | "RetryJob" }>,
  source: LiveObject
) {
  const { spec } = source;
  if (spec === undefined) {
    return yield* actionFailure("not-eligible");
  }
  const fromSchedule = action._tag === "RunSchedule";
  if (fromSchedule && !allowsManualRun(spec.jobTemplate)) {
    return yield* actionFailure("not-eligible");
  }
  const template = yield* Schema.decodeUnknownEffect(JobTemplate)(
    fromSchedule ? spec.jobTemplate : { spec }
  ).pipe(Effect.mapError(() => actionFailure("not-eligible")));
  if (!fromSchedule) {
    const conditions = yield* Schema.decodeUnknownEffect(trueFailure)(
      source.status?.conditions
    ).pipe(Effect.mapError(() => actionFailure("not-eligible")));
    if (!conditions.some((c) => c.type === "Failed" && c.status === "True")) {
      return yield* actionFailure("not-eligible");
    }
  }
  if (template.spec.manualSelector === true) {
    return yield* actionFailure("not-eligible");
  }
  const pod = yield* Schema.decodeUnknownEffect(PodTemplate)(
    template.spec.template
  ).pipe(Effect.mapError(() => actionFailure("not-eligible")));
  const selectorLabels = new Set([
    "controller-uid",
    "job-name",
    "batch.kubernetes.io/controller-uid",
    "batch.kubernetes.io/job-name",
  ]);
  const {
    selector: _selector,
    manualSelector: _manualSelector,
    ...copy
  } = template.spec;
  return {
    apiVersion: "batch/v1",
    kind: "Job",
    metadata: {
      ...template.metadata,
      name: `${action.target.name.slice(0, 40).replace(/[.-]+$/u, "")}-${randomUUID().slice(0, 12)}`,
      namespace: action.target.namespace,
    },
    spec: {
      ...copy,
      suspend: false,
      template: {
        metadata: {
          ...pod.metadata,
          labels: Object.fromEntries(
            Object.entries(pod.metadata?.labels ?? {}).filter(
              ([key]) => !selectorLabels.has(key)
            )
          ),
        },
        spec: { ...pod.spec, automountServiceAccountToken: false },
      },
    },
  };
});

export const mutate = Effect.fnUntraced(function* (
  send: Transport,
  action: ConsoleAction,
  now: string
) {
  const { namespace, name, uid } = action.target;
  if (action._tag === "DeletePod") {
    yield* HttpClientRequest.delete(
      `/api/v1/namespaces/${namespace}/pods/${name}`
    ).pipe(
      HttpClientRequest.bodyJsonUnsafe({
        apiVersion: "v1",
        kind: "DeleteOptions",
        preconditions: { uid },
      }),
      send
    );
    return;
  }
  if (action._tag === "Scale" || action._tag === "Restart") {
    const resource =
      action.kind === "Deployment" ? "deployments" : "statefulsets";
    const path = `/apis/apps/v1/namespaces/${namespace}/${resource}/${name}`;
    const current = yield* readObject(send, path, action.target);
    if (action._tag === "Scale") {
      return yield* patchObject(send, `${path}/scale`, current, {
        replicas: action.replicas,
      });
    }
    const strategy = Schema.decodeUnknownOption(
      Schema.Struct({ type: Schema.optionalKey(Schema.String) })
    )(current.spec?.updateStrategy);
    if (
      !canRestart(
        current.spec?.paused,
        strategy._tag === "Some" ? strategy.value.type : undefined
      )
    ) {
      return yield* actionFailure("not-eligible");
    }
    return yield* patchObject(send, path, current, {
      template: {
        metadata: { annotations: { "kubectl.kubernetes.io/restartedAt": now } },
      },
    });
  }
  const jobs = batch(namespace, "jobs");
  const path = `${action._tag === "RetryJob" ? jobs : batch(namespace, "cronjobs")}/${name}`;
  const current = yield* readObject(send, path, action.target);
  if (action._tag === "ResumeSchedule" || action._tag === "SuspendSchedule") {
    return yield* patchObject(send, path, current, {
      suspend: action._tag === "SuspendSchedule",
    });
  }
  const body = yield* jobBody(action, current);
  yield* HttpClientRequest.post(jobs).pipe(
    HttpClientRequest.bodyJsonUnsafe(body),
    send
  );
});
