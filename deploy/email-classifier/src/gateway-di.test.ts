// @effect-diagnostics asyncFunction:off
import { Effect, Layer } from "effect";
import {
  HttpClient,
  HttpClientResponse,
  HttpRouter,
  HttpServer,
} from "effect/http";
import { expect, it } from "vitest";

import { gatewayRoutes } from "./gateway/app.ts";
import { GatewayConfigTest } from "./gateway/config.ts";
import { GpuClassifier } from "./gateway/gpu.ts";

it("routes neural predictions through the injected worker and GPU services", async () => {
  const workerUrl = "http://worker.test";
  const peer = { address: "100.100.100.100", hostname: "gpu.example.invalid" };
  const version = "injected-version";
  const email = { from: "test@example.com", snippet: "", subject: "" };
  const probabilities = { archive: 1, "mark-read": 0, respond: 0 };
  const requests: string[] = [];
  const predictions: unknown[] = [];
  const worker = HttpClient.make((request) =>
    Effect.sync(() => {
      requests.push(request.url);
      return HttpClientResponse.fromWeb(
        request,
        Response.json({ model_version: version, neural: true, ok: true })
      );
    })
  );
  const { handler, dispose } = HttpRouter.toWebHandler(
    gatewayRoutes.pipe(
      Layer.provide([
        GatewayConfigTest({ peer, workerUrl }),
        Layer.succeed(GpuClassifier, {
          predict: (configured, body, model) =>
            Effect.sync(() => {
              predictions.push({
                body,
                model,
                peer: configured,
              });
              return {
                device: "cuda:0",
                label: "archive",
                model_version: version,
                probabilities,
              };
            }),
        }),
        Layer.succeed(HttpClient.HttpClient, worker),
        HttpServer.layerServices,
      ])
    )
  );

  try {
    const response = await handler(
      new Request("http://localhost/predict", {
        body: JSON.stringify(email),
        headers: { "content-type": "application/json" },
        method: "POST",
      })
    );
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      inference_device: "cuda:0",
      label: "archive",
      latency_ms: expect.any(Number),
      model_version: version,
      probabilities,
    });
    expect(requests).toEqual([`${workerUrl}/readyz`]);
    expect(predictions).toEqual([
      { body: JSON.stringify(email), model: version, peer },
    ]);
  } finally {
    await dispose();
  }
});
