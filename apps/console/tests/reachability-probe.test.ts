import { it } from "@effect/vitest";
import { reachabilityChecks } from "@homelab/api/reachability";
import type { ProbeResult } from "@homelab/api/reachability";
import { Effect, Layer } from "effect";
import { FetchHttpClient, HttpRouter } from "effect/http";
import { assert } from "vitest";

import { classify, judgeVantage, probe } from "../collector/probe.ts";
import {
  AskModel,
  AskModelFixture,
  makeAskModelRegistry,
} from "../server/src/ask/model.ts";
import { modelHealthRoutes } from "../server/src/ask/rpc.ts";

it("accepts only each route's own answer", () => {
  const environment = JSON.stringify({
    capabilities: {},
    environmentId: "fixture",
    label: "fixture",
    platform: { arch: "x64", os: "linux" },
    serverVersion: "0.0.0",
  });
  assert.equal(classify("t3code-environment", 200, "", environment), "ok");
  assert.equal(
    classify("t3code-environment", 200, "", "{}"),
    "unexpected-response"
  );
  assert.equal(
    classify("t3code-environment", 200, "text/html", "<html>"),
    "html-fallback"
  );
  assert.equal(classify("executor-health", 200, "", '{"status":"ok"}'), "ok");
  assert.equal(classify("executor-health", 302, "", ""), "auth-required");
  assert.equal(classify("executor-health", 503, "", ""), "server-error");
  assert.equal(classify("console-ready", 200, "", "ok machines=3"), "ok");
  assert.equal(
    classify("chat-inference", 503, "", '{"homelab":"healthy","ok":false}'),
    "ok"
  );
  assert.equal(
    classify("chat-discovery", 200, "", '{"homelab":"unreachable"}'),
    "unexpected-response"
  );
});

it("blames the vantage only when nothing at all connects", () => {
  const result = (outcome: ProbeResult["outcome"]): ProbeResult => ({
    checkId: "console-ready",
    latencyMs: 1,
    outcome,
  });
  assert.deepEqual(
    judgeVantage([result("timeout"), result("unreachable")]).map(
      ({ outcome }) => outcome
    ),
    ["vantage-unavailable", "vantage-unavailable"]
  );
  assert.deepEqual(
    judgeVantage([result("ok"), result("unreachable")]).map(
      ({ outcome }) => outcome
    ),
    ["ok", "unreachable"]
  );
});

const transport = (respond: () => Promise<Response>) =>
  FetchHttpClient.layer.pipe(
    Layer.provide(Layer.succeed(FetchHttpClient.Fetch, respond))
  );

it.effect("classifies transport failures without keeping their detail", () =>
  Effect.gen(function* () {
    const [check] = reachabilityChecks;
    assert.ok(check);
    const run = (respond: () => Promise<Response>) =>
      probe(check, "https://console.example.test").pipe(
        Effect.provide(transport(respond))
      );
    const expired = yield* run(() =>
      Promise.reject(
        new TypeError("fetch failed", { cause: { code: "CERT_HAS_EXPIRED" } })
      )
    );
    assert.deepEqual(Object.keys(expired), ["checkId", "latencyMs", "outcome"]);
    assert.equal(expired.outcome, "tls-error");
    const refused = yield* run(() =>
      Promise.reject(
        new TypeError("fetch failed", { cause: { code: "ECONNREFUSED" } })
      )
    );
    assert.equal(refused.outcome, "unreachable");
    const redirected = yield* run(() =>
      Promise.resolve(new Response(null, { status: 302 }))
    );
    assert.equal(redirected.outcome, "auth-required");
  })
);

it.effect("reads both model checks from the real routes", () =>
  Effect.gen(function* () {
    const routes = modelHealthRoutes(AskModelFixture);
    const { handler } = yield* Effect.acquireRelease(
      Effect.sync(() =>
        HttpRouter.toWebHandler(routes, { disableLogger: true })
      ),
      (web) => Effect.promise(() => web.dispose())
    );
    for (const id of ["chat-discovery", "chat-inference"] as const) {
      const check = reachabilityChecks.find((entry) => entry.id === id);
      assert.ok(check);
      const response = yield* Effect.promise(() =>
        handler(new Request(new URL(check.path, "http://localhost")))
      );
      const body = yield* Effect.promise(() => response.text());
      assert.equal(classify(id, response.status, "", body), "ok");
    }
  }).pipe(Effect.scoped)
);

it.effect("discovers models without ever requesting a completion", () =>
  Effect.gen(function* () {
    const methods: string[] = [];
    const registry = yield* makeAskModelRegistry(
      {
        endpoint: "http://models.example.test/v1/chat/completions",
        model: "fixture",
        models: "",
      },
      { endpoint: "", model: "", models: "" },
      (_, options) => {
        methods.push(options?.method ?? "GET");
        return Promise.resolve(Response.json({ data: [{ id: "fixture" }] }));
      }
    );
    const { handler } = yield* Effect.acquireRelease(
      Effect.sync(() =>
        HttpRouter.toWebHandler(
          modelHealthRoutes(Layer.succeed(AskModel, registry)),
          { disableLogger: true }
        )
      ),
      (web) => Effect.promise(() => web.dispose())
    );
    const response = yield* Effect.promise(() =>
      handler(new Request("http://localhost/healthz/models/discovery"))
    );
    const body = yield* Effect.promise(() => response.text());
    assert.equal(classify("chat-discovery", response.status, "", body), "ok");
    assert.deepEqual(methods, ["GET"]);
  }).pipe(Effect.scoped)
);
