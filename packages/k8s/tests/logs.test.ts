import { it } from "@effect/vitest";
import { Effect, Option, Stream } from "effect";
import { assert } from "vitest";

import type { PodLogOptions } from "../src/logs.ts";
import {
  at,
  collect,
  head,
  run,
  startFakeLogApi,
  stream,
  wireLine,
} from "./logs-fixture.ts";

it.live("the follow stream honours container and tail and decodes lines", () =>
  run(
    Effect.gen(function* () {
      const api = yield* startFakeLogApi([
        {
          lines: [
            wireLine("2026-12-09T10:00:00.000Z", "first"),
            wireLine("2026-12-09T10:00:01.123456789Z", "second"),
          ],
          status: 200,
        },
      ]);
      const options: PodLogOptions = {
        container: "app",
        namespace: "agents",
        pod: "console",
        follow: true,
        previous: false,
        tailLines: 50,
      };
      const collected = [...(yield* collect(api.port, options, 2))];
      assert.deepEqual(
        collected.map((line) => line.line),
        ["first", "second"]
      );
      assert.deepEqual(collected[0]?.labels, {
        container: "app",
        namespace: "agents",
        pod: "console",
      });
      assert.equal(collected[1]?.at, at("2026-12-09T10:00:01.123Z"));

      const request = api.requests.at(0);
      if (request === undefined) {
        assert.fail("the follow request never arrived");
      }
      assert.equal(
        request.pathname,
        "/api/v1/namespaces/agents/pods/console/log"
      );
      assert.equal(request.searchParams.get("follow"), "true");
      assert.equal(request.searchParams.get("timestamps"), "true");
      assert.equal(request.searchParams.get("container"), "app");
      assert.equal(request.searchParams.get("tailLines"), "50");
      yield* api.close;
    })
  )
);

it.live("rejects requests without fixed container, tail and mode", () =>
  run(
    Effect.gen(function* () {
      const api = yield* startFakeLogApi([
        {
          lines: [wireLine("2026-12-09T10:00:00.000Z", "only")],
          status: 200,
        },
      ]);
      const result = yield* Effect.exit(
        head(api.port, { namespace: "sandbox", pod: "worker" })
      );
      assert.equal(result._tag, "Failure");
      assert.equal(api.requests.length, 0);
      yield* api.close;
    })
  )
);

it.live("redacts sensitive values split across transport chunks", () =>
  run(
    Effect.gen(function* () {
      const api = yield* startFakeLogApi([
        {
          chunks: [
            wireLine("2026-12-09T10:00:00.000Z", 'password":"synthetic-'),
            'credential" url=https://service.invalid/path?token=synthetic',
            "-secret\n",
          ],
          status: 200,
        },
      ]);
      const result = yield* head(api.port, {
        container: "app",
        follow: false,
        namespace: "agents",
        pod: "console",
        previous: false,
        tailLines: 50,
      });
      const line = Option.getOrNull(result);
      assert.isNotNull(line);
      assert.notInclude(line?.line ?? "", "synthetic-credential");
      assert.notInclude(line?.line ?? "", "service.invalid");
      assert.include(line?.line ?? "", "redacted");
      const request = api.requests.at(0);
      assert.equal(request?.searchParams.get("follow"), "false");
      assert.equal(request?.searchParams.get("tailLines"), "50");
      yield* api.close;
    })
  )
);

it.live(
  "cancels the upstream request when the consumer closes its stream",
  () =>
    run(
      Effect.gen(function* () {
        const api = yield* startFakeLogApi([
          {
            keepOpen: true,
            lines: [
              wireLine("2026-12-09T10:00:00.000Z", "synthetic stream line"),
            ],
            status: 200,
          },
        ]);
        const logs = yield* stream(api.port, {
          container: "app",
          follow: true,
          namespace: "agents",
          pod: "console",
          previous: false,
          tailLines: 50,
        });
        const consumed = yield* Stream.runCollect(Stream.take(logs, 1));
        assert.lengthOf(consumed, 1);
        yield* Effect.promise(() => api.streamClosed);
        assert.equal(api.requests.length, 1);
        yield* api.close;
      })
    )
);

it.live("caps delivered log lines before projection", () =>
  run(
    Effect.gen(function* () {
      const api = yield* startFakeLogApi([
        {
          lines: [wireLine("2026-12-09T10:00:00.000Z", "x".repeat(600_000))],
          status: 200,
        },
      ]);
      const result = yield* head(api.port, {
        container: "app",
        follow: false,
        namespace: "agents",
        pod: "console",
        previous: false,
        tailLines: 50,
      });
      const line = Option.getOrNull(result);
      assert.isNotNull(line);
      assert.isAtMost(line?.line.length ?? 0, 2048);
      yield* api.close;
    })
  )
);

it.live("stops a single request at its fixed line cap", () =>
  run(
    Effect.gen(function* () {
      const api = yield* startFakeLogApi([
        {
          lines: Array.from({ length: 225 }, (_, index) =>
            wireLine(
              `2026-12-09T10:${String(Math.floor(index / 60)).padStart(2, "0")}:${String(index % 60).padStart(2, "0")}.000Z`,
              `synthetic ${index}`
            )
          ),
          status: 200,
        },
      ]);
      const lines = yield* collect(
        api.port,
        {
          container: "app",
          follow: false,
          namespace: "agents",
          pod: "console",
          previous: false,
          tailLines: 200,
        },
        250
      );
      assert.lengthOf(lines, 200);
      assert.equal(api.requests.length, 1);
      yield* api.close;
    })
  )
);

it.live("requests previous container logs with fixed bounded options", () =>
  run(
    Effect.gen(function* () {
      const api = yield* startFakeLogApi([
        {
          lines: [wireLine("2026-12-09T10:00:00.000Z", "synthetic line")],
          status: 200,
        },
      ]);
      yield* collect(
        api.port,
        {
          container: "app",
          follow: false,
          namespace: "agents",
          pod: "console",
          previous: true,
          tailLines: 200,
        },
        1
      );
      const request = api.requests.at(0);
      assert.equal(request?.searchParams.get("previous"), "true");
      assert.equal(request?.searchParams.get("tailLines"), "200");
      yield* api.close;
    })
  )
);

it.live(
  "rejects unbounded or path-like log options before opening a request",
  () =>
    run(
      Effect.gen(function* () {
        const api = yield* startFakeLogApi([]);
        const result = yield* Effect.exit(
          head(api.port, {
            container: "../../other",
            follow: false,
            namespace: "agents",
            pod: "console",
            previous: false,
            tailLines: 5000,
          })
        );
        assert.equal(result._tag, "Failure");
        assert.equal(api.requests.length, 0);
        yield* api.close;
      })
    )
);
