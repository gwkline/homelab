import { it } from "@effect/vitest";
import { ConfigProvider, Effect, Fiber, Layer } from "effect";
import { HttpRouter } from "effect/http";
import { TestClock } from "effect/testing";
import { expect, vi } from "vitest";

import {
  AskModel,
  AskModelFixture,
  AskModelLive,
  makeAskModelRegistry,
} from "../server/src/ask/model.ts";
import { modelHealthRoutes } from "../server/src/ask/rpc.ts";

const configured = {
  endpoint: "https://fixture.test/v1/chat/completions",
  model: "fixture",
};
const unconfigured = { endpoint: "", model: "" };
const completion = () =>
  Response.json({ choices: [{ message: { content: "pong" } }] });
it.effect(
  "unsupported model discovery does not hide healthy inference or the configured model",
  () =>
    Effect.gen(function* () {
      const fetcher = vi.fn<typeof fetch>().mockImplementation((_, options) => {
        if (options?.method === "POST") {
          return Promise.resolve(
            Response.json({
              choices: [
                {
                  message: {
                    content: JSON.stringify({
                      answer: "ok",
                      citations: [],
                      proposal: null,
                    }),
                  },
                },
              ],
            })
          );
        }
        return Promise.resolve(new Response(null, { status: 404 }));
      });
      const registry = yield* makeAskModelRegistry(
        configured,
        unconfigured,
        fetcher
      );
      const list = yield* registry.listModels();
      expect(list.homelabHealth).toBe("healthy");
      expect(list.homelabStatus).toBe("unsupported");
      expect(list.models.map((m) => m.id)).toEqual(["fixture"]);
      const result = yield* registry.ask({
        coverage: [],
        evidence: [],
        history: [],
        proposals: [],
        question: "hello",
      });
      expect(result?.reply.answer).toBe("ok");
      expect(
        fetcher.mock.calls.filter(([, options]) => options?.method === "POST")
      ).toHaveLength(2);
    })
);
it.effect.each([
  [null, "unreachable"],
  [401, "rejected"],
  [403, "rejected"],
  [404, "error"],
  [503, "error"],
] as const)(
  "classifies inference response %s as %s despite successful discovery",
  ([code, status]) =>
    Effect.gen(function* () {
      const fetcher = vi.fn<typeof fetch>().mockImplementation((_, options) => {
        if (options?.method === "POST") {
          return code === null
            ? Promise.reject(new TypeError("network failed"))
            : Promise.resolve(new Response(null, { status: code }));
        }
        return Promise.resolve(Response.json({ data: [{ id: "discovered" }] }));
      });
      const registry = yield* makeAskModelRegistry(
        configured,
        unconfigured,
        fetcher
      );
      expect(yield* registry.health()).toEqual({
        homelab: status,
        mac: "unconfigured",
        ok: false,
      });
      const result = yield* registry.listModels();
      expect(result.homelabHealth).toBe(status);
      expect(result.homelabStatus).toBe("listed");
      expect(result.models.map((model) => model.id)).toEqual([
        "fixture",
        "discovered",
      ]);
    })
);

it.effect(
  "starts the health check when the live layer starts and reuses its result",
  () =>
    Effect.gen(function* () {
      const started = Promise.withResolvers<null>();
      const fetcher = vi.fn<typeof fetch>().mockImplementation(() => {
        started.resolve(null);
        return Promise.resolve(completion());
      });
      const env = ConfigProvider.fromEnvRecord({
        CONSOLE_ASK_MODEL: configured.model,
        CONSOLE_ASK_MODEL_URL: configured.endpoint,
        CONSOLE_ASK_MODEL_API_KEY: "fixture-key",
      });
      yield* Effect.acquireUseRelease(
        Effect.sync(() => vi.stubGlobal("fetch", fetcher)),
        () =>
          Effect.gen(function* () {
            const services = yield* Layer.build(
              AskModelLive.pipe(
                Layer.provide(Layer.succeed(ConfigProvider.ConfigProvider, env))
              )
            );
            yield* Effect.promise(() => started.promise);
            const registry = yield* AskModel.pipe(
              Effect.provideContext(services)
            );
            expect(yield* registry.health()).toEqual({
              homelab: "healthy",
              mac: "unconfigured",
              ok: true,
            });
            expect(fetcher).toHaveBeenCalledTimes(1);
            const [url, options] = fetcher.mock.calls[0] ?? [];
            expect(url?.toString()).toBe(configured.endpoint);
            expect(options?.method).toBe("POST");
            expect(new Headers(options?.headers).get("authorization")).toBe(
              "Bearer fixture-key"
            );
            const body = yield* Effect.promise(() =>
              new Response(options?.body).json()
            );
            expect(body).toEqual({
              max_tokens: 1,
              messages: [{ content: "ping", role: "user" }],
              model: configured.model,
            });
          }).pipe(Effect.scoped),
        () => Effect.sync(() => vi.unstubAllGlobals())
      );
    })
);

it.effect(
  "shares pending health checks, aborts on timeout and refreshes expired results",
  () =>
    Effect.gen(function* () {
      const started = Promise.withResolvers<AbortSignal>();
      const fetcher = vi
        .fn<typeof fetch>()
        .mockImplementationOnce((_, options) => {
          const signal = options?.signal;
          if (!signal) {
            return Promise.reject(new Error("expected an abort signal"));
          }
          started.resolve(signal);
          return new Promise((_resolve, reject) =>
            signal.addEventListener(
              "abort",
              () => reject(new Error("aborted")),
              {
                once: true,
              }
            )
          );
        })
        .mockImplementation(() => Promise.resolve(completion()));
      const registry = yield* makeAskModelRegistry(
        unconfigured,
        configured,
        fetcher
      );
      const pending = yield* Effect.forkChild(
        Effect.all([registry.health(), registry.health()], { concurrency: 2 })
      );
      const signal = yield* Effect.promise(() => started.promise);
      yield* TestClock.adjust("5 seconds");
      const down = { homelab: "unconfigured", mac: "unreachable", ok: false };
      expect(yield* Fiber.join(pending)).toEqual([down, down]);
      expect(signal.aborted).toBe(true);
      expect(yield* registry.health()).toEqual(down);
      expect(fetcher).toHaveBeenCalledTimes(1);
      yield* TestClock.adjust("31 seconds");
      expect(yield* registry.health()).toEqual({
        homelab: "unconfigured",
        mac: "healthy",
        ok: true,
      });
      expect(fetcher).toHaveBeenCalledTimes(2);
    })
);

it.effect("has no models or route without configured backends", () =>
  Effect.gen(function* () {
    const fetcher = vi.fn<typeof fetch>();
    const registry = yield* makeAskModelRegistry(
      { endpoint: "https://chat.test/v1/chat/completions", model: " " },
      { endpoint: "file:///tmp/mac", model: "mac" },
      fetcher
    );
    expect(registry.configured).toBe(false);
    expect(yield* registry.health()).toEqual({
      homelab: "unconfigured",
      mac: "unconfigured",
      ok: true,
    });
    expect(yield* registry.listModels()).toEqual({
      homelabHealth: "unconfigured",
      homelabStatus: "unconfigured",
      macHealth: "unconfigured",
      macStatus: "unconfigured",
      macConfigured: false,
      macOnline: false,
      models: [],
    });
    expect(
      yield* registry.ask({
        coverage: [],
        evidence: [],
        history: [],
        proposals: [],
        question: "hello",
      })
    ).toBeNull();
    expect(fetcher).not.toHaveBeenCalled();
  })
);
it.effect.each([true, false])(
  "model health route sets status for ok=%s",
  (ok) =>
    Effect.gen(function* () {
      const down = Layer.effect(
        AskModel,
        makeAskModelRegistry(configured, unconfigured, () =>
          Promise.resolve(new Response(null, { status: 401 }))
        )
      );
      const routes = modelHealthRoutes(ok ? AskModelFixture : down);
      const { handler } = yield* Effect.acquireRelease(
        Effect.sync(() =>
          HttpRouter.toWebHandler(routes, { disableLogger: true })
        ),
        ({ dispose }) => Effect.promise(dispose)
      );
      const response = yield* Effect.promise(() =>
        handler(new Request("http://localhost/healthz/models"))
      );
      expect(response.status).toBe(ok ? 200 : 503);
      expect(yield* Effect.promise(() => response.json())).toEqual({
        homelab: ok ? "healthy" : "rejected",
        mac: ok ? "healthy" : "unconfigured",
        ok,
      });
    }).pipe(Effect.scoped)
);
it.effect.each([
  ["204", "invalid", new Response(null, { status: 204 })],
  ["empty body", "invalid", new Response("")],
  ["malformed JSON", "invalid", new Response("<html>Not a model</html>")],
  ["empty choices", "invalid", { choices: [] }],
  ["missing message", "invalid", { choices: [{}] }],
  ["null message", "invalid", { choices: [{ message: null }] }],
  ["array message", "invalid", { choices: [{ message: [] }] }],
  ["missing content", "healthy", { choices: [{ message: {} }] }],
  ["empty content", "healthy", { choices: [{ message: { content: "" } }] }],
  [
    "reasoning",
    "healthy",
    { choices: [{ message: { content: null, reasoning_content: "Hi" } }] },
  ],
] as const)("reports %s inference responses as %s", ([, health, body]) =>
  Effect.gen(function* () {
    const registry = yield* makeAskModelRegistry(configured, unconfigured, () =>
      Promise.resolve(
        body instanceof Response ? body.clone() : Response.json(body)
      )
    );
    expect(yield* registry.health()).toEqual({
      homelab: health,
      mac: "unconfigured",
      ok: health === "healthy",
    });
  })
);
