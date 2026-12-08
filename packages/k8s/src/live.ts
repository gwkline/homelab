import { Config, Effect, FileSystem, Layer, Stream } from "effect";
import { HttpClient, HttpClientRequest, HttpClientResponse } from "effect/http";

import {
  ListJson,
  decodeNodeJson,
  decodePodJson,
  machineFromNodeJson,
  podFromPodJson,
} from "./decode.ts";
import { kubernetesError } from "./errors.ts";
import type { KubernetesError, ResourceEvent } from "./errors.ts";
import { Kubernetes } from "./kubernetes.ts";
import { withReconnect } from "./reconnect.ts";
import { eventFor } from "./watch-event.ts";

const REQUEST_TIMEOUT = "10 seconds";

// The API server's address resolves once at startup; the service-account
// token is re-read on every connection because the projected token file
// rotates while the pod lives. The CA trust comes from NODE_EXTRA_CA_CERTS
// in the pod env, so no TLS plumbing lives here.
interface Endpoint {
  readonly base: string;
  readonly mode: "in-cluster" | "override";
  // Where the per-connection token comes from, resolved once so no
  // Config read happens while a stream is running.
  readonly tokenFile: string | null;
  readonly staticToken: string;
}

interface Connected {
  readonly base: string;
  readonly token: string;
}

const IN_CLUSTER_TOKEN_FILE =
  "/var/run/secrets/kubernetes.io/serviceaccount/token";

const withoutTrailingSlash = (url: string): string =>
  url.endsWith("/") ? url.slice(0, -1) : url;

const resolveEndpoint = Effect.gen(function* () {
  const configuredFile = yield* Config.String("K8S_TOKEN_FILE").pipe(
    Config.option
  );
  const overrideToken = yield* Config.String("PANEL_K8S_TOKEN").pipe(
    Config.option
  );
  const staticToken = overrideToken._tag === "Some" ? overrideToken.value : "";
  const override = yield* Config.String("PANEL_K8S_BASE").pipe(Config.option);
  if (override._tag === "Some") {
    return {
      base: withoutTrailingSlash(override.value),
      mode: "override",
      staticToken,
      // An explicitly configured file is held to the same standard
      // in-cluster; without one, an override (kind, local runs) may
      // legitimately serve anonymously.
      tokenFile: configuredFile._tag === "Some" ? configuredFile.value : null,
    } satisfies Endpoint;
  }
  const host = yield* Config.String("KUBERNETES_SERVICE_HOST").pipe(
    Config.option
  );
  const port = yield* Config.String("KUBERNETES_SERVICE_PORT").pipe(
    Config.option
  );
  if (host._tag === "None" || port._tag === "None") {
    return yield* kubernetesError(
      "config",
      "no kubernetes endpoint: not in-cluster and no override"
    );
  }
  return {
    base: `https://${host.value}:${port.value}`,
    mode: "in-cluster",
    staticToken,
    // In-cluster the projected service-account token is mandatory: an
    // anonymous request would only look like a permission failure.
    tokenFile:
      configuredFile._tag === "Some"
        ? configuredFile.value
        : IN_CLUSTER_TOKEN_FILE,
  } satisfies Endpoint;
});

// One connection's credentials. The token file is re-read on every
// connection because the projected file rotates while the pod lives; a
// missing or empty file is a config error, never a silent anonymous
// request. An override without a token file (kind, local runs) may
// legitimately serve anonymously.
const readToken = (
  fs: FileSystem.FileSystem,
  file: string
): Effect.Effect<string, KubernetesError> =>
  fs.readFileString(file).pipe(
    Effect.mapError(() =>
      kubernetesError(
        "config",
        `cannot read the service-account token file ${file}`
      )
    ),
    Effect.flatMap((token) =>
      token.trim() === ""
        ? Effect.fail(
            kubernetesError("config", `the token file ${file} is empty`)
          )
        : Effect.succeed(token.trim())
    )
  );

const connect = (
  endpoint: Endpoint
): Effect.Effect<Connected, KubernetesError, FileSystem.FileSystem> =>
  Effect.gen(function* () {
    if (endpoint.tokenFile === null) {
      return { base: endpoint.base, token: endpoint.staticToken };
    }
    const fs = yield* FileSystem.FileSystem;
    return {
      base: endpoint.base,
      token: yield* readToken(fs, endpoint.tokenFile),
    };
  });

const apiRequest = (connected: Connected, path: string) =>
  HttpClientRequest.get(`${connected.base}${path}`).pipe(
    HttpClientRequest.setHeader("accept", "application/json"),
    (request) =>
      connected.token === ""
        ? request
        : HttpClientRequest.bearerToken(connected.token)(request)
  );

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
    Effect.timeoutOption(REQUEST_TIMEOUT),
    Effect.flatMap((result) => {
      if (result._tag === "None") {
        return Effect.fail(
          kubernetesError("list", `timed out listing ${path}`)
        );
      }
      return Effect.succeed(result.value);
    }),
    Effect.mapError(() =>
      kubernetesError("list", `cannot reach the API server listing ${path}`)
    ),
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
      const decoded = yield* Effect.forEach(listed.items, decode, {
        concurrency: "unbounded",
      });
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
  decode: (json: unknown) => Effect.Effect<A, KubernetesError>
): Stream.Stream<ResourceEvent<A>, KubernetesError, FileSystem.FileSystem> =>
  withReconnect(() => openAttempt(client, endpoint, path, decode));

export const KubernetesLive = Layer.effect(
  Kubernetes,
  Effect.gen(function* () {
    const client = yield* HttpClient.HttpClient;
    const endpoint = yield* resolveEndpoint;
    const fs = yield* FileSystem.FileSystem;
    return Kubernetes.of({
      watchNodes: Stream.provideService(
        watchResource(client, endpoint, "/api/v1/nodes", (json) =>
          Effect.map(decodeNodeJson(json), machineFromNodeJson)
        ),
        FileSystem.FileSystem,
        fs
      ),
      watchPods: Stream.provideService(
        watchResource(client, endpoint, "/api/v1/pods", (json) =>
          Effect.map(decodePodJson(json), podFromPodJson)
        ),
        FileSystem.FileSystem,
        fs
      ),
    });
  })
);
