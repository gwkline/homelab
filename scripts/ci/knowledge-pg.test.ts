import assert from "node:assert/strict";
import { test } from "node:test";

import { Effect, Fiber } from "effect";
import { TestClock } from "effect/testing";

import { startKnowledgePostgres } from "./knowledge-pg.ts";

test("knowledge Postgres builds, starts detached, and retries the TCP probe until ready", () =>
  Effect.runPromise(
    Effect.gen(function* verify() {
      const calls: string[][] = [];
      let attempts = 0;
      const fiber = yield* startKnowledgePostgres((...args) =>
        Effect.sync(() => {
          calls.push(args);
          if (args[0] !== "exec") {
            return 0;
          }
          attempts += 1;
          return attempts === 1 ? 1 : 0;
        })
      ).pipe(Effect.forkChild);
      yield* TestClock.adjust("1 second");
      yield* Fiber.join(fiber);
      const probe = [
        "exec",
        "knowledge-pg",
        "pg_isready",
        "-h",
        "127.0.0.1",
        "-U",
        "postgres",
        "-d",
        "knowledge",
      ];
      assert.deepEqual(calls, [
        ["build", "-t", "knowledge-pg", "apps/knowledge/tests/postgres"],
        [
          "run",
          "-d",
          "--name",
          "knowledge-pg",
          "-p",
          "5432:5432",
          "-e",
          "POSTGRES_PASSWORD=knowledge",
          "-e",
          "POSTGRES_DB=knowledge",
          "knowledge-pg",
        ],
        probe,
        probe,
      ]);
    }).pipe(Effect.provide(TestClock.layer()))
  ));

test("knowledge Postgres preserves Docker build and start failure codes without probing", () =>
  Effect.runPromise(
    Effect.gen(function* verify() {
      for (const failedCommand of ["build", "run"]) {
        const calls: string[] = [];
        const result = yield* startKnowledgePostgres((command) =>
          Effect.sync(() => {
            calls.push(command);
            return command === failedCommand ? 17 : 0;
          })
        ).pipe(Effect.result);
        assert.equal(result._tag, "Failure");
        assert.match(result.failure.message, /Failed to build or start/u);
        assert.ok("code" in result.failure);
        assert.equal(result.failure.code, 17);
        assert.deepEqual(
          calls,
          failedCommand === "build" ? ["build"] : ["build", "run"]
        );
      }
    })
  ));

test("knowledge Postgres times out if Docker never completes the build", () =>
  Effect.runPromise(
    Effect.gen(function* verify() {
      const fiber = yield* startKnowledgePostgres(() => Effect.never).pipe(
        Effect.result,
        Effect.forkChild
      );
      yield* TestClock.adjust("5 minutes");
      const result = yield* Fiber.join(fiber);
      assert.equal(result._tag, "Failure");
      assert.match(result.failure.message, /Timed out building or starting/u);
    }).pipe(Effect.provide(TestClock.layer()))
  ));

test("knowledge Postgres prints container logs if no probe reports readiness", () =>
  Effect.runPromise(
    Effect.gen(function* verify() {
      const calls: string[][] = [];
      const fiber = yield* startKnowledgePostgres((...args) =>
        Effect.sync(() => {
          calls.push(args);
          return args[0] === "exec" || args[0] === "logs" ? 1 : 0;
        })
      ).pipe(Effect.result, Effect.forkChild);
      yield* TestClock.adjust("1 minute");
      const result = yield* Fiber.join(fiber);
      assert.equal(result._tag, "Failure");
      assert.match(result.failure.message, /Timed out waiting.*TCP/u);
      assert.equal(calls.filter(([command]) => command === "exec").length, 60);
      assert.deepEqual(calls.at(-1), ["logs", "knowledge-pg"]);
    }).pipe(Effect.provide(TestClock.layer()))
  ));
