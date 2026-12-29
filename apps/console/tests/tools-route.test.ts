import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { NodeFileSystem } from "@effect/platform-node";
import { it } from "@effect/vitest";
import { ConfigProvider, Effect, Layer, Schema } from "effect";
import { HttpRouter } from "effect/http";
import { expect, vi } from "vitest";

import {
  makeModelInference,
  ModelInference,
} from "../server/src/model-inference.ts";
import { toolRoutes } from "../server/src/tools-route.ts";

const json = Schema.encodeSync(Schema.fromJsonString(Schema.Unknown));

it.effect(
  "requires a Console credential, validates classifier input and exposes only a prediction",
  () =>
    Effect.gen(function* () {
      const authDir = mkdtempSync(path.join(tmpdir(), "console-tool-auth-"));
      const env = ConfigProvider.fromEnvRecord({ CONSOLE_AUTH_DIR: authDir });
      const prediction = {
        label: "respond",
        latency_ms: 4,
        model_version: "test",
        probabilities: { archive: 0.1, "mark-read": 0.1, respond: 0.8 },
      };
      const send = vi
        .fn<typeof fetch>()
        .mockResolvedValueOnce(Response.json(prediction))
        .mockResolvedValueOnce(new Response("private error", { status: 503 }));
      const inference = makeModelInference(
        {
          classic: { base: "" },
          current: { base: "" },
          email: { base: "https://classifier.example.test" },
        },
        send
      );
      const app = HttpRouter.toWebHandler(
        toolRoutes.pipe(
          HttpRouter.provideRequest(NodeFileSystem.layer),
          Layer.provide(Layer.succeed(ModelInference, inference)),
          Layer.provide(Layer.succeed(ConfigProvider.ConfigProvider, env))
        )
      );
      yield* Effect.addFinalizer(() =>
        Effect.promise(() => app.dispose()).pipe(
          Effect.ensuring(
            Effect.sync(() => rmSync(authDir, { force: true, recursive: true }))
          )
        )
      );
      const endpoint = "/api/tools/classify-email";
      const headers = {
        authorization: "Bearer test-tool-token",
        "content-type": "application/json",
      };
      const request = (route: string, init: RequestInit = {}) =>
        Effect.promise(() =>
          app.handler(new Request(`https://console.example.test${route}`, init))
        );
      const validBody = json({
        body_preview: "Can you reply?",
        sender: "sender@example.test",
        subject: "Hello",
      });
      const post = (body: string) =>
        request(endpoint, { body, headers, method: "POST" });
      expect((yield* request("/api/tools")).status).toBe(403);
      expect((yield* request("/api/tools", { headers })).status).toBe(403);
      expect((yield* post(validBody)).status).toBe(403);
      expect(
        (yield* request(endpoint, { body: validBody, method: "POST" })).status
      ).toBe(403);
      writeFileSync(path.join(authDir, "tokens"), "agent=test-tool-token\n");
      expect(
        (yield* request("/api/tools", {
          headers: { authorization: "Bearer unknown" },
        })).status
      ).toBe(403);
      const manifest = yield* request("/api/tools", { headers });
      expect(manifest.status).toBe(200);
      expect(yield* Effect.promise(() => manifest.json())).toMatchObject({
        tools: [
          {
            endpoint,
            inputSchema: { required: ["body_preview", "sender", "subject"] },
            method: "POST",
            name: "classify_email",
            outputSchema: { type: "object" },
          },
        ],
      });
      expect((yield* post("{}")).status).toBe(400);
      expect((yield* post("{broken")).status).toBe(400);
      expect(send).not.toHaveBeenCalled();
      const response = yield* post(validBody);
      expect(response.status).toBe(200);
      expect(yield* Effect.promise(() => response.json())).toEqual(prediction);
      expect(send).toHaveBeenCalledWith(
        new URL("https://classifier.example.test/predict"),
        expect.objectContaining({
          body: json({
            from: "sender@example.test",
            snippet: "Can you reply?",
            subject: "Hello",
          }),
        })
      );
      const unavailable = yield* post(validBody);
      expect(unavailable.status).toBe(503);
      expect(yield* Effect.promise(() => unavailable.json())).toEqual({
        error: "unreachable",
      });
    })
);
