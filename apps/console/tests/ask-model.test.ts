import { it } from "@effect/vitest";
import { Effect, Fiber, Redacted, Schema } from "effect";
import { TestClock } from "effect/testing";
import { assert, expect, vi } from "vitest";

import { makeAskModel } from "../server/src/ask/model-request.ts";
import { makeAskModelRegistry } from "../server/src/ask/model.ts";

const current = {
  coverage: ["Metrics: no readings"],
  evidence: [{ id: "doc-1", label: "Runbook", summary: "Read the runbook." }],
  proposals: [],
  question: "Where are the docs?",
};
const user = { role: "user", text: "Can you help me?" } as const;
const assistant = { role: "assistant", text: "Sure!" } as const;
const input = { ...current, history: [user, assistant] };

const endpoint = "https://chat.test/v1/chat/completions";
const macEndpoint = "https://mac.test/api/v1/chat/completions";
const encode = Schema.encodeEffect(Schema.fromJsonString(Schema.Unknown));

it.effect(
  "sends bounded Console evidence to the configured chat endpoint",
  () =>
    Effect.gen(function* () {
      const reply = {
        answer: "See the runbook.",
        citations: ["doc-1"],
        proposal: null,
      };
      const content = yield* encode(reply);
      const fetcher = vi.fn<typeof fetch>().mockResolvedValue(
        Response.json({
          choices: [{ message: { content } }],
        })
      );
      const model = makeAskModel(
        endpoint,
        "fixture-model",
        Redacted.make("test-key"),
        fetcher
      );
      assert(model);
      const result = yield* model(input);
      expect(result).toEqual({ reply, steps: [] });
      const [call] = fetcher.mock.calls;
      expect(call?.[0].toString()).toBe(endpoint);
      expect(call?.[1]).toMatchObject({ method: "POST", redirect: "error" });
      expect(new Headers(call?.[1]?.headers).get("authorization")).toBe(
        "Bearer test-key"
      );
      const body = yield* Schema.decodeUnknownEffect(
        Schema.fromJsonString(Schema.Unknown)
      )(call?.[1]?.body);
      expect(body).toMatchObject({
        messages: [
          { role: "system" },
          ...input.history.map(({ role, text }) => ({ content: text, role })),
          { content: yield* encode(current), role: "user" },
        ],
        model: "fixture-model",
        stream: false,
      });
    })
);
it.effect(
  "routes default, configured and discovered models to their own backends",
  () =>
    Effect.gen(function* () {
      const reply = {
        answer: "See the runbook.",
        citations: ["doc-1"],
        proposal: null,
      };
      const content = yield* encode(reply);
      const fetcher = vi.fn<typeof fetch>().mockImplementation((url, init) =>
        Promise.resolve(
          init?.method === "POST"
            ? Response.json({ choices: [{ message: { content } }] })
            : Response.json({
                data: (url.toString().includes("mac.test")
                  ? ["new-mac"]
                  : ["new-local", "extra-local"]
                ).map((id) => ({ id })),
              })
        )
      );
      const registry = yield* makeAskModelRegistry(
        {
          apiKey: Redacted.make("local-key"),
          endpoint,
          model: "default-local",
          models: "extra-local, extra-local, ",
        },
        {
          apiKey: Redacted.make("mac-key"),
          endpoint: macEndpoint,
          model: "default-mac",
        },
        fetcher
      );
      expect(yield* registry.listModels()).toEqual({
        homelabHealth: "healthy",
        homelabStatus: "listed",
        macHealth: "healthy",
        macStatus: "listed",
        macConfigured: true,
        macOnline: true,
        models: [
          {
            id: "default-local",
            label: "default-local · Homelab",
            source: "homelab",
          },
          {
            id: "extra-local",
            label: "extra-local · Homelab",
            source: "homelab",
          },
          { id: "new-local", label: "new-local · Homelab", source: "homelab" },
          { id: "default-mac", label: "default-mac · Mac MLX", source: "mac" },
          { id: "new-mac", label: "new-mac · Mac MLX", source: "mac" },
        ],
      });
      const callsAfterListing = fetcher.mock.calls.length;
      expect(yield* registry.ask(input)).toMatchObject({
        model: "default-local",
        reply,
        source: "homelab",
      });
      expect(
        yield* registry.ask(input, { model: "extra-local", source: "homelab" })
      ).toMatchObject({
        model: "extra-local",
        reply,
        source: "homelab",
      });
      expect(
        yield* registry.ask(input, { model: "new-mac", source: "mac" })
      ).toMatchObject({
        model: "new-mac",
        reply,
        source: "mac",
      });
      expect(
        yield* registry.ask(input, { model: "new-local", source: "mac" })
      ).toBeNull();
      const posts = fetcher.mock.calls
        .slice(callsAfterListing)
        .filter(([, options]) => options?.method === "POST");
      expect(posts.map(([url]) => url.toString())).toEqual([
        endpoint,
        endpoint,
        macEndpoint,
      ]);
      const postedModels = yield* Effect.forEach(posts, ([, options]) =>
        Schema.decodeUnknownEffect(
          Schema.fromJsonString(Schema.Struct({ model: Schema.String }))
        )(options?.body)
      );
      expect(postedModels.map(({ model }) => model)).toEqual([
        "default-local",
        "extra-local",
        "new-mac",
      ]);
      const probes = fetcher.mock.calls.filter(
        ([, options]) => options?.method !== "POST"
      );
      expect(
        probes.map(([url, options]) => [
          url.toString(),
          new Headers(options?.headers).get("authorization"),
        ])
      ).toEqual([
        ["https://chat.test/v1/models", "Bearer local-key"],
        ["https://mac.test/api/v1/models", "Bearer mac-key"],
        ["https://mac.test/api/v1/models", "Bearer mac-key"],
        ["https://mac.test/api/v1/models", "Bearer mac-key"],
      ]);
    })
);
it.effect(
  "retains configured models on timeout and unsupported discovery, and falls back on an empty successful list",
  () =>
    Effect.gen(function* () {
      const started = Promise.withResolvers<AbortSignal>();
      const stalled = Promise.withResolvers<Response>();
      const discover = vi
        .fn<typeof fetch>()
        .mockImplementationOnce(() =>
          Promise.resolve(new Response(null, { status: 404 }))
        )
        .mockImplementationOnce((_, options) => {
          assert(options?.signal);
          const { signal } = options;
          signal.addEventListener(
            "abort",
            () => stalled.reject(signal.reason),
            { once: true }
          );
          started.resolve(signal);
          return stalled.promise;
        })
        .mockImplementation(() => Promise.resolve(Response.json({ data: [] })));
      const choices = [{ message: { content: "pong" } }];
      const fetcher: typeof fetch = (url, options) =>
        options?.method === "POST"
          ? Promise.resolve(Response.json({ choices }))
          : discover(url, options);
      const registry = yield* makeAskModelRegistry(
        { endpoint, model: "local", models: " other-local, local " },
        { endpoint: macEndpoint, model: "mac" },
        fetcher
      );
      const listing = yield* Effect.forkChild(registry.listModels());
      const signal = yield* Effect.promise(() => started.promise);
      yield* TestClock.adjust("1500 millis");
      const offline = yield* Fiber.join(listing);
      expect(signal.aborted).toBe(true);
      const local = [
        { id: "local", label: "local · Homelab", source: "homelab" },
        {
          id: "other-local",
          label: "other-local · Homelab",
          source: "homelab",
        },
      ];
      expect(offline).toEqual({
        homelabHealth: "healthy",
        homelabStatus: "unsupported",
        macHealth: "healthy",
        macStatus: "unreachable",
        macConfigured: true,
        macOnline: false,
        models: [
          ...local,
          { id: "mac", label: "mac · Mac MLX", source: "mac" },
        ],
      });
      expect(yield* registry.listModels()).toEqual({
        homelabHealth: "healthy",
        homelabStatus: "listed",
        macHealth: "healthy",
        macStatus: "listed",
        macConfigured: true,
        macOnline: true,
        models: [
          ...local,
          { id: "mac", label: "mac · Mac MLX", source: "mac" },
        ],
      });
    })
);
it.effect("rejects malformed replies and invalid configuration", () =>
  Effect.gen(function* () {
    const fetcher = vi
      .fn<typeof fetch>()
      .mockResolvedValue(
        Response.json({ choices: [{ message: { content: "not JSON" } }] })
      );
    expect(makeAskModel("file:///tmp/model", "fixture-model")).toBeNull();
    expect(makeAskModel(endpoint, "")).toBeNull();
    const model = makeAskModel(endpoint, "fixture-model", undefined, fetcher);
    assert(model);
    const result = yield* model(input);
    expect(result).toBeNull();
  })
);

it.effect(
  "aborts the upstream response body when the model times out after headers",
  () =>
    Effect.gen(function* () {
      const reading = Promise.withResolvers<AbortSignal>();
      const fetcher: typeof fetch = (_, options) => {
        const signal = options?.signal;
        assert(signal);
        const response = new Response();
        const body = Promise.withResolvers<string>();
        signal.addEventListener("abort", () => body.reject(signal.reason), {
          once: true,
        });
        vi.spyOn(response, "text").mockImplementation(() => {
          reading.resolve(signal);
          return body.promise;
        });
        return Promise.resolve(response);
      };
      const model = makeAskModel(endpoint, "fixture-model", undefined, fetcher);
      assert(model);
      const request = yield* Effect.forkChild(model(input));
      const signal = yield* Effect.promise(() => reading.promise);
      expect(signal.aborted).toBe(false);
      yield* TestClock.adjust("25 seconds");
      expect(yield* Fiber.join(request)).toBeNull();
      expect(signal.aborted).toBe(true);
    })
);
