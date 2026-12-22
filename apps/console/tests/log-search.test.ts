import { it } from "@effect/vitest";
import { LogSearchInput } from "@homelab/api/log-search";
import { Effect, Schema } from "effect";
import { describe, expect } from "vitest";

import { makeLogSearch } from "../server/src/logs/log-search.ts";

const base = "http://loki.example.test:3100";
const blank = { namespace: "" as const, query: "", service: "" };

const result = (streams: readonly unknown[]) =>
  Response.json({
    data: { result: streams, resultType: "streams" },
    status: "success",
  });

const stream = (
  namespace: string,
  values: readonly (readonly [string, string])[],
  workload = "console"
) => ({
  stream: { container: "web", namespace, pod: "pod-1", workload },
  values,
});

describe("Log search", () => {
  it.effect(
    "queries a bounded hour and treats input as literal LogQL strings",
    () =>
      Effect.gen(function* () {
        const service = 'console" , namespace=~".+';
        const query = '"} |= `extra` \\';
        const search = makeLogSearch(base, (target, init) => {
          expect(target).toBeInstanceOf(URL);
          const url = new URL(String(target));
          expect(url.origin).toBe(base);
          expect(url.pathname).toBe("/loki/api/v1/query_range");
          expect(url.searchParams.get("query")).toBe(
            `{namespace="agents"} | workload=${JSON.stringify(service)} or (workload="" and container=${JSON.stringify(service)}) |= ${JSON.stringify(query)}`
          );
          expect(url.searchParams.get("limit")).toBe("100");
          expect(url.searchParams.get("direction")).toBe("backward");
          expect(
            BigInt(url.searchParams.get("end") ?? "") -
              BigInt(url.searchParams.get("start") ?? "")
          ).toBe(3_600_000_000_000n);
          expect(init?.redirect).toBe("error");
          return Promise.resolve(result([]));
        });
        expect(yield* search({ namespace: "agents", query, service })).toEqual({
          _tag: "available",
          entries: [],
        });
      })
  );

  it.effect("finds services by container when Alloy omits workload", () =>
    Effect.gen(function* () {
      const service = "knowledge-retrieval";
      const search = makeLogSearch(base, (target) => {
        expect(new URL(String(target)).searchParams.get("query")).toBe(
          '{namespace=~"agents|sandbox"} | workload="knowledge-retrieval" or (workload="" and container="knowledge-retrieval")'
        );
        return Promise.resolve(
          result([
            {
              stream: { container: service, namespace: "agents" },
              values: [["2", "retrieval ready"]],
            },
            {
              stream: {
                container: service,
                namespace: "agents",
                workload: "other-workload",
              },
              values: [["1", "not the requested service"]],
            },
          ])
        );
      });
      expect(yield* search({ ...blank, service })).toEqual({
        _tag: "available",
        entries: [
          expect.objectContaining({ line: "retrieval ready", service }),
        ],
      });
    })
  );

  it.effect(
    "restricts default results to authorized namespaces, merges streams newest first and redacts lines",
    () =>
      Effect.gen(function* () {
        const search = makeLogSearch(base, (target) => {
          expect(new URL(String(target)).searchParams.get("query")).toBe(
            '{namespace=~"agents|sandbox"}'
          );
          return Promise.resolve(
            result([
              stream("agents", [
                ["1700000000000000005", "worker ready"],
                ["1700000000000000001", "older"],
              ]),
              stream("sandbox", [
                ["1700000000000000007", "password: synthetic-credential"],
              ]),
              stream("photos", [["1700000000000000010", "private"]]),
              stream("default", [["1700000000000000020", "not in scope"]]),
            ])
          );
        });
        expect(yield* search(blank)).toEqual({
          _tag: "available",
          entries: [
            {
              at: "1700000000000000007",
              container: "web",
              line: "[sensitive content redacted]",
              namespace: "sandbox",
              pod: "pod-1",
              service: "console",
            },
            {
              at: "1700000000000000005",
              container: "web",
              line: "worker ready",
              namespace: "agents",
              pod: "pod-1",
              service: "console",
            },
            {
              at: "1700000000000000001",
              container: "web",
              line: "older",
              namespace: "agents",
              pod: "pod-1",
              service: "console",
            },
          ],
        });
      })
  );

  it.effect("only returns projected matches for explicit filters", () =>
    Effect.gen(function* () {
      const search = makeLogSearch(base, () =>
        Promise.resolve(
          result([
            stream("agents", [
              ["1", "worker ready"],
              ["2", "token: ready"],
            ]),
            stream("agents", [["3", "ready"]], "other-service"),
            stream("sandbox", [["4", "ready"]]),
          ])
        )
      );
      expect(
        yield* search({
          namespace: "agents",
          query: "ready",
          service: "console",
        })
      ).toEqual({
        _tag: "available",
        entries: [expect.objectContaining({ line: "worker ready" })],
      });
      expect(
        Schema.decodeUnknownResult(LogSearchInput)({
          ...blank,
          namespace: "photos",
        })._tag
      ).toBe("Failure");
    })
  );

  it.effect(
    "distinguishes missing configuration from failed, malformed, and overly large Loki responses",
    () =>
      Effect.gen(function* () {
        expect(yield* makeLogSearch()(blank)).toEqual({
          _tag: "unconfigured",
        });
        const requests = [
          makeLogSearch(base, () =>
            Promise.resolve(new Response("internal failure", { status: 500 }))
          )(blank),
          makeLogSearch(base, () =>
            Promise.resolve(Response.json({ status: "success" }))
          )(blank),
          makeLogSearch(base, () =>
            Promise.resolve(new Response("L".repeat(1024 * 1024 + 1)))
          )(blank),
        ];
        expect(yield* Effect.all(requests)).toEqual([
          { _tag: "unavailable" },
          { _tag: "unavailable" },
          { _tag: "unavailable" },
        ]);
      })
  );
});
