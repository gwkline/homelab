import { Cause, Effect, FileSystem, Layer, Stream } from "effect";
import { HttpClient, HttpClientResponse } from "effect/http";

import {
  ListJson,
  decodeNodeJson,
  decodePodJson,
  machineFromNodeJson,
  podFromPodJson,
} from "./decode.ts";
import { apiRequest, connect, resolveEndpoint } from "./endpoint.ts";
import type { Connected, Endpoint } from "./endpoint.ts";
import { kubernetesError } from "./errors.ts";
import type { KubernetesError, ResourceEvent } from "./errors.ts";
import { Kubernetes } from "./kubernetes.ts";
import { defaultPolicy, withReconnect } from "./reconnect.ts";
import type { ReconnectHooks } from "./reconnect.ts";
import { eventFor } from "./watch-event.ts";

const REQUEST_TIMEOUT = "10 seconds";

// Every response is checked: a 401/403 must surface as itself, never as
// an empty list or a decode failure.
const checkedStatus = (
  response: HttpClientResponse.HttpClientResponse,
  kind: "list" | "watch",
  path: string
): Effect.Effect<HttpClientResponse.HttpClientResponse, KubernetesError> => {
  const { status } = response;
  if (status < 200 || status >= 300) {
    return Effect.fail(
      kubernetesError(
        kind,
        `the API server answered ${status} for ${path}`,
        status
      )
    );
  }
  return Effect.succeed(response);
};

interface ListResult {
  readonly resourceVersion: string;
  readonly items: readonly unknown[];
}

const listOnce = (
  client: HttpClient.HttpClient,
  connected: Connected,
  path: string
): Effect.Effect<ListResult, KubernetesError> =>
  apiRequest(connected, path).pipe(
    client.execute,
    // Before the timeout check: a timeout must stay a timeout, not be
    // relabelled as unreachable by the transport-error mapping below.
    Effect.mapError(() =>
      kubernetesError("list", `cannot reach the API server listing ${path}`)
    ),
    Effect.timeoutOption(REQUEST_TIMEOUT),
    Effect.flatMap((result) => {
      if (result._tag === "None") {
        return Effect.fail(
          kubernetesError("list", `timed out listing ${path}`)
        );
      }
      return Effect.succeed(result.value);
    }),
    Effect.flatMap((response) => checkedStatus(response, "list", path)),
    Effect.flatMap((response) =>
      HttpClientResponse.schemaBodyJson(ListJson)(response).pipe(
        Effect.mapError(() =>
          kubernetesError("decode", `malformed JSON listing ${path}`)
        )
      )
    ),
    Effect.map((listed) => ({
      items: listed.items,
      resourceVersion: listed.metadata.resourceVersion ?? "0",
    }))
  );

// One watch attempt, scoped to its connection: the fresh snapshot first,
// then the live lines. The stream ENDS (typed failure) when the server
// closes the watch, so the reconnect loop sees a drop.
const openAttempt = <A>(
  client: HttpClient.HttpClient,
  endpoint: Endpoint,
  path: string,
  decode: (json: unknown) => Effect.Effect<A, KubernetesError>
): Stream.Stream<ResourceEvent<A>, KubernetesError, FileSystem.FileSystem> =>
  Stream.unwrap(
    Effect.gen(function* () {
      const connected = yield* connect(endpoint);
      const listed = yield* listOnce(client, connected, path);
      // One undecodable item in the snapshot is skipped with a warning,
      // exactly like the watch path: a malformed object must never fail
      // the attempt, because a transient list failure would re-list
      // forever against the same object.
      const decoded: A[] = [];
      for (const item of listed.items) {
        const outcome = yield* Effect.exit(decode(item));
        if (outcome._tag === "Success") {
          decoded.push(outcome.value);
        } else {
          const failure = outcome.cause;
          const message = Cause.squash(failure);
          yield* Effect.logWarning(
            `skipping an undecodable object in the ${path} snapshot: ${message}`
          );
        }
      }
      const live = HttpClientResponse.stream(
        apiRequest(
          connected,
          `${path}?watch=true&resourceVersion=${listed.resourceVersion}`
        ).pipe(
          client.execute,
          Effect.mapError(() =>
            kubernetesError(
              "watch",
              `cannot open the watch connection for ${path}`
            )
          ),
          Effect.flatMap((response) => checkedStatus(response, "watch", path))
        )
      ).pipe(
        Stream.mapError(() =>
          kubernetesError("watch", `the watch stream for ${path} broke`)
        ),
        Stream.decodeText(),
        Stream.splitLines,
        Stream.filter((line) => line.trim() !== ""),
        Stream.mapEffect((line) => eventFor(line, decode)),
        Stream.filter((event) => event !== null),
        Stream.concat(
          Stream.fail(
            kubernetesError("watch", `the watch stream for ${path} closed`)
          )
        )
      );
      return Stream.concat(
        Stream.succeed<ResourceEvent<A>>({ type: "SYNC", values: decoded }),
        live
      );
    })
  );

const watchResource = <A>(
  client: HttpClient.HttpClient,
  endpoint: Endpoint,
  path: string,
  decode: (json: unknown) => Effect.Effect<A, KubernetesError>,
  hooks: ReconnectHooks | undefined
): Stream.Stream<ResourceEvent<A>, KubernetesError, FileSystem.FileSystem> =>
  withReconnect(
    () => openAttempt(client, endpoint, path, decode),
    defaultPolicy,
    hooks
  );

export const KubernetesLive = Layer.effect(
  Kubernetes,
  Effect.gen(function* () {
    const client = yield* HttpClient.HttpClient;
    const endpoint = yield* resolveEndpoint;
    const fs = yield* FileSystem.FileSystem;
    return Kubernetes.of({
      watchNodes: (hooks) =>
        Stream.provideService(
          watchResource(
            client,
            endpoint,
            "/api/v1/nodes",
            (json) => Effect.map(decodeNodeJson(json), machineFromNodeJson),
            hooks
          ),
          FileSystem.FileSystem,
          fs
        ),
      watchPods: (hooks) =>
        Stream.provideService(
          watchResource(
            client,
            endpoint,
            "/api/v1/pods",
            (json) => Effect.map(decodePodJson(json), podFromPodJson),
            hooks
          ),
          FileSystem.FileSystem,
          fs
        ),
    });
  })
);
