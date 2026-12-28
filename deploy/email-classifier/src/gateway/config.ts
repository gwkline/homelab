import { Config, Context, Layer } from "effect";

import type { GpuPeer } from "./gpu.ts";

interface GatewaySettings {
  readonly peer?: GpuPeer;
  readonly workerUrl: string;
}

const defaultWorkerUrl = "http://127.0.0.1:8081";
const settings = Config.all({
  address: Config.String("GPU_CLASSIFIER_ADDRESS").pipe(Config.withDefault("")),
  hostname: Config.String("GPU_CLASSIFIER_HOSTNAME").pipe(
    Config.withDefault("")
  ),
  workerUrl: Config.String("WORKER_URL").pipe(
    Config.withDefault(defaultWorkerUrl)
  ),
}).pipe(
  Config.map(({ address, hostname, workerUrl }): GatewaySettings => ({
    ...(address && hostname ? { peer: { address, hostname } } : {}),
    workerUrl: (workerUrl || defaultWorkerUrl).replace(/\/$/u, ""),
  }))
);

export class GatewayConfig extends Context.Service<
  GatewayConfig,
  GatewaySettings
>()("email-classifier/gateway/Config") {}

export const GatewayConfigLive = Layer.effect(GatewayConfig, settings);

export const GatewayConfigTest = (overrides: Partial<GatewaySettings> = {}) =>
  Layer.succeed(GatewayConfig, { workerUrl: defaultWorkerUrl, ...overrides });
