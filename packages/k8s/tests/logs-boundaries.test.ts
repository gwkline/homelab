import { it } from "@effect/vitest";
import { Effect } from "effect";
import { assert } from "vitest";

import {
  collect,
  head,
  run,
  startFakeLogApi,
  wireLine,
} from "./logs-fixture.ts";

it.live("a dropped follow stream fails through without retrying", () =>
  run(
    Effect.gen(function* () {
      const api = yield* startFakeLogApi([
        {
          lines: [wireLine("2026-12-09T10:00:00.000Z", "one")],
          status: 200,
        },
        {
          lines: [wireLine("2026-12-09T10:00:05.000Z", "two")],
          status: 200,
        },
      ]);
      const error = yield* Effect.flip(
        collect(
          api.port,
          {
            container: "app",
            follow: true,
            namespace: "agents",
            pod: "console",
            previous: false,
            tailLines: 50,
          },
          2
        )
      );
      assert.equal(error.kind, "watch");
      assert.equal(api.requests.length, 1, "a bounded stream is not retried");
      assert.equal(api.requests[0]?.searchParams.get("tailLines"), "50");
      yield* api.close;
    })
  )
);

it.live("a permission refusal fails through instead of retrying", () =>
  run(
    Effect.gen(function* () {
      const api = yield* startFakeLogApi([{ status: 403 }]);
      const error = yield* Effect.flip(
        head(api.port, {
          container: "app",
          follow: false,
          namespace: "agents",
          pod: "console",
          previous: false,
          tailLines: 50,
        })
      );
      assert.equal(error.kind, "watch");
      assert.equal(error.status, 403);
      assert.include(error.message, "403");
      assert.equal(api.requests.length, 1, "a refusal is never retried");
      yield* api.close;
    })
  )
);

it.live("an impossible tail is a typed issue before any request", () =>
  run(
    Effect.gen(function* () {
      const api = yield* startFakeLogApi([{ status: 200 }]);
      for (const options of [
        {
          container: "app",
          follow: false,
          namespace: "agents",
          pod: "console",
          previous: false,
          tailLines: -1,
        },
        {
          container: "app",
          follow: false,
          namespace: "agents",
          pod: "console",
          previous: false,
          tailLines: 201,
        },
      ]) {
        const error = yield* Effect.flip(head(api.port, options));
        assert.equal(error.kind, "decode");
        assert.include(error.message, "options");
      }
      assert.equal(
        api.requests.length,
        0,
        "invalid options never reach the API"
      );
      yield* api.close;
    })
  )
);
