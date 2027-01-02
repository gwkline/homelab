import { Config, Effect, Exit, FileSystem, Scope } from "effect";
import { HttpClientRequest } from "effect/http";

import { kubernetesError } from "./errors.ts";
import type { KubernetesError } from "./errors.ts";

// Where the API server is, and how one request authenticates against
// it. Kept apart from the transport in live.ts: this file answers
// "which cluster, whose token", that one answers list-and-watch.

interface Endpoint {
  readonly base: string;
  readonly mode: "in-cluster" | "override";
  // Where the per-connection token comes from, resolved once so no
  // Config read happens while a stream is running.
  readonly tokenFile: string | null;
  readonly staticToken: string;
}

export interface Connected {
  readonly base: string;
  readonly token: string;
}

const IN_CLUSTER_TOKEN_FILE =
  "/var/run/secrets/kubernetes.io/serviceaccount/token";

const withoutTrailingSlash = (url: string): string =>
  url.endsWith("/") ? url.slice(0, -1) : url;

// The API server's address resolves once at startup; the service-account
// token is re-read on every connection because the projected token file
// rotates while the pod lives. The CA trust comes from NODE_EXTRA_CA_CERTS
// in the pod env, so no TLS plumbing lives here.
export const resolveEndpoint = Effect.gen(function* () {
  const configuredFile = yield* Config.String("K8S_TOKEN_FILE").pipe(
    Config.option
  );
  const overrideToken = yield* Config.String("CONSOLE_K8S_TOKEN").pipe(
    Config.option
  );
  const staticToken = overrideToken._tag === "Some" ? overrideToken.value : "";
  const override = yield* Config.String("CONSOLE_K8S_BASE").pipe(Config.option);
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

export const connect = (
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

export const apiRequest = (connected: Connected, path: string) =>
  HttpClientRequest.get(`${connected.base}${path}`).pipe(
    HttpClientRequest.setHeader("accept", "application/json"),
    (request) =>
      connected.token === ""
        ? request
        : HttpClientRequest.bearerToken(connected.token)(request)
  );

// For an answer that outlives the call, such as a watch: a request made through
// `HttpClient.withScope` is aborted as soon as this fails, not whenever the
// garbage collector reaches the unread body.
export const releasedOnFailure = <A, E, R>(opening: Effect.Effect<A, E, R>) =>
  Effect.gen(function* () {
    const own = yield* Scope.fork(yield* Effect.scope);
    return yield* Scope.provide(opening, own).pipe(
      Effect.onError((cause) => Scope.close(own, Exit.failCause(cause)))
    );
  });

export type { Endpoint };
