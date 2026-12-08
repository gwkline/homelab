import { Config, Effect, FileSystem, Layer, Schedule, Stream } from "effect";
import { HttpClient, HttpClientRequest, HttpClientResponse } from "effect/http";

import type { WatchEventJson } from "./decode.ts";
import {
  decodeNodeJson,
  decodePodJson,
  decodeWatchEventJson,
  machineFromNodeJson,
  podFromPodJson,
} from "./decode.ts";
import type { KubernetesError, NodeEvent } from "./errors.ts";
import { kubernetesError } from "./errors.ts";
import { Kubernetes } from "./kubernetes.ts";

const REQUEST_TIMEOUT = "10 seconds";

// The in-cluster endpoint: the API server's address from the pod env, the
// service-account token file, or the explicit override the kind fixture
// and local runs use. The CA trust comes from NODE_EXTRA_CA_CERTS in the
// pod env rather than code, so no TLS plumbing lives here.
const endpointConfig = Effect.all({
  host: Config.String("KUBERNETES_SERVICE_HOST").pipe(Config.option),
  override: Config.String("PANEL_K8S_BASE").pipe(Config.option),
  overrideToken: Config.String("PANEL_K8S_TOKEN").pipe(Config.option),
  port: Config.String("KUBERNETES_SERVICE_PORT").pipe(Config.option),
  tokenFile: Config.String("K8S_TOKEN_FILE").pipe(
    Config.withDefault("/var/run/secrets/kubernetes.io/serviceaccount/token")
  ),
});

const TRAILING_SLASH = /(?<base>\S+)\/$/u;

interface Endpoint {
  readonly base: string;
  readonly token: string;
  readonly verifyTls: boolean;
}

const resolveEndpoint = Effect.gen(function* () {
  const cfg = yield* endpointConfig;
  if (cfg.override._tag === "Some") {
    return {
      base:
        TRAILING_SLASH.exec(cfg.override.value)?.groups?.base ??
        cfg.override.value,
      token: cfg.overrideToken._tag === "Some" ? cfg.overrideToken.value : "",
      verifyTls: false,
    } satisfies Endpoint;
  }
  if (cfg.host._tag === "None" || cfg.port._tag === "None") {
    return yield* Effect.fail(
      kubernetesError(
        "config",
        "no kubernetes endpoint: not in-cluster and no override"
      )
    );
  }
  const fs = yield* FileSystem.FileSystem;
  const token = yield* Effect.orElseSucceed(
    fs.readFileString(cfg.tokenFile),
    () => ""
  );
  return {
    base: `https://${cfg.host.value}:${cfg.port.value}`,
    token: token.trim(),
    verifyTls: true,
  } satisfies Endpoint;
});

const apiRequest = (endpoint: Endpoint, path: string) =>
  HttpClientRequest.get(`${endpoint.base}${path}`).pipe(
    HttpClientRequest.bearerToken(endpoint.token),
    HttpClientRequest.setHeader("accept", "application/json")
  );

interface ListResult {
  readonly items: readonly unknown[];
  readonly resourceVersion: string;
}

const listOnce = (
  client: HttpClient.HttpClient,
  endpoint: Endpoint,
  path: string
): Effect.Effect<ListResult, KubernetesError> =>
  HttpClientResponse.stream(
    apiRequest(endpoint, path).pipe(
      client.execute,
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
      })
    )
  ).pipe(
    Stream.mapError(() =>
      kubernetesError("list", `list stream for ${path} broke`)
    ),
    Stream.decodeText(),
    Stream.runFold(
      () => "",
      (whole, chunk) => whole + chunk
    ),
    Effect.flatMap((body) =>
      Effect.try({
        catch: () =>
          kubernetesError("decode", `malformed JSON listing ${path}`),
        try: () => {
          const parsed: {
            metadata?: { resourceVersion?: string };
            items?: readonly unknown[];
          } = JSON.parse(body);
          return {
            items: parsed.items ?? [],
            resourceVersion: parsed.metadata?.resourceVersion ?? "0",
          } satisfies ListResult;
        },
      })
    )
  );

type EventType = NodeEvent["type"];

const toEvent = <A>(
  decode: (json: unknown) => A,
  json: typeof WatchEventJson.Type
): { readonly type: EventType; readonly value: A } | undefined => {
  if (
    json.type !== "ADDED" &&
    json.type !== "MODIFIED" &&
    json.type !== "DELETED"
  ) {
    return undefined;
  }
  return { type: json.type, value: decode(json.object) };
};

// The long-lived watch connection. A clean server close ends the byte
// stream without an error, which would read as "the resource is complete"
// downstream; the trailing failure turns a close into a retry instead.
const openWatch = <A>(
  client: HttpClient.HttpClient,
  endpoint: Endpoint,
  path: string,
  resourceVersion: string,
  decode: (json: unknown) => A
) =>
  HttpClientResponse.stream(
    apiRequest(
      endpoint,
      `${path}?watch=true&resourceVersion=${resourceVersion}`
    ).pipe(
      client.execute,
      Effect.mapError(() =>
        kubernetesError("watch", `watch connection for ${path} failed`)
      )
    )
  ).pipe(
    Stream.mapError(() =>
      kubernetesError("watch", `watch stream for ${path} broke`)
    ),
    Stream.decodeText(),
    Stream.splitLines,
    Stream.filter((line) => line.trim() !== ""),
    Stream.mapEffect((line) =>
      Effect.try({
        catch: () =>
          kubernetesError("decode", `malformed watch event for ${path}`),
        try: () => toEvent(decode, decodeWatchEventJson(JSON.parse(line))),
      })
    ),
    Stream.filter((event) => event !== undefined),
    Stream.concat(
      Stream.fail(kubernetesError("watch", `watch stream for ${path} closed`))
    )
  );

// One resource, as one stream: a fresh snapshot on every (re)connect, then
// the live events. Retries back off from one second to thirty and never
// give up; the fold downstream is idempotent, so re-delivered snapshots
// after a reconnect never lie.
const watchResource = <A>(
  client: HttpClient.HttpClient,
  endpoint: Endpoint,
  path: string,
  decode: (json: unknown) => A
): Stream.Stream<
  { readonly type: EventType; readonly value: A },
  KubernetesError
> =>
  Stream.unwrap(
    Effect.map(listOnce(client, endpoint, path), (listed) =>
      Stream.concat(
        Stream.fromIterable(
          listed.items.map((item) => ({
            type: "ADDED" as const,
            value: decode(item),
          }))
        ),
        openWatch(client, endpoint, path, listed.resourceVersion, decode)
      )
    )
  ).pipe(
    Stream.retry(
      Schedule.min([
        Schedule.exponential("1 second"),
        Schedule.spaced("30 seconds"),
      ])
    )
  );

export const KubernetesLive = Layer.effect(
  Kubernetes,
  Effect.gen(function* () {
    const client = yield* HttpClient.HttpClient;
    const endpoint = yield* resolveEndpoint;
    return Kubernetes.of({
      watchNodes: watchResource(client, endpoint, "/api/v1/nodes", (json) =>
        machineFromNodeJson(decodeNodeJson(json))
      ),
      watchPods: watchResource(client, endpoint, "/api/v1/pods", (json) =>
        podFromPodJson(decodePodJson(json))
      ),
    });
  })
);
