import { canRestart } from "@homelab/api/action-policy";
import { ActionError } from "@homelab/api/actions";
import type { ActionTarget, DeployerApp } from "@homelab/api/actions";
import { connect, resolveEndpoint } from "@homelab/k8s/endpoint";
import { Effect, FileSystem, Schema } from "effect";
import { HttpClient, HttpClientRequest } from "effect/http";

import { discardBody } from "./upstream-body.ts";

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
      yield* discardBody(response);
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

export type Transport = Effect.Success<typeof kubeTransport>;
export const RecordJson = Schema.Record(Schema.String, Schema.Unknown);
export const JobTemplate = Schema.Struct({
  metadata: Schema.optionalKey(
    Schema.Struct({
      annotations: Schema.optionalKey(RecordJson),
      labels: Schema.optionalKey(RecordJson),
    })
  ),
  spec: RecordJson,
});
const Metadata = Schema.Struct({
  annotations: Schema.optionalKey(Schema.Record(Schema.String, Schema.String)),
  resourceVersion: Schema.String,
  uid: Schema.String,
});
const LiveObject = Schema.Struct({
  data: Schema.optionalKey(Schema.Record(Schema.String, Schema.String)),
  metadata: Metadata,
  spec: Schema.optionalKey(RecordJson),
  status: Schema.optionalKey(RecordJson),
});
export type LiveObject = typeof LiveObject.Type;

export const batch = (namespace: string, resource: string) =>
  `/apis/batch/v1/namespaces/${namespace}/${resource}`;
export const controllerPath = ({ kind, name, namespace }: DeployerApp) =>
  `/apis/apps/v1/namespaces/${namespace}/${kind === "Deployment" ? "deployments" : "statefulsets"}/${name}`;

export const getObject = Effect.fnUntraced(function* (
  send: Transport,
  path: string
) {
  const response = yield* send(HttpClientRequest.get(path));
  return yield* response.json.pipe(
    Effect.flatMap(Schema.decodeUnknownEffect(LiveObject)),
    Effect.mapError(() => actionFailure("unavailable"))
  );
});

export const readObject = Effect.fnUntraced(function* (
  send: Transport,
  path: string,
  target: ActionTarget
) {
  const value = yield* getObject(send, path);
  if (value.metadata.uid !== target.uid) {
    return yield* actionFailure("conflict");
  }
  return value;
});

export const restartable = (object: LiveObject) => {
  const strategy = Schema.decodeUnknownOption(
    Schema.Struct({ type: Schema.optionalKey(Schema.String) })
  )(object.spec?.updateStrategy);
  return canRestart(
    object.spec?.paused,
    strategy._tag === "Some" ? strategy.value.type : undefined
  );
};

export const patchObject = (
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
