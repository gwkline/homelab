import assert from "node:assert/strict";

import { it } from "@effect/vitest";
import { Effect, Logger, References } from "effect";

import { createJsonLogger, makeJsonLogger } from "./log.ts";

it("the json logger writes one structured line per log", async () => {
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

it("a line below the minimum level is never written", async () => {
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

it("the service logger writes the level names and fields collectors read", () => {
  const lines: string[] = [];
  const logger = createJsonLogger((line) => {
    lines.push(line);
  });

  logger.debug("hidden");
  logger.info("listening", { port: 3000 });
  logger.warn("unauthorized", { requestId: null });
  logger.error("store failure");

  const entries = lines.map((line) => {
    const { time, ...entry } = JSON.parse(line) as Record<string, unknown>;
    assert.match(String(time), /^\d{4}-\d{2}-\d{2}T/u);
    return entry;
  });
  assert.deepEqual(entries, [
    { level: "info", msg: "listening", port: 3000 },
    { level: "warn", msg: "unauthorized", requestId: null },
    { level: "error", msg: "store failure" },
  ]);
});
