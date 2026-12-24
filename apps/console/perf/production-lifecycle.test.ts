import { createServer } from "node:net";
import type { Server } from "node:net";

import { NodeServices } from "@effect/platform-node";
import { assert, describe, it } from "@effect/vitest";
import { Effect } from "effect";

import { spawnServer } from "./child-process.ts";
import { failPerf } from "./errors.ts";
import { assertPortClosed } from "./production-lifecycle.ts";

const listen = Effect.callback<{ server: Server; port: number }>((resume) => {
  const server = createServer();
  server.listen(0, "127.0.0.1", () => {
    const address = server.address();
    if (address === null || typeof address === "string") {
      resume(Effect.die("expected an allocated TCP port"));
      return;
    }
    resume(Effect.succeed({ port: address.port, server }));
  });
});

const close = (server: Server) =>
  Effect.callback<boolean>((resume) => {
    server.close(() => resume(Effect.succeed(true)));
  });

describe("production lifecycle port assertion", () => {
  it.live("accepts a closed loopback port", () =>
    Effect.gen(function* acceptsClosed() {
      const { port, server } = yield* listen;
      yield* close(server);
      yield* assertPortClosed(port);
    })
  );

  it.live("rejects when a listener remains open", () =>
    Effect.gen(function* rejectsOpen() {
      const { port, server } = yield* listen;
      const error = yield* Effect.flip(assertPortClosed(port));
      assert.include(error.message, "listener remains");
      yield* close(server);
    })
  );
});

const script = (source: string) =>
  spawnServer(["-e", source], { MARKER: "only" });
const listening =
  'process.stdout.write("Listening on http://[::]:4321"); setInterval(() => {}, 1000);';

describe("perf server process", () => {
  it.live("reports the port and stops on SIGTERM", () =>
    Effect.gen(function* stopsOnTerm() {
      const server = yield* script(listening);
      assert.strictEqual(yield* server.listening, 4321);
      assert.deepStrictEqual(yield* server.stop(), {
        _tag: "Signaled",
        signal: "SIGTERM",
      });
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer))
  );

  it.live("kills a server that ignores SIGTERM", () =>
    Effect.gen(function* escalates() {
      const server = yield* script(
        `process.on("SIGTERM", () => {}); ${listening}`
      );
      yield* server.listening;
      assert.deepStrictEqual(yield* server.stop("200 millis"), {
        _tag: "Signaled",
        signal: "SIGKILL",
      });
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer))
  );

  it.live("fails with the output of a server that never listens", () =>
    Effect.gen(function* exitsEarly() {
      const server = yield* script(
        "process.stderr.write([Object.keys(process.env).includes('PATH'), process.env.MARKER].join(' ')); process.exitCode = 3;"
      );
      const error = yield* server.listening.pipe(
        Effect.andThen(failPerf("unexpectedly listened")),
        Effect.flip
      );
      assert.include(
        error.message,
        "server exited before listening: false only"
      );
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer))
  );
});
