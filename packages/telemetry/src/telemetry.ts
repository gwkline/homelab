// SP-20: the console's telemetry. One service, one convention, two
// exports. The SDK layer installs OpenTelemetry from Config — the
// OTLP endpoint the cluster's collector answers, the service
// identity every span and log line carries — and no-ops honestly
// when no endpoint is configured, so a dev boot without a cluster
// creates its spans and drops them, never pretending to export. The
// span naming convention lives in spans.ts: every boundary the
// console crosses is named from it, so the trace a request produces
// reads as a story — server span, client spans, one tree.
import * as NodeSdk from "@effect/opentelemetry/NodeSdk";
import { OTLPTraceExporter } from "@opentelemetry/exporter-trace-otlp-http";
import { BatchSpanProcessor } from "@opentelemetry/sdk-trace";
import type { SpanProcessor } from "@opentelemetry/sdk-trace";
import { Config, Effect, Layer } from "effect";

// The console's service identity, on every resource the SDK builds.
export const SERVICE_NAME = "console";

export interface TelemetryConfig {
  // The OTLP endpoint the cluster's collector answers, with no path:
  // the exporters append their signal's own. Absent means no export —
  // spans exist for the in-process story and go nowhere.
  readonly otlpEndpoint: string | null;
}

// The default story: no collector configured, nothing pretended.
const devConfig: TelemetryConfig = { otlpEndpoint: null };

export const configFromEnv: Effect.Effect<TelemetryConfig, Config.ConfigError> =
  Effect.map(
    Config.withDefault(Config.String("OTEL_EXPORTER_OTLP_ENDPOINT"), "none"),
    (endpoint: string) =>
      endpoint === "none" ? devConfig : { otlpEndpoint: endpoint }
  );

// The SDK layer for a configured collector: the console's resource
// identity, the OTLP http exporter batching spans to the endpoint.
// With no endpoint the SDK still installs — the resource identity is
// real, the spans are created and dropped, nothing is pretended.
export const TelemetryLive = Layer.unwrap(
  Effect.map(configFromEnv, (config) =>
    NodeSdk.layer(() => ({
      resource: { serviceName: SERVICE_NAME },
      ...(config.otlpEndpoint === null
        ? {}
        : {
            spanProcessor: new BatchSpanProcessor({
              exporter: new OTLPTraceExporter({
                url: `${config.otlpEndpoint}/v1/traces`,
              }),
            }),
          }),
    }))
  )
);

// The testable story: the SDK with any processor the caller chooses —
// an in-memory exporter's spans in tests, so a request's whole trace
// can be read back and asserted, exporter optional and absent by
// default.
export const telemetryWithProcessor = (
  spanProcessor: SpanProcessor
): Layer.Layer<never> =>
  NodeSdk.layer(() => ({
    resource: { serviceName: SERVICE_NAME },
    spanProcessor,
  }));
