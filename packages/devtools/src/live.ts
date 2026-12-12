import { Config, Duration, Effect, Layer, Result, Schema } from "effect";
import { HttpClient, HttpClientResponse } from "effect/http";

import { DEV_TOOLS } from "./catalogue.ts";
import { decodeIngressHostname, decodePods, decodeService } from "./decode.ts";
import { DevTools } from "./devtools.ts";
import { apiRequest, connect, resolveEndpoint } from "./endpoint.ts";
import type { Connected } from "./endpoint.ts";
import { devToolsError } from "./errors.ts";
import type { DevToolsError } from "./errors.ts";
import { evaluateTools } from "./evaluate.ts";
import { probeHealth } from "./probe.ts";
import { probeUrlFor } from "./source.ts";
import type { DevToolsSource } from "./source.ts";

const PROBE_TIMEOUT_MS = 2000;
const PANEL_INGRESS =
  "/apis/networking.k8s.io/v1/namespaces/agents/ingresses/panel";

// Every response is checked: a missing object is its own kind so the
// evaluator can call the tool unconfigured, while a refusal or server error
// is surfaced rather than mistaken for an empty answer.
const checkedStatus = (
  response: HttpClientResponse.HttpClientResponse,
  path: string
): Effect.Effect<HttpClientResponse.HttpClientResponse, DevToolsError> => {
  const { status } = response;
  if (status === 404) {
    return Effect.fail(
      devToolsError("not-found", `the API server has no ${path}`, status)
    );
  }
  if (status < 200 || status >= 300) {
    return Effect.fail(
      devToolsError(
        "http",
        `the API server answered ${status} for ${path}`,
        status
      )
    );
  }
  return Effect.succeed(response);
};

// The body is decoded with the schema the caller's decoder owns, so this
// function only owns the transport, status and JSON shape.
const getJson = <A>(
  client: HttpClient.HttpClient,
  connected: Connected,
  path: string,
  decode: (json: unknown) => Effect.Effect<A, DevToolsError>
): Effect.Effect<A, DevToolsError> =>
  apiRequest(connected, path).pipe(
    client.execute,
    Effect.mapError(() =>
      devToolsError("network", `cannot reach the API server for ${path}`)
    ),
    Effect.timeoutOption(Duration.millis(10_000)),
    Effect.flatMap((result) => {
      if (result._tag === "None") {
        return Effect.fail(
          devToolsError("network", `timed out requesting ${path}`)
        );
      }
      return Effect.succeed(result.value);
    }),
    Effect.flatMap((response) => checkedStatus(response, path)),
    Effect.flatMap((response) =>
      HttpClientResponse.schemaBodyJson(Schema.Unknown)(response).pipe(
        Effect.mapError(() =>
          devToolsError("decode", `malformed JSON from ${path}`)
        ),
        Effect.flatMap(decode)
      )
    )
  );

// Tailnet DNS suffix: PANEL_TAILNET_NAME, else derived from the panel's own
// Tailscale Ingress hostname (panel.<tailnet>.ts.net). An ingress that is not
// assigned yet is not an error; the tools simply stay unconfigured.
const discoverTailnet = (
  configured: string | null,
  ingress: Effect.Effect<string | null, DevToolsError>
): Effect.Effect<string | null> =>
  Effect.gen(function* () {
    if (configured !== null) {
      return configured;
    }
    const assigned = yield* Effect.result(ingress);
    if (Result.isFailure(assigned)) {
      return null;
    }
    if (assigned.success === null) {
      return null;
    }
    const suffix = assigned.success.split(".").slice(1).join(".");
    if (suffix !== "" && suffix !== "<tailnet>") {
      return suffix;
    }
    return null;
  });

const makeSource = (
  client: HttpClient.HttpClient,
  connected: Connected
): DevToolsSource => ({
  getService: (name, namespace) =>
    getJson(
      client,
      connected,
      `/api/v1/namespaces/${encodeURIComponent(namespace)}/services/${encodeURIComponent(name)}`,
      decodeService
    ),
  listPods: getJson(client, connected, "/api/v1/pods", decodePods),
  probe: (probe) => probeHealth(client, probeUrlFor(probe), PROBE_TIMEOUT_MS),
});

// The live layer. The endpoint resolves once; every snapshot re-reads the
// Ingress, the Services, the pod list and the probe endpoints, so a card
// reflects the cluster now rather than at startup.
export const DevToolsLive = Layer.effect(
  DevTools,
  Effect.gen(function* () {
    const client = yield* HttpClient.HttpClient;
    const endpoint = yield* resolveEndpoint;
    const connected = yield* connect(endpoint);
    const configuredTailnet = yield* Config.String("PANEL_TAILNET_NAME").pipe(
      Config.option,
      Effect.map((option) => {
        if (option._tag === "None") {
          return null;
        }
        const name = option.value.trim();
        return name === "" || name === "<tailnet>" ? null : name;
      }),
      Effect.mapError(() =>
        devToolsError("config", "cannot read PANEL_TAILNET_NAME")
      )
    );
    const ingress = getJson(
      client,
      connected,
      PANEL_INGRESS,
      decodeIngressHostname
    );
    const source = makeSource(client, connected);
    const snapshot = Effect.gen(function* () {
      const tailnet = yield* discoverTailnet(configuredTailnet, ingress);
      const tools = yield* evaluateTools(DEV_TOOLS, source, tailnet);
      return {
        tailnet: { configured: tailnet !== null, name: tailnet },
        tools,
      };
    });
    return DevTools.of({ snapshot });
  })
);
