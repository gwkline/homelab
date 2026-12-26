import { it } from "@effect/vitest";
import { Effect } from "effect";
import { expect, vi } from "vitest";

import { makeAskModelRegistry } from "../server/src/ask/model.ts";

it.effect(
  "unsupported model discovery is unknown, not an inference failure",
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
      const registry = makeAskModelRegistry(
        {
          endpoint: "https://fixture.test/v1/chat/completions",
          model: "fixture",
        },
        { endpoint: "", model: "" },
        fetcher
      );
      const list = yield* registry.listModels();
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
      ).toHaveLength(1);
    })
);
it.effect(
  "reports why the homelab model-list probe failed without discarding the configured model",
  () =>
    Effect.gen(function* () {
      const fetcher = vi
        .fn<typeof fetch>()
        .mockRejectedValueOnce(new TypeError("network failed"))
        .mockResolvedValueOnce(new Response(null, { status: 401 }))
        .mockResolvedValueOnce(new Response(null, { status: 404 }))
        .mockResolvedValueOnce(new Response(null, { status: 503 }))
        .mockResolvedValueOnce(new Response("not-json", { status: 200 }))
        .mockResolvedValueOnce(Response.json({ data: [] }));
      const registry = makeAskModelRegistry(
        { endpoint: "https://chat.test/v1/chat/completions", model: "local" },
        { endpoint: "", model: "" },
        fetcher
      );
      for (const status of [
        "unreachable",
        "rejected",
        "unsupported",
        "error",
        "invalid",
        "listed",
      ] as const) {
        const result = yield* registry.listModels();
        expect(result.homelabStatus).toBe(status);
        // A failed /models probe doesn't prove that /chat/completions is down.
        expect(result.models.map((model) => model.id)).toEqual(["local"]);
      }
    })
);

it.effect("has no models or route without configured backends", () =>
  Effect.gen(function* () {
    const fetcher = vi.fn<typeof fetch>();
    const registry = makeAskModelRegistry(
      { endpoint: "https://chat.test/v1/chat/completions", model: " " },
      { endpoint: "file:///tmp/mac", model: "mac" },
      fetcher
    );
    expect(registry.configured).toBe(false);
    expect(yield* registry.listModels()).toEqual({
      homelabStatus: "unconfigured",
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
