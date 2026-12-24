import { createServer } from "node:http";

import { NodeHttpServer, NodeRuntime } from "@effect/platform-node";
import { Layer } from "effect";
import { HttpRouter } from "effect/http";

import { gatewayConfig, gatewayRoutes } from "./app.ts";

HttpRouter.serve(gatewayRoutes(gatewayConfig(process.env)), {
  disableLogger: true,
}).pipe(
  Layer.provide(
    NodeHttpServer.layer(createServer, { host: "0.0.0.0", port: 8080 })
  ),
  Layer.launch,
  NodeRuntime.runMain
);
