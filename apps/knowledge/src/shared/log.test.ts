import assert from "node:assert/strict";
import test from "node:test";

import { Effect, Logger, References } from "effect";

import { makeJsonLogger } from "./log.ts";

test("the json logger writes one structured line per log", async () => {
  const lines: string[] = [];
  const logger = makeJsonLogger((line) => {
    lines.push(line);
  });

  await Effect.runPromise(
    Effect.logInfo("request").pipe(
      Effect.annotateLogs({
        requestId: "caller-request-1",
        status: 401,
      }),
      Effect.provide(Logger.layer([logger]))
    )
  );

  assert.equal(lines.length, 1);
  const line = lines[0] ?? "";
  assert.match(line, /"level":"info"/u);
  assert.match(line, /"msg":"request"/u);
  assert.match(line, /"requestId":"caller-request-1"/u);
  assert.match(line, /"status":401/u);
  assert.match(line, /"time":"\d{4}-\d{2}-\d{2}T/u);
});

test("a line below the minimum level is never written", async () => {
  const lines: string[] = [];
  const logger = makeJsonLogger((line) => {
    lines.push(line);
  });

  await Effect.runPromise(
    Effect.logDebug("hidden").pipe(
      Effect.provide(Logger.layer([logger])),
      Effect.provideService(References.MinimumLogLevel, "Info")
    )
  );

  assert.equal(lines.length, 0);
});
