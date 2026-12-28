import { createServer } from "node:http";

import { NodeHttpServer, NodeRuntime } from "@effect/platform-node";
import { Layer } from "effect";
import { FetchHttpClient, HttpRouter } from "effect/http";

import { gatewayRoutes } from "./app.ts";
import { GatewayConfigLive } from "./config.ts";
import { GpuClassifierLive } from "./gpu.ts";

HttpRouter.serve(gatewayRoutes, {
  disableLogger: true,
}).pipe(
  Layer.provide([
    GatewayConfigLive,
    GpuClassifierLive,
    FetchHttpClient.layer.pipe(
      Layer.provide(
        Layer.succeed(FetchHttpClient.RequestInit, { redirect: "error" })
      )
    ),
    NodeHttpServer.layer(createServer, { host: "0.0.0.0", port: 8080 }),
  ]),
  Layer.launch,
  NodeRuntime.runMain
);
