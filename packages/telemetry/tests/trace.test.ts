// SP-20's done-when: a request through the console server produces a
// trace with client spans. At the package level the story is the
// same tree the server will build — a server span for the request,
// a client span inside it for the boundary it crosses, one parent —
// read back from a test-owned processor and asserted against the
// naming convention. The collector is minimal on purpose: the
// assertion needs the spans the SDK saw, not the exporter's opinion
// of them, and no SDK internals ride in the test.
import { it } from "@effect/vitest";
import type { ReadableSpan, SpanProcessor } from "@opentelemetry/sdk-trace";
import { Effect } from "effect";
import { assert, describe } from "vitest";

import { spanAttributes, spanName } from "../src/spans.ts";
import { telemetryWithProcessor } from "../src/telemetry.ts";

// The collector: every span the provider started and ended, in order.
const collector = (): SpanProcessor & {
  readonly ended: readonly ReadableSpan[];
} => {
  const ended: ReadableSpan[] = [];
  return {
    ended,
    forceFlush: () => Promise.resolve(),
    onEnd: (span) => {
      ended.push(span);
    },
    onStart: () => {},
    shutdown: () => Promise.resolve(),
  };
};

// The traced request the console server will make: a server span for
// the route, and inside it the client span for the Kubernetes
// boundary — the exact tree a live request builds, named from the
// convention.
const tracedRequest: Effect.Effect<string> = Effect.withSpan(
  spanName("server", "machines"),
  { attributes: spanAttributes("server", "machines") }
)(
  Effect.withSpan(spanName("client", "kubernetes", "watch"), {
    attributes: spanAttributes("client", "watch"),
  })(Effect.succeed("served"))
);

describe("the telemetry package", () => {
  it.effect("a request produces a trace with client spans", () =>
    Effect.gen(function* () {
      const processor = collector();
      const served = yield* tracedRequest.pipe(
        Effect.provide(telemetryWithProcessor(processor)),
        Effect.scoped
      );
      assert.equal(served, "served");

      const finished = processor.ended;
      const names = finished.map((span) => span.name);
      assert.include(names, "console.server.machines");
      assert.include(names, "console.client.kubernetes.watch");

      // One tree: the client span's parent is the server span, and
      // both carry the convention's attributes.
      const client = finished.find(
        (span) => span.name === "console.client.kubernetes.watch"
      );
      const server = finished.find(
        (span) => span.name === "console.server.machines"
      );
      if (client === undefined || server === undefined) {
        assert.fail("the trace is missing its spans");
      }
      // OTel 3.x carries the parent as a span context, not the 1.x
      // parentSpanId property.
      assert.equal(
        client.parentSpanContext?.spanId,
        server.spanContext().spanId,
        "the client span hangs off the server span"
      );
      assert.equal(client.attributes["console.boundary"], "client");
      assert.equal(server.attributes["console.boundary"], "server");
    })
  );
});
