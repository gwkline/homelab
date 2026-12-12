import { Config, Effect, FileSystem } from "effect";
import { HttpClientRequest } from "effect/http";

import { devToolsError } from "./errors.ts";
import type { DevToolsError } from "./errors.ts";

// Where the API server is and how one request authenticates. Kept apart from
// the transport so a test supplies an override without touching live code.
interface Endpoint {
  readonly base: string;
  readonly staticToken: string;
  readonly tokenFile: string | null;
}

export interface Connected {
  readonly base: string;
  readonly token: string;
}

const IN_CLUSTER_TOKEN_FILE =
  "/var/run/secrets/kubernetes.io/serviceaccount/token";

const withoutTrailingSlash = (url: string): string =>
  url.endsWith("/") ? url.slice(0, -1) : url;

// The override is what tests and local runs use; in-cluster the pod's own
// service-account identity is the only credential. The token file is read
// per connection because the projected token rotates while the pod lives.
export const resolveEndpoint = Effect.gen(function* () {
  const override = yield* Config.String("PANEL_K8S_BASE").pipe(Config.option);
  const configuredFile = yield* Config.String("K8S_TOKEN_FILE").pipe(
    Config.option
  );
  const overrideToken = yield* Config.String("PANEL_K8S_TOKEN").pipe(
    Config.option
  );
  const staticToken = overrideToken._tag === "Some" ? overrideToken.value : "";
  if (override._tag === "Some") {
    return {
      base: withoutTrailingSlash(override.value),
      staticToken,
      tokenFile: configuredFile._tag === "Some" ? configuredFile.value : null,
    } satisfies Endpoint;
  }
  const host = yield* Config.String("KUBERNETES_SERVICE_HOST").pipe(
    Config.option
  );
  const port = yield* Config.String("KUBERNETES_SERVICE_PORT").pipe(
    Config.option
  );
  if (host._tag === "None") {
    return yield* devToolsError(
      "config",
      "no kubernetes endpoint: not in-cluster and no override"
    );
  }
  if (port._tag === "None") {
    return yield* devToolsError(
      "config",
      "no kubernetes endpoint: not in-cluster and no override"
    );
  }
  return {
    base: `https://${host.value}:${port.value}`,
    staticToken,
    tokenFile:
      configuredFile._tag === "Some"
        ? configuredFile.value
        : IN_CLUSTER_TOKEN_FILE,
  } satisfies Endpoint;
});

const readToken = (
  fs: FileSystem.FileSystem,
  file: string
): Effect.Effect<string, DevToolsError> =>
  fs.readFileString(file).pipe(
    Effect.mapError(() =>
      devToolsError("config", `cannot read the token file ${file}`)
    ),
    Effect.flatMap((token) => {
      const trimmed = token.trim();
      return trimmed === ""
        ? Effect.fail(
            devToolsError("config", `the token file ${file} is empty`)
          )
        : Effect.succeed(trimmed);
    })
  );

export const connect = (
  endpoint: Endpoint
): Effect.Effect<Connected, DevToolsError, FileSystem.FileSystem> =>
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

export type { Endpoint };
